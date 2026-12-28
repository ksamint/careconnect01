//! 科室工作台: the invited department's workspace.
//!
//! Six parts, each scoped to one project (a department's unit, 项目单元):
//! today's report (日报), appointments (预约) with gap filling, patient records
//! (患者档案), doctor content (医生 IP) with compliance checks, recall and repeat
//! visits (私域复购), and growth by channel (增长管理).
//!
//! "AI first, staff sign": every draft this module writes says which generator wrote
//! it. The generator here is `template`: deterministic drafts from the department's own
//! data. A language-model generator can replace it later behind the same field; until
//! then nothing claims to be written by a model. A report becomes final when an
//! admin signs it; content can only be signed by the doctor it speaks for, and only
//! when every compliance check passes. Recall messages go only to patients whose
//! record carries their own consent to recall reminders, and are queued: no delivery
//! channel (WeCom, service notices, SMS) is connected yet, and the reply says so.

use crate::core::{Core, mask_phone};
use crate::error::{ApiError, ApiResult};
use crate::model::{PractitionerView, ProjectView};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use time::format_description::well_known::Rfc3339;
use time::macros::format_description;
use time::{Date, Duration, OffsetDateTime, PrimitiveDateTime, UtcOffset};

/// The departments served so far are all in China; local times are Beijing time.
const LOCAL: UtcOffset = match UtcOffset::from_hms(8, 0, 0) {
    Ok(o) => o,
    Err(_) => UtcOffset::UTC,
};
const SLOT_MIN: i64 = 30;
pub const GENERATOR: &str = "template";
const DELIVERY_NOTE: &str =
    "发送通道尚未接入：消息已排队，接入企业微信或小程序服务通知后才会发出。";

pub const CHANNELS: &[(&str, &str)] = &[
    ("referral", "老客转介"),
    ("wechat_channels", "视频号"),
    ("xiaohongshu", "小红书"),
    ("dianping", "大众点评"),
    ("douyin", "抖音"),
    ("official", "公众号"),
    ("card", "医生邀请卡"),
    ("qr", "二维码海报"),
];
const RECALL_CHANNELS: &[(&str, &str)] = &[
    ("wecom", "企业微信一对一"),
    ("mini_notice", "小程序服务通知"),
    ("sms", "短信"),
];
const FORMATS: &[(&str, &str)] = &[
    ("video_script", "短视频脚本"),
    ("article", "图文科普"),
    ("post", "朋友圈"),
];
const CONSENTS: &[(&str, &str)] = &[
    ("recall", "接收回访与复查提醒"),
    ("research", "以编号用于研究"),
];

pub const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS clinic_settings (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- Consents the patient gives per record; staff can read them, only the patient changes them.
CREATE TABLE IF NOT EXISTS clinic_consents (
  record_id TEXT NOT NULL REFERENCES patient_records(id),
  kind TEXT NOT NULL CHECK (kind IN ('recall','research')),
  granted INTEGER NOT NULL CHECK (granted IN (0,1)),
  at TEXT NOT NULL,
  by_account TEXT NOT NULL REFERENCES accounts(id),
  PRIMARY KEY (record_id, kind)
);
CREATE TABLE IF NOT EXISTS clinic_appointments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  record_id TEXT NOT NULL REFERENCES patient_records(id),
  practitioner_id TEXT REFERENCES practitioners(id),
  chair TEXT NOT NULL,
  starts_at TEXT NOT NULL,                 -- local (Beijing) time, YYYY-MM-DDTHH:MM
  minutes INTEGER NOT NULL CHECK (minutes BETWEEN 10 AND 480),
  kind TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('booked','arrived','done','no_show','cancelled')),
  source TEXT NOT NULL CHECK (source IN ('staff','patient','ai_gap','recall')),
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL REFERENCES accounts(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS clinic_appts_day ON clinic_appointments(project_id, starts_at);
CREATE INDEX IF NOT EXISTS clinic_appts_record ON clinic_appointments(record_id, starts_at);
CREATE TABLE IF NOT EXISTS clinic_reports (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  day TEXT NOT NULL,
  data TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','signed')),
  generated_at TEXT NOT NULL,
  generated_by TEXT NOT NULL REFERENCES accounts(id),
  signed_by TEXT REFERENCES accounts(id),
  signed_at TEXT,
  UNIQUE (project_id, day)
);
CREATE TABLE IF NOT EXISTS clinic_content (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  practitioner_id TEXT NOT NULL REFERENCES practitioners(id),
  format TEXT NOT NULL CHECK (format IN ('video_script','article','post')),
  topic TEXT NOT NULL,
  body TEXT NOT NULL,
  generator TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','signed','withdrawn')),
  channels TEXT NOT NULL DEFAULT '[]',
  scheduled_for TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL REFERENCES accounts(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  signed_by TEXT REFERENCES accounts(id),
  signed_at TEXT
);
CREATE TABLE IF NOT EXISTS clinic_recall_rules (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  interval_days INTEGER NOT NULL CHECK (interval_days BETWEEN 7 AND 1095),
  created_at TEXT NOT NULL,
  UNIQUE (project_id, kind)
);
CREATE TABLE IF NOT EXISTS clinic_recall_messages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  rule_id TEXT NOT NULL REFERENCES clinic_recall_rules(id),
  record_id TEXT NOT NULL REFERENCES patient_records(id),
  channel TEXT NOT NULL CHECK (channel IN ('wecom','mini_notice','sms')),
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','cancelled')),
  created_by TEXT NOT NULL REFERENCES accounts(id),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS clinic_channel_stats (
  project_id TEXT NOT NULL REFERENCES projects(id),
  month TEXT NOT NULL,
  channel TEXT NOT NULL,
  impressions INTEGER NOT NULL CHECK (impressions >= 0),
  inquiries INTEGER NOT NULL CHECK (inquiries >= 0),
  updated_by TEXT NOT NULL REFERENCES accounts(id),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, month, channel)
);
-- Where an invitation was shared (a platform, or one piece of content), for attribution.
CREATE TABLE IF NOT EXISTS clinic_invitation_sources (
  invitation_id TEXT PRIMARY KEY REFERENCES invitations(id),
  channel TEXT NOT NULL,
  content_id TEXT REFERENCES clinic_content(id)
);
CREATE TRIGGER IF NOT EXISTS clinic_reports_final BEFORE UPDATE ON clinic_reports WHEN OLD.status = 'signed'
  BEGIN SELECT RAISE(ABORT, 'signed reports are final'); END;
CREATE TRIGGER IF NOT EXISTS clinic_reports_no_delete BEFORE DELETE ON clinic_reports
  BEGIN SELECT RAISE(ABORT, 'reports are never deleted'); END;
CREATE TRIGGER IF NOT EXISTS clinic_content_signed BEFORE UPDATE OF body, topic ON clinic_content WHEN OLD.status = 'signed'
  BEGIN SELECT RAISE(ABORT, 'signed content is final'); END;
"#;

// ---- wire types ------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct Labeled {
    pub value: String,
    pub label: String,
}

fn labeled(list: &[(&str, &str)]) -> Vec<Labeled> {
    list.iter()
        .map(|(v, l)| Labeled {
            value: (*v).into(),
            label: (*l).into(),
        })
        .collect()
}

fn label_of(list: &[(&str, &str)], v: &str) -> String {
    list.iter()
        .find(|(k, _)| *k == v)
        .map(|(_, l)| (*l).to_string())
        .unwrap_or_else(|| v.to_string())
}

