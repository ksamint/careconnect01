//! Generic scheduling for any department: resources (chairs, rooms, devices), opening hours per
//! weekday, closures, practitioner hours, service types, free-slot search, patient self-booking
//! and a month calendar. Staff manage it in the 科室工作台; patients book from the mini-program
//! or the web portal.
//!
//! A project gets sensible defaults the first time anything here is used (`ensure_schedule`):
//! resources and services from its template, or from the v4 chair settings if it had any, and
//! appointments made before v5 are linked to the resource with the same name.

use crate::clinic::{
    ApptView, DayCounts, LOCAL, Labeled, SLOT_MIN, fmt_day, fmt_local, hhmm, minutes_of,
    month_of_day, parse_day, parse_local,
};
use crate::core::Core;
use crate::error::{ApiError, ApiResult};
use crate::model::{PractitionerView, ProjectView};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use time::{Date, Duration, PrimitiveDateTime, Time};

pub const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS sched_setup (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sched_resources (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL CHECK (kind IN ('chair','room','device')),
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sched_resources_project ON sched_resources(project_id, sort);
-- Opening hours: one row per window, several windows a day (e.g. morning and afternoon).
CREATE TABLE IF NOT EXISTS sched_hours (
  project_id TEXT NOT NULL REFERENCES projects(id),
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  opens TEXT NOT NULL,
  closes TEXT NOT NULL,
  PRIMARY KEY (project_id, weekday, opens)
);
CREATE TABLE IF NOT EXISTS sched_closures (
  project_id TEXT NOT NULL REFERENCES projects(id),
  day TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (project_id, day)
);
-- A practitioner with no rows here works whenever the department is open.
CREATE TABLE IF NOT EXISTS sched_practitioner_hours (
  project_id TEXT NOT NULL REFERENCES projects(id),
  practitioner_id TEXT NOT NULL REFERENCES practitioners(id),
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  opens TEXT NOT NULL,
  closes TEXT NOT NULL,
  PRIMARY KEY (project_id, practitioner_id, weekday, opens)
);
CREATE TABLE IF NOT EXISTS sched_services (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  name TEXT NOT NULL,
  minutes INTEGER NOT NULL CHECK (minutes BETWEEN 10 AND 480),
  resource_kind TEXT NOT NULL CHECK (resource_kind IN ('chair','room','device','none')),
  patient_bookable INTEGER NOT NULL DEFAULT 0 CHECK (patient_bookable IN (0,1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sched_services_project ON sched_services(project_id, sort);
"#;

/// Columns added after v4. SQLite has no ADD COLUMN IF NOT EXISTS, so check first.
pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let has = |table: &str, col: &str| -> rusqlite::Result<bool> {
        let mut st = conn.prepare(&format!("PRAGMA table_info({table})"))?;
        let names = st
            .query_map([], |r| r.get::<_, String>(1))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(names.iter().any(|n| n == col))
    };
    if !has("clinic_appointments", "resource_id")? {
        conn.execute_batch("ALTER TABLE clinic_appointments ADD COLUMN resource_id TEXT REFERENCES sched_resources(id);")?;
    }
    if !has("clinic_appointments", "service_id")? {
        conn.execute_batch("ALTER TABLE clinic_appointments ADD COLUMN service_id TEXT REFERENCES sched_services(id);")?;
    }
    if !has("persons", "theme")? {
        conn.execute_batch("ALTER TABLE persons ADD COLUMN theme TEXT NOT NULL DEFAULT '';")?;
    }
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS clinic_appts_resource ON clinic_appointments(resource_id, starts_at);
         CREATE INDEX IF NOT EXISTS clinic_appts_practitioner ON clinic_appointments(practitioner_id, starts_at);",
    )?;
    Ok(())
}

pub const RESOURCE_KINDS: &[(&str, &str)] =
    &[("chair", "椅位"), ("room", "诊室"), ("device", "设备")];
const SERVICE_KINDS: &[&str] = &["chair", "room", "device", "none"];

/// Patient self-booking rules (the same for every project for now).
pub const LEAD_MINUTES: i64 = 120;
pub const HORIZON_DAYS: i64 = 14;
pub const CANCEL_MINUTES: i64 = 120;
pub const MAX_UPCOMING: i64 = 3;

const WEEKDAY_TEXT: [&str; 7] = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

// ---- wire types ---------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct ResourceView {
    pub id: String,
    pub kind: String,
    pub kind_label: String,
    pub name: String,
    pub sort: i64,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
pub struct HoursRow {
    /// 1 = Monday … 7 = Sunday.
    pub weekday: i64,
    pub opens: String,
    pub closes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClosureRow {
    pub day: String,
    #[serde(default)]
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ServiceView {
    pub id: String,
    pub name: String,
    pub minutes: i64,
    /// chair | room | device | none
    pub resource_kind: String,
    pub patient_bookable: bool,
    pub active: bool,
    pub sort: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct PractitionerHours {
    pub practitioner_id: String,
    pub name: String,
    pub title: String,
    /// No hours of their own: they work whenever the department is open.
    pub follows_project: bool,
    pub hours: Vec<HoursRow>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BookingRules {
    pub slot_minutes: i64,
    pub lead_minutes: i64,
    pub horizon_days: i64,
    pub cancel_minutes: i64,
    pub max_upcoming: i64,
}

fn rules() -> BookingRules {
    BookingRules {
        slot_minutes: SLOT_MIN,
        lead_minutes: LEAD_MINUTES,
        horizon_days: HORIZON_DAYS,
        cancel_minutes: CANCEL_MINUTES,
        max_upcoming: MAX_UPCOMING,
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ScheduleView {
    pub project_id: String,
    pub today: String,
    pub resources: Vec<ResourceView>,
    pub hours: Vec<HoursRow>,
    pub closures: Vec<ClosureRow>,
    pub services: Vec<ServiceView>,
    pub practitioners: Vec<PractitionerHours>,
    pub resource_kinds: Vec<Labeled>,
    pub rules: BookingRules,
}

#[derive(Debug, Clone, Deserialize)]
pub struct HoursBody {
    pub hours: Vec<HoursRow>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ClosuresBody {
    pub closures: Vec<ClosureRow>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ResourceBody {
    pub kind: String,
    pub name: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ResourceEdit {
    pub name: Option<String>,
    pub active: Option<bool>,
    pub sort: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ServiceBody {
    pub name: String,
    pub minutes: i64,
    pub resource_kind: String,
    #[serde(default)]
    pub patient_bookable: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ServiceEdit {
    pub name: Option<String>,
    pub minutes: Option<i64>,
    pub resource_kind: Option<String>,
    pub patient_bookable: Option<bool>,
    pub active: Option<bool>,
    pub sort: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MonthDay {
    pub day: String,
    pub weekday: i64,
    pub closed: Option<String>,
    /// Opening minutes × active resources: how much could be booked.
    pub capacity_minutes: i64,
    pub booked_minutes: i64,
    pub counts: DayCounts,
}

#[derive(Debug, Clone, Serialize)]
pub struct MonthView {
    pub project_id: String,
    pub month: String,
    pub today: String,
    pub days: Vec<MonthDay>,
}

/// An appointment as the patient sees it.
#[derive(Debug, Clone, Serialize)]
pub struct MyAppt {
    pub id: String,
    pub record_id: String,
    pub project_name: String,
    pub place: String,
    pub starts_at: String,
    pub ends_at: String,
    pub minutes: i64,
    pub kind: String,
    pub status: String,
    pub source: String,
    pub practitioner_name: Option<String>,
    pub resource: String,
    pub can_cancel: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct BookingView {
    pub record_id: String,
    pub record_no: String,
    pub person_name: String,
    pub project: ProjectView,
    pub services: Vec<ServiceView>,
    pub care_team: Vec<PractitionerView>,
    pub primary_practitioner_id: Option<String>,
    pub upcoming: Vec<MyAppt>,
    pub past: Vec<MyAppt>,
    pub rules: BookingRules,
    /// When reminders go out, whether this person wants them, and WeChat credits left.
    pub reminder: crate::reminders::PatientReminder,
}

#[derive(Debug, Clone, Serialize)]
pub struct SlotDay {
    pub day: String,
    pub weekday: i64,
    pub weekday_text: String,
    pub closed: Option<String>,
    /// Free start times, "HH:MM".
    pub slots: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SlotsView {
    pub record_id: String,
    pub service: ServiceView,
    pub practitioner_id: Option<String>,
    pub days: Vec<SlotDay>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BookBody {
    pub service_id: String,
    pub starts_at: String,
    pub practitioner_id: Option<String>,
    #[serde(default)]
    pub note: String,
}

pub(crate) struct NewAppt<'a> {
    pub project_id: &'a str,
    pub record_id: &'a str,
    pub practitioner_id: Option<&'a str>,
    pub resource: Option<&'a ResourceView>,
    pub service_id: Option<&'a str>,
    pub start: PrimitiveDateTime,
    pub minutes: i64,
    pub kind: &'a str,
    pub source: &'a str,
    pub note: &'a str,
    pub account: &'a str,
}

// ---- defaults -----------------------------------------------------------------

/// (name, minutes, resource kind, patient may book)
type ServiceDefault = (&'static str, i64, &'static str, bool);

fn default_services(template: &str) -> &'static [ServiceDefault] {
    match template {
        "dental" => &[
            ("初诊检查", 30, "chair", true),
            ("洁牙", 60, "chair", true),
            ("补牙", 60, "chair", false),
            ("正畸复诊", 30, "chair", true),
            ("种植复查", 30, "chair", true),
            ("牙周复查", 60, "chair", true),
        ],
        "oncology_epro" => &[
            ("随访门诊", 30, "room", true),
            ("化疗评估", 30, "room", false),
        ],
        "ivf" => &[
            ("初诊咨询", 30, "room", true),
            ("B 超监测", 20, "device", false),
            ("取卵术前谈话", 30, "room", false),
        ],
        "tcm" => &[
            ("中医问诊", 30, "room", true),
            ("针灸", 40, "room", true),
            ("复诊调方", 20, "room", true),
        ],
        "psychology" => &[
            ("心理咨询", 50, "room", true),
            ("初次评估", 60, "room", false),
        ],
        "neurology" => &[
            ("复诊", 30, "room", true),
            ("脑电图检查", 40, "device", false),
        ],
        "psychiatry" => &[("复诊", 30, "room", true), ("初诊评估", 60, "room", false)],
        "general" => &[
            ("门诊", 30, "room", true),
            ("体检报告解读", 30, "room", true),
        ],
        _ => &[("咨询", 30, "room", true)],
    }
}

/// (kind, name prefix, count) and an optional device.
fn default_resources(template: &str) -> (&'static str, &'static str, usize, Option<&'static str>) {
    match template {
        "dental" => ("chair", "椅位", 4, None),
        "psychology" => ("room", "咨询室", 3, None),
        "tcm" => ("room", "诊室", 3, None),
        "ivf" => ("room", "诊室", 2, Some("B 超 1")),
        "neurology" => ("room", "诊室", 2, Some("脑电图 1")),
        _ => ("room", "诊室", 2, None),
    }
}

fn kind_label(kind: &str) -> String {
    RESOURCE_KINDS
        .iter()
        .find(|(k, _)| *k == kind)
        .map(|(_, l)| (*l).to_string())
        .unwrap_or_else(|| kind.to_string())
}

fn weekday_of(d: Date) -> i64 {
    d.weekday().number_from_monday() as i64
}

fn valid_hhmm(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 5
        && b[2] == b':'
        && s[..2].parse::<u8>().is_ok_and(|h| h < 24)
        && s[3..].parse::<u8>().is_ok_and(|m| m < 60)
}

/// Sorted, non-overlapping windows, at most four a day, each at least one slot long.
fn check_hours(rows: &[HoursRow]) -> ApiResult<Vec<HoursRow>> {
    let mut rows = rows.to_vec();
    rows.sort();
    for r in &rows {
        if !(1..=7).contains(&r.weekday) || !valid_hhmm(&r.opens) || !valid_hhmm(&r.closes) {
            return Err(ApiError::bad("bad_hours", "时间格式应为 HH:MM，星期为 1–7"));
        }
        if minutes_of(&r.closes) - minutes_of(&r.opens) < SLOT_MIN {
            return Err(ApiError::bad(
                "bad_hours",
                "每段至少 30 分钟，且结束晚于开始",
            ));
        }
    }
    for w in 1..=7 {
        let day: Vec<&HoursRow> = rows.iter().filter(|r| r.weekday == w).collect();
        if day.len() > 4 {
            return Err(ApiError::bad("bad_hours", "每天最多 4 段"));
        }
        if day
            .windows(2)
            .any(|p| minutes_of(&p[1].opens) < minutes_of(&p[0].closes))
        {
            return Err(ApiError::bad("bad_hours", "同一天的时段不能重叠"));
        }
    }
    Ok(rows)
}

fn intersect(a: &[(i64, i64)], b: &[(i64, i64)]) -> Vec<(i64, i64)> {
    let mut out = Vec::new();
    for (a0, a1) in a {
        for (b0, b1) in b {
            let (s, e) = ((*a0).max(*b0), (*a1).min(*b1));
            if e > s {
                out.push((s, e));
            }
        }
    }
    out.sort();
    out
}

fn overlaps(a0: i64, a1: i64, b0: i64, b1: i64) -> bool {
    a0 < b1 && b0 < a1
}

fn at_minute(d: Date, min: i64) -> PrimitiveDateTime {
    PrimitiveDateTime::new(
        d,
        Time::from_hms((min / 60) as u8, (min % 60) as u8, 0).expect("minute of day"),
    )
}

// ---- core -----------------------------------------------------------------------

impl Core {
    /// Creates a project's resources, hours and services the first time they are needed, and
    /// links appointments made before v5 to the resource and service with the same name.
    pub(crate) fn ensure_schedule(&self, project_id: &str) -> ApiResult<()> {
        let done: Option<String> = self
            .conn
            .query_row(
                "SELECT created_at FROM sched_setup WHERE project_id = ?1",
                [project_id],
                |r| r.get(0),
            )
            .optional()?;
        if done.is_some() {
            return Ok(());
        }
        let template = self.project_view(project_id)?.template_code;
        let now = self.stamp();
        let (kind, prefix, n, device) = default_resources(&template);
        // v4 kept chair names (and hours) as JSON in clinic_settings.
        let saved: Option<String> = self
            .conn
            .query_row(
                "SELECT data FROM clinic_settings WHERE project_id = ?1",
                [project_id],
                |r| r.get(0),
            )
            .optional()?;
        let saved: Option<Value> = saved.and_then(|s| serde_json::from_str(&s).ok());
        let mut names: Vec<(String, String)> = saved
            .as_ref()
            .and_then(|v| v["chairs"].as_array().cloned())
            .map(|a| {
                a.iter()
                    .filter_map(|c| c.as_str().map(|c| (kind.to_string(), c.to_string())))
                    .collect()
            })
            .unwrap_or_else(|| {
                (1..=n)
                    .map(|i| (kind.to_string(), format!("{prefix} {i}")))
                    .collect()
            });
        if let Some(d) = device {
            names.push(("device".into(), d.into()));
        }
        let tx = self.conn.unchecked_transaction()?;
        for (i, (k, name)) in names.iter().enumerate() {
            self.conn.execute(
                "INSERT INTO sched_resources (id, project_id, kind, name, sort, active, created_at) VALUES (?1,?2,?3,?4,?5,1,?6)",
                params![self.new_id("res"), project_id, k, name, i as i64 + 1, now],
            )?;
        }
        let windows: Vec<(String, String)> = saved
            .as_ref()
            .and_then(|v| v["hours"].as_array().cloned())
            .map(|a| {
                a.iter()
                    .filter_map(|w| Some((w[0].as_str()?.to_string(), w[1].as_str()?.to_string())))
                    .collect()
            })
            .unwrap_or_else(|| {
                vec![
                    ("09:00".into(), "12:00".into()),
                    ("14:00".into(), "17:00".into()),
                ]
            });
        for w in 1..=7 {
            for (o, c) in &windows {
                self.conn.execute(
                    "INSERT OR IGNORE INTO sched_hours (project_id, weekday, opens, closes) VALUES (?1,?2,?3,?4)",
                    params![project_id, w, o, c],
                )?;
            }
        }
        for (i, (name, minutes, rk, bookable)) in default_services(&template).iter().enumerate() {
            self.conn.execute(
                "INSERT INTO sched_services (id, project_id, name, minutes, resource_kind, patient_bookable, active, sort, created_at)
                 VALUES (?1,?2,?3,?4,?5,?6,1,?7,?8)",
                params![self.new_id("svc"), project_id, name, minutes, rk, *bookable as i64, i as i64 + 1, now],
            )?;
        }
        self.conn.execute(
            "UPDATE clinic_appointments SET resource_id = (
               SELECT r.id FROM sched_resources r WHERE r.project_id = clinic_appointments.project_id AND r.name = clinic_appointments.chair)
             WHERE project_id = ?1 AND resource_id IS NULL",
            [project_id],
        )?;
        self.conn.execute(
            "UPDATE clinic_appointments SET service_id = (
               SELECT s.id FROM sched_services s WHERE s.project_id = clinic_appointments.project_id AND s.name = clinic_appointments.kind)
             WHERE project_id = ?1 AND service_id IS NULL",
            [project_id],
        )?;
        self.conn.execute(
            "INSERT INTO sched_setup (project_id, created_at) VALUES (?1,?2)",
            params![project_id, now],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn resources(
        &self,
        project_id: &str,
        active_only: bool,
    ) -> ApiResult<Vec<ResourceView>> {
        let mut st = self.conn.prepare(
            "SELECT id, kind, name, sort, active FROM sched_resources
              WHERE project_id = ?1 AND (?2 = 0 OR active = 1) ORDER BY sort, name, id",
        )?;
        let rows = st
            .query_map(params![project_id, active_only as i64], |r| {
                let kind: String = r.get(1)?;
                Ok(ResourceView {
                    id: r.get(0)?,
                    kind_label: kind_label(&kind),
                    kind,
                    name: r.get(2)?,
                    sort: r.get(3)?,
                    active: r.get::<_, i64>(4)? == 1,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub(crate) fn services(
        &self,
        project_id: &str,
        active_only: bool,
    ) -> ApiResult<Vec<ServiceView>> {
        let mut st = self.conn.prepare(
            "SELECT id, name, minutes, resource_kind, patient_bookable, active, sort FROM sched_services
              WHERE project_id = ?1 AND (?2 = 0 OR active = 1) ORDER BY sort, name, id",
        )?;
        let rows = st
            .query_map(params![project_id, active_only as i64], |r| {
                Ok(ServiceView {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    minutes: r.get(2)?,
                    resource_kind: r.get(3)?,
                    patient_bookable: r.get::<_, i64>(4)? == 1,
                    active: r.get::<_, i64>(5)? == 1,
                    sort: r.get(6)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    fn hours_rows(&self, project_id: &str, practitioner: Option<&str>) -> ApiResult<Vec<HoursRow>> {
        let map = |r: &rusqlite::Row| {
            Ok(HoursRow {
                weekday: r.get(0)?,
                opens: r.get(1)?,
                closes: r.get(2)?,
            })
        };
        let rows = match practitioner {
            None => self
                .conn
                .prepare("SELECT weekday, opens, closes FROM sched_hours WHERE project_id = ?1 ORDER BY weekday, opens")?
                .query_map([project_id], map)?
                .collect::<Result<Vec<_>, _>>()?,
            Some(p) => self
                .conn
                .prepare(
                    "SELECT weekday, opens, closes FROM sched_practitioner_hours
                      WHERE project_id = ?1 AND practitioner_id = ?2 ORDER BY weekday, opens",
                )?
                .query_map(params![project_id, p], map)?
                .collect::<Result<Vec<_>, _>>()?,
        };
        Ok(rows)
    }

    /// Opening windows (minutes of day) on a calendar day, ignoring closures.
    pub(crate) fn day_windows(&self, project_id: &str, d: Date) -> ApiResult<Vec<(i64, i64)>> {
        let w = weekday_of(d);
        Ok(self
            .hours_rows(project_id, None)?
            .into_iter()
            .filter(|r| r.weekday == w)
            .map(|r| (minutes_of(&r.opens), minutes_of(&r.closes)))
            .collect())
    }

    /// A practitioner's windows that day; None when they follow the department's hours.
    fn practitioner_windows(
        &self,
        project_id: &str,
        pid: &str,
        d: Date,
    ) -> ApiResult<Option<Vec<(i64, i64)>>> {
        let rows = self.hours_rows(project_id, Some(pid))?;
        if rows.is_empty() {
            return Ok(None);
        }
        let w = weekday_of(d);
        Ok(Some(
            rows.into_iter()
                .filter(|r| r.weekday == w)
                .map(|r| (minutes_of(&r.opens), minutes_of(&r.closes)))
                .collect(),
        ))
    }

    pub(crate) fn closure(&self, project_id: &str, d: Date) -> ApiResult<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT reason FROM sched_closures WHERE project_id = ?1 AND day = ?2",
                params![project_id, fmt_day(d)],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .map(|r| {
                if r.is_empty() {
                    "休息".to_string()
                } else {
                    r
                }
            }))
    }

    /// Appointments that hold time that day: this project's, plus any of the given
    /// practitioners' in other projects (a doctor cannot be in two places).
    fn busy_on(&self, project_id: &str, d: Date) -> ApiResult<Vec<ApptView>> {
        let day = fmt_day(d);
        Ok(self
            .appointments_where(
                "a.starts_at BETWEEN ?1 AND ?2 AND a.status IN ('booked','arrived','done')
                 AND (a.project_id = ?3 OR a.practitioner_id IN (SELECT practitioner_id FROM project_practitioners WHERE project_id = ?3))",
                &[&format!("{day}T00:00"), &format!("{day}T23:59"), &project_id],
            )?
            .into_iter()
            .map(|a| a.view)
            .collect())
    }

    /// Free start minutes that day for a service, each with the resource it would use.
    fn free_starts(
        &self,
        project_id: &str,
        d: Date,
        service: &ServiceView,
        practitioner: Option<&str>,
        from_min: i64,
    ) -> ApiResult<Vec<(i64, Option<ResourceView>)>> {
        if self.closure(project_id, d)?.is_some() {
            return Ok(Vec::new());
        }
        let mut windows = self.day_windows(project_id, d)?;
        if let Some(p) = practitioner
            && let Some(pw) = self.practitioner_windows(project_id, p, d)?
        {
            windows = intersect(&windows, &pw);
        }
        let busy = self.busy_on(project_id, d)?;
        let span = |a: &ApptView| {
            let s = minutes_of(a.starts_at.get(11..16).unwrap_or("00:00"));
            (s, s + a.minutes)
        };
        let resources: Vec<ResourceView> = self
            .resources(project_id, true)?
            .into_iter()
            .filter(|r| r.kind == service.resource_kind)
            .collect();
        if service.resource_kind != "none" && resources.is_empty() {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        for (open, close) in windows {
            let first = open.max(from_min);
            let mut t = (first + SLOT_MIN - 1) / SLOT_MIN * SLOT_MIN;
            while t + service.minutes <= close {
                let end = t + service.minutes;
                let doctor_busy = practitioner.is_some_and(|p| {
                    busy.iter().any(|a| {
                        a.practitioner_id.as_deref() == Some(p) && {
                            let (s, e) = span(a);
                            overlaps(t, end, s, e)
                        }
                    })
                });
                if !doctor_busy {
                    if service.resource_kind == "none" {
                        out.push((t, None));
                    } else if let Some(r) = resources.iter().find(|r| {
                        !busy.iter().any(|a| {
                            a.resource_id.as_deref() == Some(r.id.as_str()) && {
                                let (s, e) = span(a);
                                overlaps(t, end, s, e)
                            }
                        })
                    }) {
                        out.push((t, Some(r.clone())));
                    }
                }
                t += SLOT_MIN;
            }
        }
        Ok(out)
    }

    /// 409 when the resource or the practitioner already has an overlapping appointment.
    pub(crate) fn check_clash(
        &self,
        resource_id: &str,
        practitioner: Option<&str>,
        start: PrimitiveDateTime,
        minutes: i64,
    ) -> ApiResult<()> {
        let day = fmt_day(start.date());
        let end = start + Duration::minutes(minutes);
        let rows = self.appointments_where(
            "a.starts_at BETWEEN ?1 AND ?2 AND a.status IN ('booked','arrived','done') AND (a.resource_id = ?3 OR (?4 IS NOT NULL AND a.practitioner_id = ?4))",
            &[&format!("{day}T00:00"), &format!("{day}T23:59"), &resource_id, &practitioner],
        )?;
        for a in rows {
            let Ok(s0) = parse_local(&a.view.starts_at) else {
                continue;
            };
            if s0 < end && start < s0 + Duration::minutes(a.view.minutes) {
                return Err(if a.view.resource_id.as_deref() == Some(resource_id) {
                    ApiError::conflict("slot_taken", "该时段已有预约")
                } else {
                    ApiError::conflict("practitioner_busy", "这位医生该时段已有预约")
                });
            }
        }
        Ok(())
    }

    pub(crate) fn insert_appointment(&self, a: &NewAppt) -> ApiResult<String> {
        let id = self.new_id("apt");
        let now = self.stamp();
        self.conn.execute(
            "INSERT INTO clinic_appointments (id, project_id, record_id, practitioner_id, chair, resource_id, service_id, starts_at, minutes, kind, status, source, note, created_by, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'booked',?11,?12,?13,?14,?14)",
            params![
                id,
                a.project_id,
                a.record_id,
                a.practitioner_id,
                a.resource.map(|r| r.name.as_str()).unwrap_or(""),
                a.resource.map(|r| r.id.as_str()),
                a.service_id,
                fmt_local(a.start),
                a.minutes,
                a.kind,
                a.source,
                a.note,
                a.account,
                now
            ],
        )?;
        self.audit(a.account, "appointment.book", "appointment", &id, a.source)?;
        Ok(id)
    }

    // ---- staff: schedule setup ----------------------------------------------

    pub fn schedule_view(&self, account: &str, project_id: &str) -> ApiResult<ScheduleView> {
        self.clinic_staff(account, project_id)?;
        self.ensure_schedule(project_id)?;
        let today = self.local_today();
        let mut st = self.conn.prepare(
            "SELECT day, reason FROM sched_closures WHERE project_id = ?1 AND day >= ?2 ORDER BY day",
        )?;
        let closures = st
            .query_map(params![project_id, fmt_day(today)], |r| {
                Ok(ClosureRow {
                    day: r.get(0)?,
                    reason: r.get(1)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let practitioners = self
            .care_team(project_id)?
            .into_iter()
            .map(|p| {
                let hours = self.hours_rows(project_id, Some(&p.id))?;
                Ok(PractitionerHours {
                    practitioner_id: p.id,
                    name: p.name,
                    title: p.title,
                    follows_project: hours.is_empty(),
                    hours,
                })
            })
            .collect::<ApiResult<Vec<_>>>()?;
        Ok(ScheduleView {
            project_id: project_id.into(),
            today: fmt_day(today),
            resources: self.resources(project_id, false)?,
            hours: self.hours_rows(project_id, None)?,
            closures,
            services: self.services(project_id, false)?,
            practitioners,
            resource_kinds: RESOURCE_KINDS
                .iter()
                .map(|(v, l)| Labeled {
                    value: (*v).into(),
                    label: (*l).into(),
                })
                .collect(),
            rules: rules(),
        })
    }

    pub fn schedule_set_hours(
        &self,
        account: &str,
        project_id: &str,
        b: &HoursBody,
    ) -> ApiResult<ScheduleView> {
        self.clinic_admin(account, project_id)?;
        self.ensure_schedule(project_id)?;
        let rows = check_hours(&b.hours)?;
        let tx = self.conn.unchecked_transaction()?;
        self.conn.execute(
            "DELETE FROM sched_hours WHERE project_id = ?1",
            [project_id],
        )?;
        for r in &rows {
            self.conn.execute(
                "INSERT INTO sched_hours (project_id, weekday, opens, closes) VALUES (?1,?2,?3,?4)",
                params![project_id, r.weekday, r.opens, r.closes],
            )?;
        }
        tx.commit()?;
        self.audit(
            account,
            "schedule.hours",
            "project",
            project_id,
            &rows.len().to_string(),
        )?;
        self.schedule_view(account, project_id)
    }

    /// Replaces the closures from today on; past closures stay as they were.
    pub fn schedule_set_closures(
        &self,
        account: &str,
        project_id: &str,
        b: &ClosuresBody,
    ) -> ApiResult<ScheduleView> {
        self.clinic_admin(account, project_id)?;
        self.ensure_schedule(project_id)?;
        let today = self.local_today();
        if b.closures.len() > 60 {
            return Err(ApiError::bad("bad_closures", "一次最多设置 60 天"));
        }
        let mut days = Vec::new();
        for c in &b.closures {
            let d = parse_day(&c.day)?;
            if d < today {
                return Err(ApiError::bad("bad_closures", "不能设置今天以前的休息日"));
            }
            if c.reason.chars().count() > 20 {
                return Err(ApiError::bad("bad_closures", "原因不超过 20 字"));
            }
            days.push((fmt_day(d), c.reason.trim().to_string()));
        }
        let tx = self.conn.unchecked_transaction()?;
        self.conn.execute(
            "DELETE FROM sched_closures WHERE project_id = ?1 AND day >= ?2",
            params![project_id, fmt_day(today)],
        )?;
        for (d, r) in &days {
            self.conn.execute(
                "INSERT OR REPLACE INTO sched_closures (project_id, day, reason) VALUES (?1,?2,?3)",
                params![project_id, d, r],
            )?;
        }
        tx.commit()?;
        self.audit(
            account,
            "schedule.closures",
            "project",
            project_id,
            &days.len().to_string(),
        )?;
        self.schedule_view(account, project_id)
    }

    pub fn schedule_add_resource(
        &self,
        account: &str,
        project_id: &str,
        b: &ResourceBody,
    ) -> ApiResult<ScheduleView> {
        self.clinic_admin(account, project_id)?;
        self.ensure_schedule(project_id)?;
        let name = b.name.trim();
        if !RESOURCE_KINDS.iter().any(|(k, _)| *k == b.kind) {
            return Err(ApiError::bad("bad_resource", "类型应为椅位、诊室或设备"));
        }
        if name.is_empty() || name.chars().count() > 20 {
            return Err(ApiError::bad("bad_resource", "名称 1–20 字"));
        }
        let existing = self.resources(project_id, false)?;
        if existing.len() >= 30 {
            return Err(ApiError::bad("bad_resource", "每个科室最多 30 个资源"));
        }
        if existing.iter().any(|r| r.name == name) {
            return Err(ApiError::conflict("duplicate", "已有同名资源"));
        }
        let id = self.new_id("res");
        let sort = existing.iter().map(|r| r.sort).max().unwrap_or(0) + 1;
        self.conn.execute(
            "INSERT INTO sched_resources (id, project_id, kind, name, sort, active, created_at) VALUES (?1,?2,?3,?4,?5,1,?6)",
            params![id, project_id, b.kind, name, sort, self.stamp()],
        )?;
        self.audit(account, "resource.add", "resource", &id, name)?;
        self.schedule_view(account, project_id)
    }

    pub fn schedule_edit_resource(
        &self,
        account: &str,
        resource_id: &str,
        b: &ResourceEdit,
    ) -> ApiResult<ScheduleView> {
        let project_id: String = self
            .conn
            .query_row(
                "SELECT project_id FROM sched_resources WHERE id = ?1",
                [resource_id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found("资源"))?;
        self.clinic_admin(account, &project_id)?;
        if let Some(n) = &b.name {
            let n = n.trim();
            if n.is_empty() || n.chars().count() > 20 {
                return Err(ApiError::bad("bad_resource", "名称 1–20 字"));
            }
            if self
                .resources(&project_id, false)?
                .iter()
                .any(|r| r.name == n && r.id != resource_id)
            {
                return Err(ApiError::conflict("duplicate", "已有同名资源"));
            }
            self.conn.execute(
                "UPDATE sched_resources SET name = ?2 WHERE id = ?1",
                params![resource_id, n],
            )?;
        }
        if let Some(a) = b.active {
            if !a {
                let left = self
                    .resources(&project_id, true)?
                    .into_iter()
                    .filter(|r| r.id != resource_id)
                    .count();
                if left == 0 {
                    return Err(ApiError::bad("bad_resource", "至少保留一个可用资源"));
                }
            }
            self.conn.execute(
                "UPDATE sched_resources SET active = ?2 WHERE id = ?1",
                params![resource_id, a as i64],
            )?;
        }
        if let Some(s) = b.sort {
            self.conn.execute(
                "UPDATE sched_resources SET sort = ?2 WHERE id = ?1",
                params![resource_id, s],
            )?;
        }
        self.audit(account, "resource.edit", "resource", resource_id, "")?;
        self.schedule_view(account, &project_id)
    }

    fn check_service(name: &str, minutes: i64, kind: &str) -> ApiResult<()> {
        if name.is_empty() || name.chars().count() > 20 {
            return Err(ApiError::bad("bad_service", "名称 1–20 字"));
        }
        if !(10..=480).contains(&minutes) || minutes % 5 != 0 {
            return Err(ApiError::bad(
                "bad_service",
                "时长 10–480 分钟，按 5 分钟取整",
            ));
        }
        if !SERVICE_KINDS.contains(&kind) {
            return Err(ApiError::bad(
                "bad_service",
                "占用资源应为椅位、诊室、设备或不占用",
            ));
        }
        Ok(())
    }

    pub fn schedule_add_service(
        &self,
        account: &str,
        project_id: &str,
        b: &ServiceBody,
    ) -> ApiResult<ScheduleView> {
        self.clinic_admin(account, project_id)?;
        self.ensure_schedule(project_id)?;
        let name = b.name.trim();
        Self::check_service(name, b.minutes, &b.resource_kind)?;
        let existing = self.services(project_id, false)?;
        if existing.len() >= 40 {
            return Err(ApiError::bad("bad_service", "每个科室最多 40 个服务项目"));
        }
        if existing.iter().any(|s| s.name == name) {
            return Err(ApiError::conflict("duplicate", "已有同名服务项目"));
        }
        let id = self.new_id("svc");
        let sort = existing.iter().map(|s| s.sort).max().unwrap_or(0) + 1;
        self.conn.execute(
            "INSERT INTO sched_services (id, project_id, name, minutes, resource_kind, patient_bookable, active, sort, created_at)
             VALUES (?1,?2,?3,?4,?5,?6,1,?7,?8)",
            params![id, project_id, name, b.minutes, b.resource_kind, b.patient_bookable as i64, sort, self.stamp()],
        )?;
        self.audit(account, "service.add", "service", &id, name)?;
        self.schedule_view(account, project_id)
    }

    pub fn schedule_edit_service(
        &self,
        account: &str,
        service_id: &str,
        b: &ServiceEdit,
    ) -> ApiResult<ScheduleView> {
        let project_id: String = self
            .conn
            .query_row(
                "SELECT project_id FROM sched_services WHERE id = ?1",
                [service_id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found("服务项目"))?;
        self.clinic_admin(account, &project_id)?;
        let cur = self
            .services(&project_id, false)?
            .into_iter()
            .find(|s| s.id == service_id)
            .ok_or_else(|| ApiError::not_found("服务项目"))?;
        let name = b
            .name
            .as_deref()
            .map(str::trim)
            .unwrap_or(&cur.name)
            .to_string();
        let minutes = b.minutes.unwrap_or(cur.minutes);
        let kind = b.resource_kind.clone().unwrap_or(cur.resource_kind.clone());
        Self::check_service(&name, minutes, &kind)?;
        if self
            .services(&project_id, false)?
            .iter()
            .any(|s| s.name == name && s.id != service_id)
        {
            return Err(ApiError::conflict("duplicate", "已有同名服务项目"));
        }
        self.conn.execute(
            "UPDATE sched_services SET name = ?2, minutes = ?3, resource_kind = ?4, patient_bookable = ?5, active = ?6, sort = ?7 WHERE id = ?1",
            params![
                service_id,
                name,
                minutes,
                kind,
                b.patient_bookable.unwrap_or(cur.patient_bookable) as i64,
                b.active.unwrap_or(cur.active) as i64,
                b.sort.unwrap_or(cur.sort)
            ],
        )?;
        self.audit(account, "service.edit", "service", service_id, &name)?;
        self.schedule_view(account, &project_id)
    }

    /// A practitioner's own weekly hours in this project; an empty list means "follow the department".
    pub fn schedule_set_practitioner_hours(
        &self,
        account: &str,
        project_id: &str,
        practitioner_id: &str,
        b: &HoursBody,
    ) -> ApiResult<ScheduleView> {
        self.clinic_admin(account, project_id)?;
        if !self
            .care_team(project_id)?
            .iter()
            .any(|p| p.id == practitioner_id)
        {
            return Err(ApiError::bad(
                "bad_practitioner",
                "该医生不在本科室服务团队",
            ));
        }
        let rows = check_hours(&b.hours)?;
        let tx = self.conn.unchecked_transaction()?;
        self.conn.execute(
            "DELETE FROM sched_practitioner_hours WHERE project_id = ?1 AND practitioner_id = ?2",
            params![project_id, practitioner_id],
        )?;
        for r in &rows {
            self.conn.execute(
                "INSERT INTO sched_practitioner_hours (project_id, practitioner_id, weekday, opens, closes) VALUES (?1,?2,?3,?4,?5)",
                params![project_id, practitioner_id, r.weekday, r.opens, r.closes],
            )?;
        }
        tx.commit()?;
        self.audit(
            account,
            "practitioner.hours",
            "practitioner",
            practitioner_id,
            &rows.len().to_string(),
        )?;
        self.schedule_view(account, project_id)
    }

    /// Month calendar for staff: open or closed, capacity and booked minutes, counts by status.
    pub fn schedule_month(
        &self,
        account: &str,
        project_id: &str,
        month: &str,
    ) -> ApiResult<MonthView> {
        self.clinic_staff(account, project_id)?;
        self.ensure_schedule(project_id)?;
        let first = parse_day(&format!("{month}-01"))
            .map_err(|_| ApiError::bad("bad_month", "月份格式应为 YYYY-MM"))?;
        let resources = self.resources(project_id, true)?.len() as i64;
        let mut st = self.conn.prepare(
            "SELECT substr(starts_at, 1, 10), status, minutes FROM clinic_appointments
              WHERE project_id = ?1 AND starts_at BETWEEN ?2 AND ?3",
        )?;
        let appts = st
            .query_map(
                params![
                    project_id,
                    format!("{month}-01T00:00"),
                    format!("{month}-31T23:59")
                ],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                },
            )?
            .collect::<Result<Vec<_>, _>>()?;
        let mut days = Vec::new();
        let mut d = first;
        while month_of_day(&fmt_day(d)) == month {
            let key = fmt_day(d);
            let closed = self.closure(project_id, d)?;
            let open: i64 = if closed.is_some() {
                0
            } else {
                self.day_windows(project_id, d)?
                    .iter()
                    .map(|(a, b)| b - a)
                    .sum()
            };
            let mut counts = DayCounts::default();
            let mut booked = 0;
            for (_, status, minutes) in appts.iter().filter(|(k, _, _)| *k == key) {
                match status.as_str() {
                    "booked" => counts.booked += 1,
                    "arrived" => counts.arrived += 1,
                    "done" => counts.done += 1,
                    "no_show" => counts.no_show += 1,
                    _ => counts.cancelled += 1,
                }
                if matches!(status.as_str(), "booked" | "arrived" | "done") {
                    booked += minutes;
                }
            }
            days.push(MonthDay {
                day: key,
                weekday: weekday_of(d),
                closed,
                capacity_minutes: open * resources,
                booked_minutes: booked,
                counts,
            });
            match d.next_day() {
                Some(n) => d = n,
                None => break,
            }
        }
        Ok(MonthView {
            project_id: project_id.into(),
            month: month.into(),
            today: fmt_day(self.local_today()),
            days,
        })
    }

    // ---- patients: self-booking ---------------------------------------------

    fn now_local(&self) -> PrimitiveDateTime {
        let n = self.now().to_offset(LOCAL);
        PrimitiveDateTime::new(
            n.date(),
            Time::from_hms(n.hour(), n.minute(), 0).expect("time"),
        )
    }

    /// The record's project, after checking that the account owns or looks after the person.
    fn own_record(&self, account: &str, record_id: &str) -> ApiResult<String> {
        let project_id = self.record_project(record_id)?;
        if self.record_owner_account(record_id)? != account {
            return Err(ApiError::forbidden("只能为本人或代管的家人预约"));
        }
        let status: String = self.conn.query_row(
            "SELECT status FROM patient_records WHERE id = ?1",
            [record_id],
            |r| r.get(0),
        )?;
        if status != "active" {
            return Err(ApiError::conflict(
                "record_inactive",
                "该档案已停用，请联系科室",
            ));
        }
        Ok(project_id)
    }

    fn my_appt(&self, a: &ApptView, project: &ProjectView, now: PrimitiveDateTime) -> MyAppt {
        let start = parse_local(&a.starts_at).ok();
        MyAppt {
            id: a.id.clone(),
            record_id: a.record_id.clone(),
            project_name: project.name.clone(),
            place: [
                Some(project.org.name.clone()),
                project.department.as_ref().map(|d| d.name.clone()),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" · "),
            starts_at: a.starts_at.clone(),
            ends_at: a.ends_at.clone(),
            minutes: a.minutes,
            kind: a.kind.clone(),
            status: a.status.clone(),
            source: a.source.clone(),
            practitioner_name: a.practitioner_name.clone(),
            resource: a.resource.clone(),
            can_cancel: a.status == "booked"
                && start.is_some_and(|s| s - now >= Duration::minutes(CANCEL_MINUTES)),
        }
    }

    /// The next booked appointment of a record, for the patient's home.
    pub(crate) fn next_appointment(&self, record_id: &str) -> ApiResult<Option<MyAppt>> {
        let now = self.now_local();
        let next = self
            .appointments_where(
                "a.record_id = ?1 AND a.status = 'booked' AND a.starts_at >= ?2",
                &[&record_id, &fmt_local(now)],
            )?
            .into_iter()
            .next();
        match next {
            Some(a) => {
                let project = self.project_view(&self.record_project(record_id)?)?;
                Ok(Some(self.my_appt(&a.view, &project, now)))
            }
            None => Ok(None),
        }
    }

    pub fn booking_view(&self, account: &str, record_id: &str) -> ApiResult<BookingView> {
        let project_id = self.own_record(account, record_id)?;
        self.ensure_schedule(&project_id)?;
        let project = self.project_view(&project_id)?;
        let now = self.now_local();
        let (record_no, person_name, primary): (String, String, Option<String>) = self.conn.query_row(
            "SELECT pr.record_no, p.name, pr.primary_practitioner_id FROM patient_records pr JOIN persons p ON p.id = pr.person_id WHERE pr.id = ?1",
            [record_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let all = self.appointments_where("a.record_id = ?1", &[&record_id])?;
        let now_s = fmt_local(now);
        let upcoming = all
            .iter()
            .filter(|a| a.view.status == "booked" && a.view.starts_at >= now_s)
            .map(|a| self.my_appt(&a.view, &project, now))
            .collect();
        let mut past: Vec<MyAppt> = all
            .iter()
            .filter(|a| !(a.view.status == "booked" && a.view.starts_at >= now_s))
            .map(|a| self.my_appt(&a.view, &project, now))
            .collect();
        past.reverse();
        past.truncate(5);
        let mut care_team = self.care_team(&project_id)?;
        if let Some(p) = &primary {
            care_team.sort_by_key(|c| &c.id != p);
        }
        Ok(BookingView {
            record_id: record_id.into(),
            record_no,
            person_name,
            services: self
                .services(&project_id, true)?
                .into_iter()
                .filter(|s| s.patient_bookable)
                .collect(),
            care_team,
            primary_practitioner_id: primary,
            upcoming,
            past,
            rules: rules(),
            reminder: self.patient_reminder(account, &project_id, record_id)?,
            project,
        })
    }

    fn bookable_service(&self, project_id: &str, service_id: &str) -> ApiResult<ServiceView> {
        self.services(project_id, true)?
            .into_iter()
            .find(|s| s.id == service_id && s.patient_bookable)
            .ok_or_else(|| ApiError::bad("bad_service", "这个项目需要由科室为你安排"))
    }

    fn check_practitioner(&self, project_id: &str, p: Option<&str>) -> ApiResult<()> {
        if let Some(p) = p
            && !self.care_team(project_id)?.iter().any(|c| c.id == p)
        {
            return Err(ApiError::bad(
                "bad_practitioner",
                "该医生不在本科室服务团队",
            ));
        }
        Ok(())
    }

    /// Earliest bookable minute on a day: lead time from now on today, nothing on past days.
    fn earliest(&self, d: Date, now: PrimitiveDateTime) -> Option<i64> {
        let cutoff = now + Duration::minutes(LEAD_MINUTES);
        if d < cutoff.date() {
            None
        } else if d == cutoff.date() {
            Some(cutoff.hour() as i64 * 60 + cutoff.minute() as i64)
        } else {
            Some(0)
        }
    }

    pub fn booking_slots(
        &self,
        account: &str,
        record_id: &str,
        service_id: &str,
        practitioner_id: Option<&str>,
        from: Option<&str>,
        days: Option<i64>,
    ) -> ApiResult<SlotsView> {
        let project_id = self.own_record(account, record_id)?;
        self.ensure_schedule(&project_id)?;
        let service = self.bookable_service(&project_id, service_id)?;
        self.check_practitioner(&project_id, practitioner_id)?;
        let now = self.now_local();
        let today = now.date();
        let last = today + Duration::days(HORIZON_DAYS - 1);
        let mut d = match from {
            Some(f) if !f.is_empty() => parse_day(f)?.max(today),
            _ => today,
        };
        let n = days.unwrap_or(7).clamp(1, HORIZON_DAYS);
        let mut out = Vec::new();
        while out.len() < n as usize && d <= last {
            let closed = self.closure(&project_id, d)?;
            let slots = match self.earliest(d, now) {
                Some(from_min) if closed.is_none() => self
                    .free_starts(&project_id, d, &service, practitioner_id, from_min)?
                    .into_iter()
                    .map(|(m, _)| hhmm(m))
                    .collect(),
                _ => Vec::new(),
            };
            let w = weekday_of(d);
            out.push(SlotDay {
                day: fmt_day(d),
                weekday: w,
                weekday_text: WEEKDAY_TEXT[(w - 1) as usize].into(),
                closed,
                slots,
            });
            d += Duration::days(1);
        }
        Ok(SlotsView {
            record_id: record_id.into(),
            service,
            practitioner_id: practitioner_id.map(String::from),
            days: out,
        })
    }

    pub fn booking_create(
        &self,
        account: &str,
        record_id: &str,
        b: &BookBody,
    ) -> ApiResult<MyAppt> {
        let project_id = self.own_record(account, record_id)?;
        self.ensure_schedule(&project_id)?;
        let service = self.bookable_service(&project_id, &b.service_id)?;
        self.check_practitioner(&project_id, b.practitioner_id.as_deref())?;
        if b.note.chars().count() > 200 {
            return Err(ApiError::bad("bad_note", "备注不超过 200 字"));
        }
        let start = parse_local(&b.starts_at)?;
        let now = self.now_local();
        let d = start.date();
        let minute = start.hour() as i64 * 60 + start.minute() as i64;
        if d > now.date() + Duration::days(HORIZON_DAYS - 1) {
            return Err(ApiError::bad(
                "too_far",
                format!("只能预约 {HORIZON_DAYS} 天以内"),
            ));
        }
        let Some(from_min) = self.earliest(d, now).filter(|m| minute >= *m) else {
            return Err(ApiError::bad(
                "too_soon",
                format!("请至少提前 {} 小时预约", LEAD_MINUTES / 60),
            ));
        };
        let upcoming: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM clinic_appointments WHERE record_id = ?1 AND status = 'booked' AND starts_at >= ?2",
            params![record_id, fmt_local(now)],
            |r| r.get(0),
        )?;
        if upcoming >= MAX_UPCOMING {
            return Err(ApiError::conflict(
                "too_many",
                format!("已有 {MAX_UPCOMING} 个待就诊的预约，请先完成或取消一个"),
            ));
        }
        // Who sees the patient: the one they chose, else their responsible doctor when free.
        let primary: Option<String> = self.conn.query_row(
            "SELECT primary_practitioner_id FROM patient_records WHERE id = ?1",
            [record_id],
            |r| r.get(0),
        )?;
        let chosen = b.practitioner_id.clone();
        let free = self.free_starts(&project_id, d, &service, chosen.as_deref(), from_min)?;
        let Some((_, resource)) = free.into_iter().find(|(m, _)| *m == minute) else {
            return Err(ApiError::conflict(
                "slot_taken",
                "这个时间刚被约走了，请换一个",
            ));
        };
        let practitioner = match chosen {
            Some(p) => Some(p),
            None => match &primary {
                Some(p)
                    if self
                        .free_starts(&project_id, d, &service, Some(p), from_min)?
                        .iter()
                        .any(|(m, _)| *m == minute) =>
                {
                    Some(p.clone())
                }
                _ => None,
            },
        };
        let id = self.insert_appointment(&NewAppt {
            project_id: &project_id,
            record_id,
            practitioner_id: practitioner.as_deref(),
            resource: resource.as_ref(),
            service_id: Some(&service.id),
            start: at_minute(d, minute),
            minutes: service.minutes,
            kind: &service.name,
            source: "patient",
            note: b.note.trim(),
            account,
        })?;
        let row = self
            .appointments_where("a.id = ?1", &[&id])?
            .pop()
            .expect("just inserted");
        Ok(self.my_appt(&row.view, &self.project_view(&project_id)?, now))
    }

    pub fn booking_cancel(&self, account: &str, appt_id: &str) -> ApiResult<MyAppt> {
        let row = self
            .appointments_where("a.id = ?1", &[&appt_id])?
            .pop()
            .ok_or_else(|| ApiError::not_found("预约"))?;
        let project_id = self.own_record(account, &row.view.record_id)?;
        let now = self.now_local();
        let project = self.project_view(&project_id)?;
        if !self.my_appt(&row.view, &project, now).can_cancel {
            return Err(ApiError::conflict(
                "cannot_cancel",
                format!(
                    "就诊前 {} 小时内不能在线取消，请直接联系科室",
                    CANCEL_MINUTES / 60
                ),
            ));
        }
        self.conn.execute(
            "UPDATE clinic_appointments SET status = 'cancelled', updated_at = ?2 WHERE id = ?1",
            params![appt_id, self.stamp()],
        )?;
        self.audit(
            account,
            "appointment.cancel",
            "appointment",
            appt_id,
            "patient",
        )?;
        let row = self
            .appointments_where("a.id = ?1", &[&appt_id])?
            .pop()
            .expect("exists");
        Ok(self.my_appt(&row.view, &project, now))
    }
}