#[derive(Debug, Clone, Serialize)]
pub struct ClinicPatient {
    pub record_id: String,
    pub record_no: String,
    pub name: String,
    pub sex: String,
    pub age: Option<i64>,
    pub phone_masked: String,
    pub primary_practitioner: Option<String>,
    pub channel: String,
    pub channel_label: String,
    pub recall_consent: bool,
    pub last_visit: Option<String>,
    pub next_visit: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PatientList {
    pub project: ProjectView,
    pub patients: Vec<ClinicPatient>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ApptView {
    pub id: String,
    pub record_id: String,
    pub patient_name: String,
    pub record_no: String,
    pub practitioner_id: Option<String>,
    pub practitioner_name: Option<String>,
    pub chair: String,
    pub starts_at: String,
    pub ends_at: String,
    pub minutes: i64,
    pub kind: String,
    pub status: String,
    pub source: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Gap {
    pub chair: String,
    pub starts_at: String,
    pub ends_at: String,
    pub minutes: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct GapSuggestion {
    pub record_id: String,
    pub patient_name: String,
    pub reason: String,
    pub chair: String,
    pub starts_at: String,
    pub minutes: i64,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct DayCounts {
    pub booked: i64,
    pub arrived: i64,
    pub done: i64,
    pub no_show: i64,
    pub cancelled: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DayView {
    pub project_id: String,
    pub day: String,
    pub today: String,
    pub chairs: Vec<String>,
    pub hours: Vec<Vec<String>>,
    pub appointments: Vec<ApptView>,
    pub gaps: Vec<Gap>,
    pub suggestions: Vec<GapSuggestion>,
    pub counts: DayCounts,
    pub care_team: Vec<PractitionerView>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ApptBody {
    pub record_id: String,
    pub chair: String,
    pub starts_at: String,
    pub minutes: i64,
    pub kind: String,
    pub practitioner_id: Option<String>,
    pub source: Option<String>,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ApptStatusBody {
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ConsentView {
    pub kind: String,
    pub label: String,
    pub granted: bool,
    pub at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ConsentBody {
    pub kind: String,
    pub granted: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecallStatus {
    pub rule_id: String,
    pub name: String,
    pub kind: String,
    pub interval_days: i64,
    pub last_at: Option<String>,
    pub due_at: Option<String>,
    pub due: bool,
    pub contacted_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct IntakeItem {
    pub key: String,
    pub label: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ClinicRecord {
    pub patient: ClinicPatient,
    pub project: ProjectView,
    pub intake: Vec<IntakeItem>,
    pub consents: Vec<ConsentView>,
    pub appointments: Vec<ApptView>,
    pub recall: Vec<RecallStatus>,
    pub care_team: Vec<PractitionerView>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReportItem {
    pub tone: String,
    pub text: String,
    pub link: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReportStats {
    pub booked: i64,
    pub arrived: i64,
    pub new_records: i64,
    pub recall_due: i64,
    pub gap_slots: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DailyReport {
    pub id: Option<String>,
    pub project_id: String,
    pub day: String,
    pub status: String,
    pub generator: String,
    pub stats: ReportStats,
    pub items: Vec<ReportItem>,
    pub week: Vec<DayArrivals>,
    pub generated_at: Option<String>,
    pub signed_by: Option<String>,
    pub signed_at: Option<String>,
    pub can_sign: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DayArrivals {
    pub day: String,
    pub arrived: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ComplianceCheck {
    pub key: String,
    pub label: String,
    pub passed: bool,
    pub hits: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ContentView {
    pub id: String,
    pub practitioner_id: String,
    pub practitioner_name: String,
    pub format: String,
    pub format_label: String,
    pub topic: String,
    pub body: String,
    pub generator: String,
    pub status: String,
    pub checks: Vec<ComplianceCheck>,
    pub channels: Vec<String>,
    pub scheduled_for: String,
    pub created_at: String,
    pub updated_at: String,
    pub signed_at: Option<String>,
    pub inquiries: i64,
    pub can_sign: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ContentBoard {
    pub project_id: String,
    pub practitioners: Vec<PractitionerView>,
    pub formats: Vec<Labeled>,
    pub channels: Vec<Labeled>,
    pub items: Vec<ContentView>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DraftBody {
    pub practitioner_id: String,
    pub format: String,
    pub topic: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct ContentEdit {
    pub topic: Option<String>,
    pub body: Option<String>,
    pub channels: Option<Vec<String>>,
    pub scheduled_for: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecallRuleView {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub interval_days: i64,
    pub due: i64,
    pub authorized: i64,
    pub contacted: i64,
    pub booked: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecallDue {
    pub record_id: String,
    pub patient_name: String,
    pub record_no: String,
    pub rule_id: String,
    pub rule_name: String,
    pub last_at: String,
    pub due_at: String,
    pub overdue_days: i64,
    pub authorized: bool,
    pub contacted_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecallBoard {
    pub project_id: String,
    pub rules: Vec<RecallRuleView>,
    pub due: Vec<RecallDue>,
    pub channels: Vec<Labeled>,
    pub delivery: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RecallSendBody {
    pub rule_id: String,
    pub channel: String,
    pub record_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecallSendResult {
    pub queued: i64,
    pub skipped_unauthorized: i64,
    pub skipped_contacted: i64,
    pub preview: String,
    pub delivery: String,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Funnel {
    pub impressions: i64,
    pub inquiries: i64,
    pub bookings: i64,
    pub arrivals: i64,
    pub repeat: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChannelRow {
    pub channel: String,
    pub label: String,
    pub impressions: i64,
    pub inquiries: i64,
    pub inquiries_counted: bool,
    pub bookings: i64,
    pub arrivals: i64,
    pub repeat: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct GrowthView {
    pub project_id: String,
    pub month: String,
    pub channels: Vec<ChannelRow>,
    pub funnel: Funnel,
    pub can_edit: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StatsBody {
    pub month: String,
    pub channel: String,
    pub impressions: i64,
    pub inquiries: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SourceBody {
    pub channel: String,
    pub content_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SettingsBody {
    pub chairs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Settings {
    chairs: Vec<String>,
    hours: Vec<Vec<String>>,
}

// ---- time helpers -----------------------------------------------------------

const DAY_FMT: &[time::format_description::FormatItem<'static>] =
    format_description!("[year]-[month]-[day]");
const LOCAL_FMT: &[time::format_description::FormatItem<'static>] =
    format_description!("[year]-[month]-[day]T[hour]:[minute]");

pub fn parse_day(s: &str) -> ApiResult<Date> {
    Date::parse(s, DAY_FMT).map_err(|_| ApiError::bad("bad_day", "日期格式应为 YYYY-MM-DD"))
}

fn fmt_day(d: Date) -> String {
    d.format(DAY_FMT).expect("day")
}

fn parse_local(s: &str) -> ApiResult<PrimitiveDateTime> {
    PrimitiveDateTime::parse(s, LOCAL_FMT)
        .map_err(|_| ApiError::bad("bad_time", "时间格式应为 YYYY-MM-DDTHH:MM"))
}

fn fmt_local(t: PrimitiveDateTime) -> String {
    t.format(LOCAL_FMT).expect("local")
}

/// An RFC 3339 stamp (stored in UTC) as a local calendar day.
fn stamp_day(s: &str) -> String {
    OffsetDateTime::parse(s, &Rfc3339)
        .map(|t| fmt_day(t.to_offset(LOCAL).date()))
        .unwrap_or_default()
}

fn minutes_of(t: &str) -> i64 {
    let (h, m) = t.split_once(':').unwrap_or(("0", "0"));
    h.parse::<i64>().unwrap_or(0) * 60 + m.parse::<i64>().unwrap_or(0)
}

fn hhmm(min: i64) -> String {
    format!("{:02}:{:02}", min / 60, min % 60)
}

fn month_of_day(day: &str) -> &str {
    day.get(..7).unwrap_or("")
}

// ---- compliance ---------------------------------------------------------------

const AD_WORDS: &[&str] = &[
    "根治",
    "治愈率",
    "保证",
    "包治",
    "无效退款",
    "最好",
    "最佳",
    "第一",
    "顶级",
    "100%",
    "无痛",
    "零风险",
    "无副作用",
    "特效",
    "神奇",
    "立竿见影",
];
const OUTCOME_WORDS: &[&str] = &["前后对比", "效果对比", "术前术后", "保证效果", "效果承诺"];
const PATIENT_WORDS: &[&str] = &["患者照片", "患者案例", "真实案例", "患者见证", "顾客见证"];
const PLACEHOLDER: &str = "（医生补充";

/// Deterministic checks a draft must pass before its doctor can sign it.
pub fn compliance(body: &str) -> Vec<ComplianceCheck> {
    let hits = |words: &[&str]| -> Vec<String> {
        words
            .iter()
            .filter(|w| body.contains(*w))
            .map(|w| (*w).to_string())
            .collect()
    };
    let mk = |key: &str, label: &str, hits: Vec<String>| ComplianceCheck {
        key: key.into(),
        label: label.into(),
        passed: hits.is_empty(),
        hits,
    };
    let todo = body.matches(PLACEHOLDER).count();
    vec![
        mk("ad_words", "医疗广告用语", hits(AD_WORDS)),
        mk("outcome", "无疗效承诺与前后对比", hits(OUTCOME_WORDS)),
        mk("patient_image", "未使用患者形象", hits(PATIENT_WORDS)),
        mk(
            "complete",
            "医生已补全专业内容",
            if todo > 0 {
                vec![format!("还有 {todo} 处待补充")]
            } else {
                vec![]
            },
        ),
    ]
}

fn draft_text(format: &str, topic: &str, doctor: &str, title: &str, specialty: &str) -> String {
    let who = format!("{doctor}{title}");
    match format {
        "video_script" => format!(
            "【开场 0–5 秒】{topic}？门诊里很多人问过我。\n\
             【讲解 5–35 秒】（医生补充：用两三句话讲清楚原因和常见做法）\n\
             【提醒 35–50 秒】如果持续疼痛、出血或明显不适，请及时联系我们，不要自行处理。\n\
             【结尾 50–60 秒】我是{who}，主要做{specialty}，每一步都给你讲清楚。"
        ),
        "article" => format!(
            "标题：{topic}\n\n\
             一、为什么会有这个问题\n（医生补充：原因与常见误区）\n\n\
             二、怎么做更合适\n（医生补充：日常做法与就诊时机）\n\n\
             三、什么时候要尽快来\n出现持续疼痛、出血、肿胀，或原有情况明显加重时，请尽快预约复诊。\n\n\
             作者：{who}（{specialty}）"
        ),
        _ => format!(
            "{topic}\n（医生补充：一句话要点）\n有疑问可以在小程序里给我留言，我会尽量当天回复。——{who}"
        ),
    }
}

fn recall_text(name: &str, rule: &str, kind: &str, last: &str, dept: &str) -> String {
    format!(
        "{name}您好，这里是{dept}。您上次{kind}是 {last}，{rule}。需要的话可以在小程序里选一个方便的时间，我们为您预留。回复“退订”可不再接收此类提醒。"
    )
}

// ---- core ---------------------------------------------------------------------

struct RecordRow {
    id: String,
    record_no: String,
    name: String,
    sex: String,
    birth_date: String,
    phone: String,
    primary: Option<String>,
    channel: String,
    created_at: String,
    intake: String,
}

/// (id, data, status, generated_at, signer name, signed_at)
type SavedReport = (
    String,
    String,
    String,
    String,
    Option<String>,
    Option<String>,
);

struct ApptRow {
    view: ApptView,
}

struct RuleRow {
    id: String,
    name: String,
    kind: String,
    interval_days: i64,
}

impl Core {
    fn local_today(&self) -> Date {
        self.now().to_offset(LOCAL).date()
    }

    /// A requested day, or today (Beijing time) when none is given.
    pub fn clinic_resolve_day(&self, day: Option<&str>) -> ApiResult<String> {
        match day {
            Some(d) if !d.is_empty() => Ok(fmt_day(parse_day(d)?)),
            _ => Ok(fmt_day(self.local_today())),
        }
    }

    pub fn clinic_resolve_month(&self, month: Option<&str>) -> String {
        match month {
            Some(m) if !m.is_empty() => m.to_string(),
            _ => month_of_day(&fmt_day(self.local_today())).to_string(),
        }
    }

    /// Workspace staff: any project role except researcher (who sees de-identified data only).
    fn clinic_staff(&self, account: &str, project_id: &str) -> ApiResult<String> {
        match self.project_role(account, project_id)? {
            Some(r) if r != "researcher" => Ok(r),
            _ => Err(ApiError::forbidden(
                "只有本科室的医护或管理员可以使用工作台",
            )),
        }
    }

    fn clinic_admin(&self, account: &str, project_id: &str) -> ApiResult<()> {
        match self.clinic_staff(account, project_id)?.as_str() {
            "org_admin" | "project_admin" => Ok(()),
            _ => Err(ApiError::forbidden("只有机构或科室管理员可以操作")),
        }
    }

    fn settings(&self, project_id: &str) -> ApiResult<Settings> {
        let saved: Option<String> = self
            .conn
            .query_row(
                "SELECT data FROM clinic_settings WHERE project_id = ?1",
                [project_id],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(s) = saved {
            return Ok(serde_json::from_str(&s)?);
        }
        let template = self.project_view(project_id)?.template_code;
        let (word, n) = match template.as_str() {
            "dental" => ("椅位", 4),
            "psychology" => ("咨询室", 3),
            "tcm" => ("诊室", 3),
            _ => ("诊室", 2),
        };
        Ok(Settings {
            chairs: (1..=n).map(|i| format!("{word} {i}")).collect(),
            hours: vec![
                vec!["09:00".into(), "12:00".into()],
                vec!["14:00".into(), "17:00".into()],
            ],
        })
    }

    pub fn clinic_update_settings(
        &self,
        account: &str,
        project_id: &str,
        b: &SettingsBody,
    ) -> ApiResult<Value> {
        self.clinic_admin(account, project_id)?;
        let chairs: Vec<String> = b
            .chairs
            .iter()
            .map(|c| c.trim().to_string())
            .filter(|c| !c.is_empty())
            .collect();
        if chairs.is_empty() || chairs.len() > 20 || chairs.iter().any(|c| c.chars().count() > 20) {
            return Err(ApiError::bad(
                "bad_chairs",
                "椅位或诊室需 1–20 个，名称不超过 20 字",
            ));
        }
        let mut s = self.settings(project_id)?;
        s.chairs = chairs;
        self.conn.execute(
            "INSERT INTO clinic_settings (project_id, data, updated_at) VALUES (?1,?2,?3)
             ON CONFLICT(project_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
            params![project_id, serde_json::to_string(&s)?, self.stamp()],
        )?;
        self.audit(
            account,
            "clinic.settings",
            "project",
            project_id,
            &s.chairs.join(","),
        )?;
        Ok(json!({ "ok": true }))
    }

    fn records(&self, project_id: &str, record_id: Option<&str>) -> ApiResult<Vec<RecordRow>> {
        let mut st = self.conn.prepare(
            "SELECT pr.id, pr.record_no, p.name, p.sex, p.birth_date, p.phone, prac.name,
                    COALESCE(src.channel, i.channel), pr.created_at, pr.intake
               FROM patient_records pr
               JOIN persons p ON p.id = pr.person_id
               JOIN enrollment_requests r ON r.id = pr.request_id
               JOIN invitations i ON i.id = r.invitation_id
               LEFT JOIN clinic_invitation_sources src ON src.invitation_id = i.id
               LEFT JOIN practitioners prac ON prac.id = pr.primary_practitioner_id
              WHERE pr.project_id = ?1 AND pr.status = 'active' AND (?2 IS NULL OR pr.id = ?2)
              ORDER BY pr.created_at, pr.id",
        )?;
        let rows = st
            .query_map(params![project_id, record_id], |r| {
                Ok(RecordRow {
                    id: r.get(0)?,
                    record_no: r.get(1)?,
                    name: r.get(2)?,
                    sex: r.get(3)?,
                    birth_date: r.get(4)?,
                    phone: r.get(5)?,
                    primary: r.get(6)?,
                    channel: r.get(7)?,
                    created_at: r.get(8)?,
                    intake: r.get(9)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    fn consent(&self, record_id: &str, kind: &str) -> ApiResult<Option<(bool, String)>> {
        Ok(self
            .conn
            .query_row(
                "SELECT granted, at FROM clinic_consents WHERE record_id = ?1 AND kind = ?2",
                params![record_id, kind],
                |r| Ok((r.get::<_, i64>(0)? == 1, r.get(1)?)),
            )
            .optional()?)
    }

    fn appointments_where(
        &self,
        clause: &str,
        args: &[&dyn rusqlite::ToSql],
    ) -> ApiResult<Vec<ApptRow>> {
        let sql = format!(
            "SELECT a.id, a.record_id, p.name, pr.record_no, a.practitioner_id, prac.name, a.chair, a.starts_at,
                    a.minutes, a.kind, a.status, a.source, a.note
               FROM clinic_appointments a
               JOIN patient_records pr ON pr.id = a.record_id
               JOIN persons p ON p.id = pr.person_id
               LEFT JOIN practitioners prac ON prac.id = a.practitioner_id
              WHERE {clause} ORDER BY a.starts_at, a.chair, a.id"
        );
        let mut st = self.conn.prepare(&sql)?;
        let rows = st
            .query_map(args, |r| {
                let starts: String = r.get(7)?;
                let minutes: i64 = r.get(8)?;
                let ends = PrimitiveDateTime::parse(&starts, LOCAL_FMT)
                    .map(|t| fmt_local(t + Duration::minutes(minutes)))
                    .unwrap_or_default();
                Ok(ApptRow {
                    view: ApptView {
                        id: r.get(0)?,
                        record_id: r.get(1)?,
                        patient_name: r.get(2)?,
                        record_no: r.get(3)?,
                        practitioner_id: r.get(4)?,
                        practitioner_name: r.get(5)?,
                        chair: r.get(6)?,
                        starts_at: starts,
                        ends_at: ends,
                        minutes,
                        kind: r.get(9)?,
                        status: r.get(10)?,
                        source: r.get(11)?,
                        note: r.get(12)?,
                    },
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    fn patient_view(&self, r: &RecordRow, today: Date) -> ApiResult<ClinicPatient> {
        let age = Date::parse(&r.birth_date, DAY_FMT).ok().map(|b| {
            let mut a = today.year() - b.year();
            if (today.month() as u8, today.day()) < (b.month() as u8, b.day()) {
                a -= 1;
            }
            a as i64
        });
        let now = fmt_local(today.midnight());
        let last_visit: Option<String> = self.conn.query_row(
            "SELECT MAX(starts_at) FROM clinic_appointments WHERE record_id = ?1 AND status IN ('arrived','done') AND starts_at < ?2",
            params![r.id, format!("{}T23:59", fmt_day(today))],
            |x| x.get(0),
        )?;
        let next_visit: Option<String> = self.conn.query_row(
            "SELECT MIN(starts_at) FROM clinic_appointments WHERE record_id = ?1 AND status = 'booked' AND starts_at >= ?2",
            params![r.id, now],
            |x| x.get(0),
        )?;
        Ok(ClinicPatient {
            record_id: r.id.clone(),
            record_no: r.record_no.clone(),
            name: r.name.clone(),
            sex: r.sex.clone(),
            age,
            phone_masked: mask_phone(&r.phone),
            primary_practitioner: r.primary.clone(),
            channel: r.channel.clone(),
            channel_label: label_of(CHANNELS, &r.channel),
            recall_consent: self.consent(&r.id, "recall")?.map(|c| c.0).unwrap_or(false),
            last_visit: last_visit.map(|s| s[..10].to_string()),
            next_visit,
            created_at: stamp_day(&r.created_at),
        })
    }

    pub fn clinic_patients(&self, account: &str, project_id: &str) -> ApiResult<PatientList> {
        self.clinic_staff(account, project_id)?;
        let today = self.local_today();
        let patients = self
            .records(project_id, None)?
            .iter()
            .map(|r| self.patient_view(r, today))
            .collect::<ApiResult<Vec<_>>>()?;
        Ok(PatientList {
            project: self.project_view(project_id)?,
            patients,
        })
    }

    fn record_project(&self, record_id: &str) -> ApiResult<String> {
        self.conn
            .query_row(
                "SELECT project_id FROM patient_records WHERE id = ?1",
                [record_id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found("档案"))
    }

    pub fn clinic_record(&self, account: &str, record_id: &str) -> ApiResult<ClinicRecord> {
        let project_id = self.record_project(record_id)?;
        self.clinic_staff(account, &project_id)?;
        self.record_detail(&project_id, record_id)
    }

    fn record_detail(&self, project_id: &str, record_id: &str) -> ApiResult<ClinicRecord> {
        let today = self.local_today();
        let row = self
            .records(project_id, Some(record_id))?
            .pop()
            .ok_or_else(|| ApiError::not_found("档案"))?;
        let answers: BTreeMap<String, Value> =
            serde_json::from_str(&row.intake).unwrap_or_default();
        let project = self.project_view(project_id)?;
        let fields = crate::catalog::template(&project.template_code)
            .map(|t| t.intake.clone())
            .unwrap_or_default();
        let zh = |m: &crate::catalog::I18n, fallback: &str| {
            m.get("zh").cloned().unwrap_or_else(|| fallback.to_string())
        };
        let intake = fields
            .iter()
            .filter_map(|f| {
                let raw = answers.get(&f.key)?;
                let raw = raw
                    .as_str()
                    .map(String::from)
                    .unwrap_or_else(|| raw.to_string());
                let value = f
                    .options
                    .iter()
                    .find(|o| o.value == raw)
                    .map(|o| zh(&o.label, &raw))
                    .unwrap_or(raw);
                (!value.is_empty()).then(|| IntakeItem {
                    key: f.key.clone(),
                    label: zh(&f.label, &f.key),
                    value,
                })
            })
            .collect();
        let consents = CONSENTS
            .iter()
            .map(|(k, l)| {
                let c = self.consent(record_id, k)?;
                Ok(ConsentView {
                    kind: (*k).into(),
                    label: (*l).into(),
                    granted: c.as_ref().map(|c| c.0).unwrap_or(false),
                    at: c.map(|c| stamp_day(&c.1)),
                })
            })
            .collect::<ApiResult<Vec<_>>>()?;
        let mut appointments: Vec<ApptView> = self
            .appointments_where("a.record_id = ?1", &[&record_id])?
            .into_iter()
            .map(|a| a.view)
            .collect();
        appointments.reverse();
        let rules = self.rules(project_id)?;
        let recall = rules
            .iter()
            .map(|rule| {
                let (last, due_at, due, contacted) = self.recall_state(record_id, rule, today)?;
                Ok(RecallStatus {
                    rule_id: rule.id.clone(),
                    name: rule.name.clone(),
                    kind: rule.kind.clone(),
                    interval_days: rule.interval_days,
                    last_at: last,
                    due_at,
                    due,
                    contacted_at: contacted,
                })
            })
            .collect::<ApiResult<Vec<_>>>()?;
        Ok(ClinicRecord {
            patient: self.patient_view(&row, today)?,
            project,
            intake,
            consents,
            appointments,
            recall,
            care_team: self.care_team(project_id)?,
        })
    }

    fn record_owner_account(&self, record_id: &str) -> ApiResult<String> {
        Ok(self.conn.query_row(
            "SELECT p.account_id FROM patient_records pr JOIN persons p ON p.id = pr.person_id WHERE pr.id = ?1",
            [record_id],
            |r| r.get(0),
        )?)
    }

    /// The patient's own consents for one record (also readable by the department's staff).
    pub fn clinic_consents(&self, account: &str, record_id: &str) -> ApiResult<Vec<ConsentView>> {
        let project_id = self.record_project(record_id)?;
        if self.record_owner_account(record_id)? != account {
            self.clinic_staff(account, &project_id)?;
        }
        Ok(self.record_detail(&project_id, record_id)?.consents)
    }

    /// The patient (or the family member who looks after them) changes a consent.
    pub fn clinic_set_consent(
        &self,
        account: &str,
        record_id: &str,
        b: &ConsentBody,
    ) -> ApiResult<Vec<ConsentView>> {
        let project_id = self.record_project(record_id)?;
        if self.record_owner_account(record_id)? != account {
            return Err(ApiError::forbidden("授权只能由本人或代管家人修改"));
        }
        if !CONSENTS.iter().any(|(k, _)| *k == b.kind) {
            return Err(ApiError::bad("bad_consent", "未知的授权类型"));
        }
        self.conn.execute(
            "INSERT INTO clinic_consents (record_id, kind, granted, at, by_account) VALUES (?1,?2,?3,?4,?5)
             ON CONFLICT(record_id, kind) DO UPDATE SET granted = excluded.granted, at = excluded.at, by_account = excluded.by_account",
            params![record_id, b.kind, b.granted as i64, self.stamp(), account],
        )?;
        self.audit(
            account,
            if b.granted {
                "consent.grant"
            } else {
                "consent.revoke"
            },
            "patient_record",
            record_id,
            &b.kind,
        )?;
        Ok(self.record_detail(&project_id, record_id)?.consents)
    }

    // ---- appointments ---------------------------------------------------------

    pub fn clinic_day(&self, account: &str, project_id: &str, day: &str) -> ApiResult<DayView> {
        self.clinic_staff(account, project_id)?;
        let d = parse_day(day)?;
        self.day_view(project_id, d)
    }

    fn day_view(&self, project_id: &str, d: Date) -> ApiResult<DayView> {
        let s = self.settings(project_id)?;
        let day = fmt_day(d);
        let from = format!("{day}T00:00");
        let to = format!("{day}T23:59");
        let appointments: Vec<ApptView> = self
            .appointments_where(
                "a.project_id = ?1 AND a.starts_at BETWEEN ?2 AND ?3",
                &[&project_id, &from, &to],
            )?
            .into_iter()
            .map(|a| a.view)
            .collect();
        let mut counts = DayCounts::default();
        for a in &appointments {
            match a.status.as_str() {
                "booked" => counts.booked += 1,
                "arrived" => counts.arrived += 1,
                "done" => counts.done += 1,
                "no_show" => counts.no_show += 1,
                _ => counts.cancelled += 1,
            }
        }
        let today = self.local_today();
        let now_local = self.now().to_offset(LOCAL);
        let from_min = if d == today {
            let m = now_local.hour() as i64 * 60 + now_local.minute() as i64;
            (m + SLOT_MIN - 1) / SLOT_MIN * SLOT_MIN
        } else if d < today {
            24 * 60
        } else {
            0
        };
        let gaps = Self::gaps(&s, &appointments, &day, from_min);
        let mut candidates: Vec<RecallDue> = self
            .recall_due(project_id, today)?
            .into_iter()
            .filter(|r| r.authorized)
            .collect();
        candidates.sort_by(|a, b| {
            b.overdue_days
                .cmp(&a.overdue_days)
                .then(a.record_id.cmp(&b.record_id))
        });
        let rules = self.rules(project_id)?;
        let suggestions = gaps
            .iter()
            .filter(|g| g.minutes >= 60)
            .zip(candidates.iter())
            .map(|(g, c)| {
                let kind = rules
                    .iter()
                    .find(|r| r.id == c.rule_id)
                    .map(|r| r.kind.clone())
                    .unwrap_or_default();
                GapSuggestion {
                    record_id: c.record_id.clone(),
                    patient_name: c.patient_name.clone(),
                    reason: format!("{}超期 {} 天 · 本人同意接收回访", kind, c.overdue_days),
                    chair: g.chair.clone(),
                    starts_at: g.starts_at.clone(),
                    minutes: 60,
                    kind,
                }
            })
            .collect();
        Ok(DayView {
            project_id: project_id.into(),
            day,
            today: fmt_day(today),
            chairs: s.chairs.clone(),
            hours: s.hours.clone(),
            appointments,
            gaps,
            suggestions,
            counts,
            care_team: self.care_team(project_id)?,
        })
    }

    /// Free stretches of at least one slot in working hours, per chair, from `from_min` on.
    fn gaps(s: &Settings, appts: &[ApptView], day: &str, from_min: i64) -> Vec<Gap> {
        let mut out = Vec::new();
        for chair in &s.chairs {
            let mut busy: Vec<(i64, i64)> = appts
                .iter()
                .filter(|a| &a.chair == chair && a.status != "cancelled" && a.status != "no_show")
                .map(|a| {
                    let start = minutes_of(a.starts_at.get(11..16).unwrap_or("00:00"));
                    (start, start + a.minutes)
                })
                .collect();
            busy.sort();
            for h in &s.hours {
                let (open, close) = (minutes_of(&h[0]).max(from_min), minutes_of(&h[1]));
                if close <= open {
                    continue;
                }
                let mut t = open;
                for (b0, b1) in busy.iter().filter(|(b0, b1)| *b1 > open && *b0 < close) {
                    if *b0 - t >= SLOT_MIN {
                        out.push((chair.clone(), t, *b0));
                    }
                    t = t.max(*b1);
                }
                if close - t >= SLOT_MIN {
                    out.push((chair.clone(), t, close));
                }
            }
        }
        out.into_iter()
            .map(|(chair, a, b)| Gap {
                chair,
                starts_at: format!("{day}T{}", hhmm(a)),
                ends_at: format!("{day}T{}", hhmm(b)),
                minutes: b - a,
            })
            .collect()
    }

    pub fn clinic_book(
        &self,
        account: &str,
        project_id: &str,
        b: &ApptBody,
    ) -> ApiResult<ApptView> {
        self.clinic_staff(account, project_id)?;
        let s = self.settings(project_id)?;
        if !s.chairs.contains(&b.chair) {
            return Err(ApiError::bad("bad_chair", "没有这个椅位或诊室"));
        }
        let start = parse_local(&b.starts_at)?;
        if !(10..=480).contains(&b.minutes) {
            return Err(ApiError::bad("bad_minutes", "时长须为 10–480 分钟"));
        }
        let kind = b.kind.trim();
        if kind.is_empty() || kind.chars().count() > 20 {
            return Err(ApiError::bad("bad_kind", "请填写就诊项目（不超过 20 字）"));
        }
        let source = b.source.as_deref().unwrap_or("staff");
        if !matches!(source, "staff" | "ai_gap" | "recall") {
            return Err(ApiError::bad("bad_source", "未知的预约来源"));
        }
        if b.note.chars().count() > 200 {
            return Err(ApiError::bad("bad_note", "备注不超过 200 字"));
        }
        if self.record_project(&b.record_id)? != project_id {
            return Err(ApiError::bad("bad_record", "该档案不属于本科室"));
        }
        if let Some(p) = &b.practitioner_id
            && !self.care_team(project_id)?.iter().any(|c| &c.id == p)
        {
            return Err(ApiError::bad(
                "bad_practitioner",
                "该医生不在本科室服务团队",
            ));
        }
        let end = start + Duration::minutes(b.minutes);
        let day = fmt_day(start.date());
        let clash = self
            .appointments_where(
                "a.project_id = ?1 AND a.chair = ?2 AND a.starts_at BETWEEN ?3 AND ?4 AND a.status IN ('booked','arrived','done')",
                &[&project_id, &b.chair, &format!("{day}T00:00"), &format!("{day}T23:59")],
            )?
            .into_iter()
            .any(|a| {
                let s0 = parse_local(&a.view.starts_at).ok();
                s0.is_some_and(|s0| s0 < end && start < s0 + Duration::minutes(a.view.minutes))
            });
        if clash {
            return Err(ApiError::conflict("slot_taken", "该时段已有预约"));
        }
        let id = self.new_id("apt");
        let now = self.stamp();
        self.conn.execute(
            "INSERT INTO clinic_appointments (id, project_id, record_id, practitioner_id, chair, starts_at, minutes, kind, status, source, note, created_by, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'booked',?9,?10,?11,?12,?12)",
            params![id, project_id, b.record_id, b.practitioner_id, b.chair, fmt_local(start), b.minutes, kind, source, b.note.trim(), account, now],
        )?;
        self.audit(account, "appointment.book", "appointment", &id, source)?;
        Ok(self
            .appointments_where("a.id = ?1", &[&id])?
            .pop()
            .expect("just inserted")
            .view)
    }

    pub fn clinic_appt_status(
        &self,
        account: &str,
        appt_id: &str,
        b: &ApptStatusBody,
    ) -> ApiResult<ApptView> {
        let row = self
            .appointments_where("a.id = ?1", &[&appt_id])?
            .pop()
            .ok_or_else(|| ApiError::not_found("预约"))?;
        let project_id: String = self.conn.query_row(
            "SELECT project_id FROM clinic_appointments WHERE id = ?1",
            [appt_id],
            |r| r.get(0),
        )?;
        self.clinic_staff(account, &project_id)?;
        let allowed = match row.view.status.as_str() {
            "booked" => &["arrived", "no_show", "cancelled"][..],
            "arrived" => &["done", "cancelled"][..],
            _ => &[][..],
        };
        if !allowed.contains(&b.status.as_str()) {
            return Err(ApiError::conflict(
                "bad_transition",
                format!(
                    "预约当前为「{}」，不能改为「{}」",
                    row.view.status, b.status
                ),
            ));
        }
        self.conn.execute(
            "UPDATE clinic_appointments SET status = ?2, updated_at = ?3 WHERE id = ?1",
            params![appt_id, b.status, self.stamp()],
        )?;
        self.audit(
            account,
            "appointment.status",
            "appointment",
            appt_id,
            &b.status,
        )?;
        Ok(self
            .appointments_where("a.id = ?1", &[&appt_id])?
            .pop()
            .expect("exists")
            .view)
    }

    // ---- recall ---------------------------------------------------------------

    fn rules(&self, project_id: &str) -> ApiResult<Vec<RuleRow>> {
        let mut st = self.conn.prepare(
            "SELECT id, name, kind, interval_days FROM clinic_recall_rules WHERE project_id = ?1 ORDER BY interval_days, id",
        )?;
        let rows = st
            .query_map([project_id], |r| {
                Ok(RuleRow {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    kind: r.get(2)?,
                    interval_days: r.get(3)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// (last done, due day, due now, contacted since due) for one record and rule.
    #[allow(clippy::type_complexity)]
    fn recall_state(
        &self,
        record_id: &str,
        rule: &RuleRow,
        today: Date,
    ) -> ApiResult<(Option<String>, Option<String>, bool, Option<String>)> {
        let last: Option<String> = self.conn.query_row(
            "SELECT MAX(starts_at) FROM clinic_appointments WHERE record_id = ?1 AND kind = ?2 AND status = 'done'",
            params![record_id, rule.kind],
            |r| r.get(0),
        )?;
        let Some(last) = last else {
            return Ok((None, None, false, None));
        };
        let last_day = parse_day(&last[..10])?;
        let due_day = last_day + Duration::days(rule.interval_days);
        let booked: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM clinic_appointments WHERE record_id = ?1 AND kind = ?2 AND status = 'booked' AND starts_at > ?3",
            params![record_id, rule.kind, last],
            |r| r.get(0),
        )?;
        let contacted: Option<String> = self
            .conn
            .query_row(
                "SELECT created_at FROM clinic_recall_messages WHERE record_id = ?1 AND rule_id = ?2 AND status = 'queued' ORDER BY created_at DESC LIMIT 1",
                params![record_id, rule.id],
                |r| r.get(0),
            )
            .optional()?
            .map(|s: String| stamp_day(&s))
            .filter(|d| d.as_str() >= fmt_day(due_day).as_str());
        Ok((
            Some(fmt_day(last_day)),
            Some(fmt_day(due_day)),
            due_day <= today && booked == 0,
            contacted,
        ))
    }

    fn recall_due(&self, project_id: &str, today: Date) -> ApiResult<Vec<RecallDue>> {
        let rules = self.rules(project_id)?;
        let mut out = Vec::new();
        for r in self.records(project_id, None)? {
            let authorized = self.consent(&r.id, "recall")?.map(|c| c.0).unwrap_or(false);
            for rule in &rules {
                let (last, due_at, due, contacted) = self.recall_state(&r.id, rule, today)?;
                if !due {
                    continue;
                }
                let due_at = due_at.unwrap_or_default();
                let overdue = parse_day(&due_at)
                    .map(|d| (today - d).whole_days())
                    .unwrap_or(0);
                out.push(RecallDue {
                    record_id: r.id.clone(),
                    patient_name: r.name.clone(),
                    record_no: r.record_no.clone(),
                    rule_id: rule.id.clone(),
                    rule_name: rule.name.clone(),
                    last_at: last.unwrap_or_default(),
                    due_at,
                    overdue_days: overdue,
                    authorized,
                    contacted_at: contacted,
                });
            }
        }
        Ok(out)
    }

    pub fn clinic_recall(&self, account: &str, project_id: &str) -> ApiResult<RecallBoard> {
        self.clinic_staff(account, project_id)?;
        let today = self.local_today();
        let due = self.recall_due(project_id, today)?;
        let rules = self
            .rules(project_id)?
            .into_iter()
            .map(|rule| {
                let mine: Vec<&RecallDue> = due.iter().filter(|d| d.rule_id == rule.id).collect();
                let booked: i64 = self.conn.query_row(
                    "SELECT COUNT(DISTINCT m.record_id) FROM clinic_recall_messages m
                       JOIN clinic_appointments a ON a.record_id = m.record_id AND a.kind = ?2
                        AND a.created_at >= m.created_at AND a.status != 'cancelled'
                      WHERE m.rule_id = ?1 AND m.status = 'queued'",
                    params![rule.id, rule.kind],
                    |r| r.get(0),
                )?;
                Ok(RecallRuleView {
                    id: rule.id.clone(),
                    name: rule.name.clone(),
                    kind: rule.kind.clone(),
                    interval_days: rule.interval_days,
                    due: mine.len() as i64,
                    authorized: mine.iter().filter(|d| d.authorized).count() as i64,
                    contacted: mine.iter().filter(|d| d.contacted_at.is_some()).count() as i64,
                    booked,
                })
            })
            .collect::<ApiResult<Vec<_>>>()?;
        Ok(RecallBoard {
            project_id: project_id.into(),
            rules,
            due,
            channels: labeled(RECALL_CHANNELS),
            delivery: DELIVERY_NOTE.into(),
        })
    }

    pub fn clinic_recall_send(
        &self,
        account: &str,
        project_id: &str,
        b: &RecallSendBody,
    ) -> ApiResult<RecallSendResult> {
        self.clinic_staff(account, project_id)?;
        if !RECALL_CHANNELS.iter().any(|(k, _)| *k == b.channel) {
            return Err(ApiError::bad("bad_channel", "未知的发送方式"));
        }
        let rule = self
            .rules(project_id)?
            .into_iter()
            .find(|r| r.id == b.rule_id)
            .ok_or_else(|| ApiError::not_found("回访分组"))?;
        let dept = self
            .project_view(project_id)?
            .department
            .map(|d| d.name)
            .unwrap_or_else(|| "科室".into());
        let today = self.local_today();
        let due: Vec<RecallDue> = self
            .recall_due(project_id, today)?
            .into_iter()
            .filter(|d| d.rule_id == rule.id)
            .filter(|d| {
                b.record_ids
                    .as_ref()
                    .is_none_or(|ids| ids.contains(&d.record_id))
            })
            .collect();
        let (mut queued, mut unauthorized, mut contacted) = (0, 0, 0);
        let mut preview = String::new();
        let tx = self.conn.unchecked_transaction()?;
        for d in &due {
            if !d.authorized {
                unauthorized += 1;
                continue;
            }
            if d.contacted_at.is_some() {
                contacted += 1;
                continue;
            }
            let text = recall_text(
                &d.patient_name,
                &format!("已经到了{}的时间", rule.name.trim_end_matches("到期")),
                &rule.kind,
                &d.last_at,
                &dept,
            );
            if preview.is_empty() {
                preview = text.clone();
            }
            let id = self.new_id("rcl");
            self.conn.execute(
                "INSERT INTO clinic_recall_messages (id, project_id, rule_id, record_id, channel, body, status, created_by, created_at)
                 VALUES (?1,?2,?3,?4,?5,?6,'queued',?7,?8)",
                params![id, project_id, rule.id, d.record_id, b.channel, text, account, self.stamp()],
            )?;
            queued += 1;
        }
        self.audit(
            account,
            "recall.queue",
            "recall_rule",
            &rule.id,
            &format!("queued={queued} unauthorized={unauthorized} contacted={contacted}"),
        )?;
        tx.commit()?;
        Ok(RecallSendResult {
            queued,
            skipped_unauthorized: unauthorized,
            skipped_contacted: contacted,
            preview,
            delivery: DELIVERY_NOTE.into(),
        })
    }

    // ---- daily report ---------------------------------------------------------

    fn report_draft(
        &self,
        project_id: &str,
        d: Date,
    ) -> ApiResult<(ReportStats, Vec<ReportItem>, Vec<DayArrivals>)> {
        let view = self.day_view(project_id, d)?;
        let day = fmt_day(d);
        let today = self.local_today();
        let due = self.recall_due(project_id, today)?;
        let new_records = self
            .records(project_id, None)?
            .iter()
            .filter(|r| stamp_day(&r.created_at) == day)
            .count() as i64;
        let gap_slots: i64 = view.gaps.iter().map(|g| g.minutes / SLOT_MIN).sum();
        let stats = ReportStats {
            booked: view
                .appointments
                .iter()
                .filter(|a| a.status != "cancelled")
                .count() as i64,
            arrived: view.counts.arrived + view.counts.done,
            new_records,
            recall_due: due.len() as i64,
            gap_slots,
        };
        let mut items = Vec::new();
        let prev = self.day_view(project_id, d - Duration::days(1))?;
        let prev_booked = prev
            .appointments
            .iter()
            .filter(|a| a.status != "cancelled")
            .count();
        if prev_booked > 0 {
            items.push(ReportItem {
                tone: if prev.counts.no_show > 0 {
                    "alert"
                } else {
                    "info"
                }
                .into(),
                text: format!(
                    "昨日预约 {} 人，到诊 {} 人{}。",
                    prev_booked,
                    prev.counts.arrived + prev.counts.done,
                    if prev.counts.no_show > 0 {
                        format!("，爽约 {} 人，建议今天电话回访", prev.counts.no_show)
                    } else {
                        String::new()
                    }
                ),
                link: "appointments".into(),
            });
        }
        if let Some(first) = view
            .gaps
            .iter()
            .min_by(|a, b| a.starts_at.cmp(&b.starts_at))
        {
            let chairs: std::collections::BTreeSet<&str> =
                view.gaps.iter().map(|g| g.chair.as_str()).collect();
            let free: i64 = view.gaps.iter().map(|g| g.minutes).sum();
            items.push(ReportItem {
                tone: "action".into(),
                text: format!(
                    "{} 个椅位还有 {} 段空档，共 {} 小时{}，最早 {}；{} 位到期且同意回访的患者可以补位。",
                    chairs.len(),
                    view.gaps.len(),
                    free / 60,
                    if free % 60 >= 30 { " 30 分" } else { "" },
                    first.starts_at.get(11..16).unwrap_or(""),
                    view.suggestions.len()
                ),
                link: "appointments".into(),
            });
        }
        let mut by_rule: Vec<(String, i64, i64)> = Vec::new();
        for r in &due {
            match by_rule.iter_mut().find(|x| x.0 == r.rule_name) {
                Some(x) => {
                    x.1 += 1;
                    x.2 += r.authorized as i64;
                }
                None => by_rule.push((r.rule_name.clone(), 1, r.authorized as i64)),
            }
        }
        by_rule.sort_by_key(|x| std::cmp::Reverse(x.1));
        for (name, n, ok) in by_rule.iter().take(2) {
            items.push(ReportItem {
                tone: "action".into(),
                text: format!("{name} {n} 人，其中 {ok} 人同意接收回访，建议今天发起。"),
                link: "recall".into(),
            });
        }
        let pending: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM enrollment_requests WHERE project_id = ?1 AND status = 'pending'",
            [project_id],
            |r| r.get(0),
        )?;
        if pending > 0 {
            items.push(ReportItem {
                tone: "action".into(),
                text: format!("{pending} 份建档申请等待确认。"),
                link: "queue".into(),
            });
        }
        let unsigned: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM clinic_content WHERE project_id = ?1 AND status = 'draft'",
            [project_id],
            |r| r.get(0),
        )?;
        if unsigned > 0 {
            items.push(ReportItem {
                tone: "info".into(),
                text: format!("{unsigned} 篇医生内容草稿待医生本人补全并签发。"),
                link: "content".into(),
            });
        }
        if items.is_empty() {
            items.push(ReportItem {
                tone: "info".into(),
                text: "今天没有需要特别处理的事项。".into(),
                link: String::new(),
            });
        }
        let week = (0..7)
            .rev()
            .map(|k| {
                let dd = d - Duration::days(k);
                let v = self.day_view(project_id, dd)?;
                Ok(DayArrivals {
                    day: fmt_day(dd),
                    arrived: v.counts.arrived + v.counts.done,
                })
            })
            .collect::<ApiResult<Vec<_>>>()?;
        Ok((stats, items, week))
    }

    pub fn clinic_report(
        &self,
        account: &str,
        project_id: &str,
        day: &str,
    ) -> ApiResult<DailyReport> {
        let role = self.clinic_staff(account, project_id)?;
        let d = parse_day(day)?;
        let can_sign = matches!(role.as_str(), "org_admin" | "project_admin");
        let saved: Option<SavedReport> = self
            .conn
            .query_row(
                "SELECT r.id, r.data, r.status, r.generated_at, a.display_name, r.signed_at
                   FROM clinic_reports r LEFT JOIN accounts a ON a.id = r.signed_by
                  WHERE r.project_id = ?1 AND r.day = ?2",
                params![project_id, fmt_day(d)],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                },
            )
            .optional()?;
        if let Some((id, data, status, generated_at, signer, signed_at)) = saved {
            let v: Value = serde_json::from_str(&data)?;
            return Ok(DailyReport {
                id: Some(id),
                project_id: project_id.into(),
                day: fmt_day(d),
                can_sign: can_sign && status == "draft",
                status,
                generator: v["generator"].as_str().unwrap_or(GENERATOR).into(),
                stats: serde_json::from_value(v["stats"].clone())?,
                items: serde_json::from_value(v["items"].clone())?,
                week: serde_json::from_value(v["week"].clone())?,
                generated_at: Some(generated_at),
                signed_by: signer,
                signed_at,
            });
        }
        let (stats, items, week) = self.report_draft(project_id, d)?;
        Ok(DailyReport {
            id: None,
            project_id: project_id.into(),
            day: fmt_day(d),
            status: "preview".into(),
            generator: GENERATOR.into(),
            stats,
            items,
            week,
            generated_at: None,
            signed_by: None,
            signed_at: None,
            can_sign: false,
        })
    }

    pub fn clinic_report_generate(
        &self,
        account: &str,
        project_id: &str,
        day: &str,
    ) -> ApiResult<DailyReport> {
        self.clinic_staff(account, project_id)?;
        let d = parse_day(day)?;
        let (stats, items, week) = self.report_draft(project_id, d)?;
        let data = json!({ "generator": GENERATOR, "stats": stats, "items": items, "week": week })
            .to_string();
        let status: Option<String> = self
            .conn
            .query_row(
                "SELECT status FROM clinic_reports WHERE project_id = ?1 AND day = ?2",
                params![project_id, fmt_day(d)],
                |r| r.get(0),
            )
            .optional()?;
        let now = self.stamp();
        match status.as_deref() {
            Some("signed") => {
                return Err(ApiError::conflict(
                    "report_signed",
                    "日报已签发，不能重新生成",
                ));
            }
            Some(_) => {
                self.conn.execute(
                    "UPDATE clinic_reports SET data = ?3, generated_at = ?4, generated_by = ?5 WHERE project_id = ?1 AND day = ?2",
                    params![project_id, fmt_day(d), data, now, account],
                )?;
            }
            None => {
                self.conn.execute(
                    "INSERT INTO clinic_reports (id, project_id, day, data, status, generated_at, generated_by) VALUES (?1,?2,?3,?4,'draft',?5,?6)",
                    params![self.new_id("rpt"), project_id, fmt_day(d), data, now, account],
                )?;
            }
        }
        self.audit(
            account,
            "report.generate",
            "project",
            project_id,
            &fmt_day(d),
        )?;
        self.clinic_report(account, project_id, day)
    }

    pub fn clinic_report_sign(
        &self,
        account: &str,
        project_id: &str,
        day: &str,
    ) -> ApiResult<DailyReport> {
        self.clinic_admin(account, project_id)?;
        let d = parse_day(day)?;
        let n = self.conn.execute(
            "UPDATE clinic_reports SET status = 'signed', signed_by = ?3, signed_at = ?4 WHERE project_id = ?1 AND day = ?2 AND status = 'draft'",
            params![project_id, fmt_day(d), account, self.stamp()],
        )?;
        if n == 0 {
            return Err(ApiError::conflict("no_draft", "请先生成日报草稿"));
        }
        self.audit(account, "report.sign", "project", project_id, &fmt_day(d))?;
        self.clinic_report(account, project_id, day)
    }

    // ---- doctor content -------------------------------------------------------

    fn content_view(&self, account: &str, id: &str) -> ApiResult<ContentView> {
        let row = self
            .conn
            .query_row(
                "SELECT c.id, c.practitioner_id, pr.name, c.format, c.topic, c.body, c.generator, c.status, c.channels,
                        c.scheduled_for, c.created_at, c.updated_at, c.signed_at, pr.account_id
                   FROM clinic_content c JOIN practitioners pr ON pr.id = c.practitioner_id WHERE c.id = ?1",
                [id],
                |r| {
                    Ok((
                        (r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?),
                        (r.get::<_, String>(4)?, r.get::<_, String>(5)?, r.get::<_, String>(6)?, r.get::<_, String>(7)?),
                        (r.get::<_, String>(8)?, r.get::<_, String>(9)?, r.get::<_, String>(10)?, r.get::<_, String>(11)?),
                        (r.get::<_, Option<String>>(12)?, r.get::<_, Option<String>>(13)?),
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found("内容"))?;
        let (
            (id, pid, pname, format),
            (topic, body, generator, status),
            (channels, sched, created, updated),
            (signed_at, owner),
        ) = row;
        let checks = compliance(&body);
        let inquiries: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM enrollment_requests r JOIN clinic_invitation_sources s ON s.invitation_id = r.invitation_id WHERE s.content_id = ?1",
            [&id],
            |r| r.get(0),
        )?;
        let can_sign = status == "draft"
            && owner.as_deref() == Some(account)
            && checks.iter().all(|c| c.passed);
        Ok(ContentView {
            id,
            practitioner_id: pid,
            practitioner_name: pname,
            format_label: label_of(FORMATS, &format),
            format,
            topic,
            body,
            generator,
            status,
            checks,
            channels: serde_json::from_str(&channels).unwrap_or_default(),
            scheduled_for: sched,
            created_at: stamp_day(&created),
            updated_at: stamp_day(&updated),
            signed_at: signed_at.map(|s| stamp_day(&s)),
            inquiries,
            can_sign,
        })
    }

    pub fn clinic_content(&self, account: &str, project_id: &str) -> ApiResult<ContentBoard> {
        self.clinic_staff(account, project_id)?;
        let mut st = self
            .conn
            .prepare("SELECT id FROM clinic_content WHERE project_id = ?1 AND status != 'withdrawn' ORDER BY created_at DESC, id DESC")?;
        let ids = st
            .query_map([project_id], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(ContentBoard {
            project_id: project_id.into(),
            practitioners: self.care_team(project_id)?,
            formats: labeled(FORMATS),
            channels: labeled(&CHANNELS[..6]),
            items: ids
                .iter()
                .map(|id| self.content_view(account, id))
                .collect::<ApiResult<Vec<_>>>()?,
        })
    }

    pub fn clinic_content_draft(
        &self,
        account: &str,
        project_id: &str,
        b: &DraftBody,
    ) -> ApiResult<ContentView> {
        self.clinic_staff(account, project_id)?;
        if !FORMATS.iter().any(|(k, _)| *k == b.format) {
            return Err(ApiError::bad("bad_format", "未知的内容形式"));
        }
        let topic = b.topic.trim();
        if topic.is_empty() || topic.chars().count() > 60 {
            return Err(ApiError::bad("bad_topic", "请填写主题（不超过 60 字）"));
        }
        let doc = self
            .care_team(project_id)?
            .into_iter()
            .find(|p| p.id == b.practitioner_id)
            .ok_or_else(|| ApiError::bad("bad_practitioner", "该医生不在本科室服务团队"))?;
        let body = draft_text(&b.format, topic, &doc.name, &doc.title, &doc.specialty);
        let id = self.new_id("cnt");
        let now = self.stamp();
        self.conn.execute(
            "INSERT INTO clinic_content (id, project_id, practitioner_id, format, topic, body, generator, status, created_by, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,'draft',?8,?9,?9)",
            params![id, project_id, doc.id, b.format, topic, body, GENERATOR, account, now],
        )?;
        self.audit(account, "content.draft", "content", &id, &b.format)?;
        self.content_view(account, &id)
    }

    fn content_project(&self, id: &str) -> ApiResult<String> {
        self.conn
            .query_row(
                "SELECT project_id FROM clinic_content WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found("内容"))
    }

    pub fn clinic_content_edit(
        &self,
        account: &str,
        id: &str,
        b: &ContentEdit,
    ) -> ApiResult<ContentView> {
        let project_id = self.content_project(id)?;
        self.clinic_staff(account, &project_id)?;
        let cur = self.content_view(account, id)?;
        if cur.status != "draft" && (b.body.is_some() || b.topic.is_some()) {
            return Err(ApiError::conflict(
                "content_signed",
                "已签发的内容不能修改正文",
            ));
        }
        let topic = b
            .topic
            .as_deref()
            .map(str::trim)
            .unwrap_or(&cur.topic)
            .to_string();
        let body = b.body.clone().unwrap_or(cur.body.clone());
        if topic.is_empty()
            || topic.chars().count() > 60
            || body.trim().is_empty()
            || body.chars().count() > 4000
        {
            return Err(ApiError::bad(
                "bad_content",
                "主题不超过 60 字，正文 1–4000 字",
            ));
        }
        let channels = b.channels.clone().unwrap_or(cur.channels.clone());
        if channels
            .iter()
            .any(|c| !CHANNELS[..6].iter().any(|(k, _)| k == c))
        {
            return Err(ApiError::bad("bad_channel", "未知的发布渠道"));
        }
        let sched = b.scheduled_for.clone().unwrap_or(cur.scheduled_for.clone());
        if !sched.is_empty() {
            parse_day(&sched)?;
        }
        if cur.status == "draft" {
            self.conn.execute(
                "UPDATE clinic_content SET topic = ?2, body = ?3, channels = ?4, scheduled_for = ?5, updated_at = ?6 WHERE id = ?1",
                params![id, topic, body, serde_json::to_string(&channels)?, sched, self.stamp()],
            )?;
        } else {
            self.conn.execute(
                "UPDATE clinic_content SET channels = ?2, scheduled_for = ?3, updated_at = ?4 WHERE id = ?1",
                params![id, serde_json::to_string(&channels)?, sched, self.stamp()],
            )?;
        }
        self.audit(account, "content.edit", "content", id, "")?;
        self.content_view(account, id)
    }

    pub fn clinic_content_sign(&self, account: &str, id: &str) -> ApiResult<ContentView> {
        let project_id = self.content_project(id)?;
        self.clinic_staff(account, &project_id)?;
        let cur = self.content_view(account, id)?;
        if cur.status != "draft" {
            return Err(ApiError::conflict("content_signed", "内容已签发"));
        }
        let owner: Option<String> = self.conn.query_row(
            "SELECT account_id FROM practitioners WHERE id = ?1",
            [&cur.practitioner_id],
            |r| r.get(0),
        )?;
        if owner.as_deref() != Some(account) {
            return Err(ApiError::forbidden("内容只能由署名医生本人签发"));
        }
        if let Some(c) = cur.checks.iter().find(|c| !c.passed) {
            return Err(ApiError::conflict(
                "compliance_failed",
                format!("未通过「{}」：{}", c.label, c.hits.join("、")),
            ));
        }
        self.conn.execute(
            "UPDATE clinic_content SET status = 'signed', signed_by = ?2, signed_at = ?3, updated_at = ?3 WHERE id = ?1",
            params![id, account, self.stamp()],
        )?;
        self.audit(account, "content.sign", "content", id, "")?;
        self.content_view(account, id)
    }

    // ---- growth ---------------------------------------------------------------

    pub fn clinic_growth(
        &self,
        account: &str,
        project_id: &str,
        month: &str,
    ) -> ApiResult<GrowthView> {
        let role = self.clinic_staff(account, project_id)?;
        parse_day(&format!("{month}-01"))
            .map_err(|_| ApiError::bad("bad_month", "月份格式应为 YYYY-MM"))?;
        let records = self.records(project_id, None)?;
        let channel_of: HashMap<String, String> = records
            .iter()
            .map(|r| (r.id.clone(), r.channel.clone()))
            .collect();
        let appts = self.appointments_where("a.project_id = ?1", &[&project_id])?;
        let mut manual: HashMap<String, (i64, i64)> = HashMap::new();
        {
            let mut st = self.conn.prepare(
                "SELECT channel, impressions, inquiries FROM clinic_channel_stats WHERE project_id = ?1 AND month = ?2",
            )?;
            for row in st.query_map(params![project_id, month], |r| {
                Ok((r.get::<_, String>(0)?, r.get(1)?, r.get(2)?))
            })? {
                let (c, i, q) = row?;
                manual.insert(c, (i, q));
            }
        }
        let mut requests: HashMap<String, i64> = HashMap::new();
        {
            let mut st = self.conn.prepare(
                "SELECT COALESCE(s.channel, i.channel), r.created_at FROM enrollment_requests r
                   JOIN invitations i ON i.id = r.invitation_id
                   LEFT JOIN clinic_invitation_sources s ON s.invitation_id = i.id
                  WHERE r.project_id = ?1",
            )?;
            for row in st.query_map([project_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })? {
                let (c, at) = row?;
                if month_of_day(&stamp_day(&at)) == month {
                    *requests.entry(c).or_default() += 1;
                }
            }
        }
        let mut rows: Vec<ChannelRow> = CHANNELS
            .iter()
            .map(|(c, l)| {
                let (impressions, inquiries_manual) = manual.get(*c).copied().unwrap_or((0, 0));
                let counted = !manual.contains_key(*c);
                ChannelRow {
                    channel: (*c).into(),
                    label: (*l).into(),
                    impressions,
                    inquiries: if counted {
                        requests.get(*c).copied().unwrap_or(0)
                    } else {
                        inquiries_manual
                    },
                    inquiries_counted: counted,
                    bookings: 0,
                    arrivals: 0,
                    repeat: 0,
                }
            })
            .collect();
        for a in &appts {
            let Some(ch) = channel_of.get(&a.view.record_id) else {
                continue;
            };
            let Some(row) = rows.iter_mut().find(|r| &r.channel == ch) else {
                continue;
            };
            if a.view.status != "cancelled" && month_of_day(&a.view.starts_at) == month {
                row.bookings += 1;
            }
            if matches!(a.view.status.as_str(), "arrived" | "done")
                && month_of_day(&a.view.starts_at) == month
            {
                row.arrivals += 1;
                let earlier = appts.iter().any(|b| {
                    b.view.record_id == a.view.record_id
                        && b.view.status == "done"
                        && b.view.starts_at < a.view.starts_at
                });
                if earlier {
                    row.repeat += 1;
                }
            }
        }
        let funnel = rows.iter().fold(Funnel::default(), |mut f, r| {
            f.impressions += r.impressions;
            f.inquiries += r.inquiries;
            f.bookings += r.bookings;
            f.arrivals += r.arrivals;
            f.repeat += r.repeat;
            f
        });
        Ok(GrowthView {
            project_id: project_id.into(),
            month: month.into(),
            channels: rows,
            funnel,
            can_edit: matches!(role.as_str(), "org_admin" | "project_admin"),
        })
    }

    pub fn clinic_growth_stats(
        &self,
        account: &str,
        project_id: &str,
        b: &StatsBody,
    ) -> ApiResult<GrowthView> {
        self.clinic_admin(account, project_id)?;
        parse_day(&format!("{}-01", b.month))
            .map_err(|_| ApiError::bad("bad_month", "月份格式应为 YYYY-MM"))?;
        if !CHANNELS.iter().any(|(k, _)| *k == b.channel) {
            return Err(ApiError::bad("bad_channel", "未知的渠道"));
        }
        if b.impressions < 0
            || b.inquiries < 0
            || b.impressions > 100_000_000
            || b.inquiries > b.impressions.max(1_000_000)
        {
            return Err(ApiError::bad("bad_numbers", "曝光与咨询须为合理的非负整数"));
        }
        self.conn.execute(
            "INSERT INTO clinic_channel_stats (project_id, month, channel, impressions, inquiries, updated_by, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7)
             ON CONFLICT(project_id, month, channel) DO UPDATE SET impressions = excluded.impressions, inquiries = excluded.inquiries,
               updated_by = excluded.updated_by, updated_at = excluded.updated_at",
            params![project_id, b.month, b.channel, b.impressions, b.inquiries, account, self.stamp()],
        )?;
        self.audit(
            account,
            "growth.stats",
            "project",
            project_id,
            &format!("{}:{}", b.month, b.channel),
        )?;
        self.clinic_growth(account, project_id, &b.month)
    }

    pub fn clinic_invitation_source(
        &self,
        account: &str,
        invitation_id: &str,
        b: &SourceBody,
    ) -> ApiResult<Value> {
        let project_id: String = self
            .conn
            .query_row(
                "SELECT project_id FROM invitations WHERE id = ?1",
                [invitation_id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found("邀请"))?;
        self.clinic_staff(account, &project_id)?;
        if !CHANNELS.iter().any(|(k, _)| *k == b.channel) {
            return Err(ApiError::bad("bad_channel", "未知的渠道"));
        }
        if let Some(c) = &b.content_id
            && self.content_project(c)? != project_id
        {
            return Err(ApiError::bad("bad_content", "该内容不属于本科室"));
        }
        self.conn.execute(
            "INSERT INTO clinic_invitation_sources (invitation_id, channel, content_id) VALUES (?1,?2,?3)
             ON CONFLICT(invitation_id) DO UPDATE SET channel = excluded.channel, content_id = excluded.content_id",
            params![invitation_id, b.channel, b.content_id],
        )?;
        self.audit(
            account,
            "invitation.source",
            "invitation",
            invitation_id,
            &b.channel,
        )?;
        Ok(json!({ "ok": true }))
    }
}

/// Today's local day for the demo seed (Beijing time).
pub fn local_day(t: OffsetDateTime) -> Date {
    t.to_offset(LOCAL).date()
}

/// A local wall-clock time as the RFC 3339 UTC stamp the database keeps.
pub fn local_to_stamp(t: PrimitiveDateTime) -> String {
    t.assume_offset(LOCAL)
        .to_offset(UtcOffset::UTC)
        .format(&Rfc3339)
        .expect("rfc3339")
}

pub fn local_string(t: PrimitiveDateTime) -> String {
    fmt_local(t)
}
