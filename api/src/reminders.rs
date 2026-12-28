//! Reminders before a visit (就诊前提醒), for every department.
//!
//! Each project sets when to remind: the evening before (default 18:00) and a few hours before
//! (default 2). The planner turns every booked appointment into rows of `remind_queue`, and
//! cancels rows whose appointment is no longer booked. A sender (the server's background task,
//! `http::reminder_tick`) takes due rows and either sends a WeChat subscription message or marks
//! the row skipped with the reason (WeChat not configured, the person did not subscribe, or
//! turned reminders off). Staff see every row and its outcome; nothing is silently dropped.
//!
//! WeChat one-time subscriptions allow one message per tap of 允许, so a subscription is a
//! credit: the mini-program asks right after a booking, and each message sent uses one credit.
//! The openid needed to send is kept only while credits remain.

use crate::clinic::{LOCAL, fmt_local, minutes_of, parse_local};
use crate::core::{Core, sha256};
use crate::error::{ApiError, ApiResult};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use time::{Duration, PrimitiveDateTime, Time};

pub const SCHEMA: &str = r#"
-- When a project reminds patients before a visit. No row = defaults (on, 18:00 the day before, 2 hours before).
CREATE TABLE IF NOT EXISTS remind_settings (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  day_before_at TEXT,                       -- 'HH:MM', NULL = no reminder the day before
  hours_before INTEGER CHECK (hours_before BETWEEN 1 AND 24),  -- NULL = none on the day
  updated_by TEXT REFERENCES accounts(id),
  updated_at TEXT NOT NULL
);
-- WeChat one-time subscription credits per account. The openid is kept only while credits remain.
CREATE TABLE IF NOT EXISTS remind_subscriptions (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id),
  openid TEXT,
  credits INTEGER NOT NULL CHECK (credits BETWEEN 0 AND 20),
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS remind_queue (
  id TEXT PRIMARY KEY,
  appointment_id TEXT NOT NULL REFERENCES clinic_appointments(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  record_id TEXT NOT NULL REFERENCES patient_records(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  kind TEXT NOT NULL CHECK (kind IN ('day_before','hours_before')),
  due_at TEXT NOT NULL,                     -- Beijing wall clock, YYYY-MM-DDTHH:MM
  status TEXT NOT NULL CHECK (status IN ('queued','sent','skipped','cancelled','failed')),
  reason TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (appointment_id, kind)
);
CREATE INDEX IF NOT EXISTS remind_queue_due ON remind_queue(status, due_at);
CREATE INDEX IF NOT EXISTS remind_queue_project ON remind_queue(project_id, due_at);
"#;

/// Version 5 databases only allowed the recall and research consents: rebuild that table once so
/// a person can turn visit reminders off. Rows are copied unchanged.
pub fn migrate(conn: &rusqlite::Connection) -> rusqlite::Result<()> {
    let sql: Option<String> = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'clinic_consents'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    if sql.is_some_and(|s| !s.contains("'reminder'")) {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE clinic_consents_v6 (
               record_id TEXT NOT NULL REFERENCES patient_records(id),
               kind TEXT NOT NULL CHECK (kind IN ('recall','research','reminder')),
               granted INTEGER NOT NULL CHECK (granted IN (0,1)),
               at TEXT NOT NULL,
               by_account TEXT NOT NULL REFERENCES accounts(id),
               PRIMARY KEY (record_id, kind)
             );
             INSERT INTO clinic_consents_v6 SELECT record_id, kind, granted, at, by_account FROM clinic_consents;
             DROP TABLE clinic_consents;
             ALTER TABLE clinic_consents_v6 RENAME TO clinic_consents;
             COMMIT;",
        )?;
    }
    Ok(())
}

const DEFAULT_DAY_BEFORE: &str = "18:00";
const DEFAULT_HOURS_BEFORE: i64 = 2;
const MAX_CREDITS: i64 = 20;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ReminderSettings {
    pub enabled: bool,
    /// 'HH:MM' the day before, or null for none.
    pub day_before_at: Option<String>,
    /// Hours before the visit on the day, 1–24, or null for none.
    pub hours_before: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ReminderRow {
    pub id: String,
    pub appointment_id: String,
    pub record_id: String,
    pub patient_name: String,
    pub starts_at: String,
    pub visit_kind: String,
    pub kind: String,
    pub kind_text: String,
    pub due_at: String,
    pub status: String,
    pub status_text: String,
    pub reason: String,
    pub reason_text: String,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct ReminderCounts {
    pub queued: i64,
    pub sent: i64,
    pub skipped: i64,
    pub failed: i64,
    pub cancelled: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ReminderBoard {
    pub project_id: String,
    pub settings: ReminderSettings,
    pub plan_text: String,
    /// Last 7 days and next 7 days, in due order.
    pub rows: Vec<ReminderRow>,
    pub counts: ReminderCounts,
}

/// What the patient sees about reminders for one record.
#[derive(Debug, Clone, Serialize)]
pub struct PatientReminder {
    pub plan_text: String,
    /// The person's own consent (on unless turned off on 隐私与授权).
    pub consent: bool,
    /// WeChat subscription credits left on this account: messages that can still be sent.
    pub credits: i64,
}

/// A due reminder for the sender, with everything a message needs.
#[derive(Debug, Clone)]
pub struct DueReminder {
    pub id: String,
    pub openid: Option<String>,
    pub credits: i64,
    pub record_id: String,
    pub visit_kind: String,
    pub starts_at: String,
    pub place: String,
    pub tip: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Subscription {
    pub credits: i64,
}

pub fn kind_text(kind: &str) -> &'static str {
    match kind {
        "day_before" => "就诊前一天",
        _ => "就诊当天",
    }
}

pub fn status_text(status: &str) -> &'static str {
    match status {
        "queued" => "待发送",
        "sent" => "已发送",
        "skipped" => "未发送",
        "failed" => "发送失败",
        _ => "已取消",
    }
}

pub fn reason_text(reason: &str) -> String {
    match reason {
        "" => String::new(),
        "wechat_unconfigured" => "微信订阅消息还没配置".into(),
        "not_subscribed" => "患者没有订阅提醒（或次数已用完）".into(),
        "consent_off" => "患者关闭了就诊前提醒".into(),
        "too_late" => "发送时已过就诊时间".into(),
        "appointment_cancelled" => "预约已取消或改期".into(),
        "settings_changed" => "提醒设置已修改".into(),
        r if r.starts_with("wechat:") => format!("微信返回 {}", &r[7..]),
        r => r.into(),
    }
}

pub fn plan_text(s: &ReminderSettings) -> String {
    if !s.enabled || (s.day_before_at.is_none() && s.hours_before.is_none()) {
        return "不发送就诊前提醒".into();
    }
    let mut parts = vec![];
    if let Some(t) = &s.day_before_at {
        parts.push(format!("就诊前一天 {t}"));
    }
    if let Some(h) = s.hours_before {
        parts.push(format!("就诊前 {h} 小时"));
    }
    format!("{}提醒", parts.join("、"))
}

fn check_settings(s: &ReminderSettings) -> ApiResult<ReminderSettings> {
    let day_before_at = match s.day_before_at.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(t) => {
            let ok = t.len() == 5
                && t.as_bytes()[2] == b':'
                && t[..2].parse::<u8>().is_ok_and(|h| h < 24)
                && t[3..].parse::<u8>().is_ok_and(|m| m < 60);
            if !ok {
                return Err(ApiError::bad("bad_time", "提醒时间应为 HH:MM，如 18:00"));
            }
            Some(t.to_string())
        }
    };
    if let Some(h) = s.hours_before
        && !(1..=24).contains(&h)
    {
        return Err(ApiError::bad(
            "bad_hours",
            "当天提醒应在就诊前 1 到 24 小时",
        ));
    }
    Ok(ReminderSettings {
        enabled: s.enabled,
        day_before_at,
        hours_before: s.hours_before,
    })
}

impl Core {
    fn now_local_min(&self) -> PrimitiveDateTime {
        let n = self.now().to_offset(LOCAL);
        PrimitiveDateTime::new(
            n.date(),
            Time::from_hms(n.hour(), n.minute(), 0).expect("time"),
        )
    }

    pub(crate) fn reminder_settings(&self, project_id: &str) -> ApiResult<ReminderSettings> {
        Ok(self
            .conn
            .query_row(
                "SELECT enabled, day_before_at, hours_before FROM remind_settings WHERE project_id = ?1",
                [project_id],
                |r| {
                    Ok(ReminderSettings {
                        enabled: r.get::<_, i64>(0)? == 1,
                        day_before_at: r.get(1)?,
                        hours_before: r.get(2)?,
                    })
                },
            )
            .optional()?
            .unwrap_or(ReminderSettings {
                enabled: true,
                day_before_at: Some(DEFAULT_DAY_BEFORE.into()),
                hours_before: Some(DEFAULT_HOURS_BEFORE),
            }))
    }

    /// Turn booked appointments into queue rows, and cancel rows whose visit is no longer booked.
    /// Idempotent; runs before every read and every send.
    pub fn plan_reminders(&self) -> ApiResult<()> {
        let now = self.now_local_min();
        let stamp = self.stamp();
        self.conn.execute(
            "UPDATE remind_queue SET status = 'cancelled', reason = 'appointment_cancelled', updated_at = ?1
             WHERE status = 'queued' AND appointment_id IN (SELECT id FROM clinic_appointments WHERE status != 'booked')",
            [&stamp],
        )?;
        let mut stmt = self.conn.prepare(
            "SELECT a.id, a.project_id, a.record_id, a.starts_at, p.account_id
             FROM clinic_appointments a
             JOIN patient_records r ON r.id = a.record_id
             JOIN persons p ON p.id = r.person_id
             WHERE a.status = 'booked' AND a.starts_at > ?1",
        )?;
        let rows = stmt
            .query_map([fmt_local(now)], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut settings: std::collections::HashMap<String, ReminderSettings> = Default::default();
        for (appt, project, record, starts, owner) in rows {
            if !settings.contains_key(&project) {
                settings.insert(project.clone(), self.reminder_settings(&project)?);
            }
            let s = &settings[&project];
            if !s.enabled {
                continue;
            }
            let Ok(start) = parse_local(&starts) else {
                continue;
            };
            let mut plan = vec![];
            if let Some(t) = &s.day_before_at {
                let m = minutes_of(t);
                let at = PrimitiveDateTime::new(
                    start.date() - Duration::days(1),
                    Time::from_hms((m / 60) as u8, (m % 60) as u8, 0).expect("time"),
                );
                plan.push(("day_before", at));
            }
            if let Some(h) = s.hours_before {
                plan.push(("hours_before", start - Duration::hours(h)));
            }
            for (kind, due) in plan {
                // A reminder whose moment has passed by the time the visit is known is not made:
                // someone booking tonight for tomorrow morning does not need "明天就诊" right away.
                if due <= now {
                    continue;
                }
                self.conn.execute(
                    "INSERT OR IGNORE INTO remind_queue (id, appointment_id, project_id, record_id, account_id, kind, due_at, status, created_at, updated_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,'queued',?8,?8)",
                    params![self.new_id("rem"), appt, project, record, owner, kind, fmt_local(due), stamp],
                )?;
            }
        }
        Ok(())
    }

    pub fn reminder_board(&self, account: &str, project_id: &str) -> ApiResult<ReminderBoard> {
        self.clinic_staff(account, project_id)?;
        self.plan_reminders()?;
        let now = self.now_local_min();
        let from = fmt_local(now - Duration::days(7));
        let to = fmt_local(now + Duration::days(7));
        let mut stmt = self.conn.prepare(
            "SELECT q.id, q.appointment_id, q.record_id, pe.name, a.starts_at, a.kind, q.kind, q.due_at, q.status, q.reason
             FROM remind_queue q
             JOIN clinic_appointments a ON a.id = q.appointment_id
             JOIN patient_records r ON r.id = q.record_id
             JOIN persons pe ON pe.id = r.person_id
             WHERE q.project_id = ?1 AND q.due_at BETWEEN ?2 AND ?3
             ORDER BY q.due_at, a.starts_at, q.id",
        )?;
        let rows = stmt
            .query_map(params![project_id, from, to], |r| {
                let kind: String = r.get(6)?;
                let status: String = r.get(8)?;
                let reason: String = r.get(9)?;
                Ok(ReminderRow {
                    id: r.get(0)?,
                    appointment_id: r.get(1)?,
                    record_id: r.get(2)?,
                    patient_name: r.get(3)?,
                    starts_at: r.get(4)?,
                    visit_kind: r.get(5)?,
                    kind_text: kind_text(&kind).into(),
                    kind,
                    due_at: r.get(7)?,
                    status_text: status_text(&status).into(),
                    status,
                    reason_text: reason_text(&reason),
                    reason,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut counts = ReminderCounts::default();
        for r in &rows {
            match r.status.as_str() {
                "queued" => counts.queued += 1,
                "sent" => counts.sent += 1,
                "skipped" => counts.skipped += 1,
                "failed" => counts.failed += 1,
                _ => counts.cancelled += 1,
            }
        }
        let settings = self.reminder_settings(project_id)?;
        Ok(ReminderBoard {
            project_id: project_id.into(),
            plan_text: plan_text(&settings),
            settings,
            rows,
            counts,
        })
    }

    pub fn reminder_set_settings(
        &self,
        account: &str,
        project_id: &str,
        b: &ReminderSettings,
    ) -> ApiResult<ReminderBoard> {
        self.clinic_admin(account, project_id)?;
        let s = check_settings(b)?;
        let stamp = self.stamp();
        let tx = self.conn.unchecked_transaction()?;
        self.conn.execute(
            "INSERT INTO remind_settings (project_id, enabled, day_before_at, hours_before, updated_by, updated_at) VALUES (?1,?2,?3,?4,?5,?6)
             ON CONFLICT(project_id) DO UPDATE SET enabled = excluded.enabled, day_before_at = excluded.day_before_at,
               hours_before = excluded.hours_before, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
            params![project_id, s.enabled as i64, s.day_before_at, s.hours_before, account, stamp],
        )?;
        // Pending rows follow the new settings: drop them and plan again.
        self.conn.execute(
            "UPDATE remind_queue SET status = 'cancelled', reason = 'settings_changed', updated_at = ?2
             WHERE project_id = ?1 AND status = 'queued'",
            params![project_id, stamp],
        )?;
        self.conn.execute(
            "DELETE FROM remind_queue WHERE project_id = ?1 AND status = 'cancelled' AND reason = 'settings_changed'",
            [project_id],
        )?;
        self.audit(
            account,
            "reminders.settings",
            "project",
            project_id,
            &plan_text(&s),
        )?;
        tx.commit()?;
        self.reminder_board(account, project_id)
    }

    fn reminder_consent(&self, record_id: &str) -> ApiResult<bool> {
        // On unless the person turned it off: they booked the visit and expect to be reminded.
        Ok(self
            .conn
            .query_row(
                "SELECT granted FROM clinic_consents WHERE record_id = ?1 AND kind = 'reminder'",
                [record_id],
                |r| r.get::<_, i64>(0),
            )
            .optional()?
            .map(|g| g == 1)
            .unwrap_or(true))
    }

    fn credits(&self, account: &str) -> ApiResult<(i64, Option<String>)> {
        Ok(self
            .conn
            .query_row(
                "SELECT credits, openid FROM remind_subscriptions WHERE account_id = ?1",
                [account],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .unwrap_or((0, None)))
    }

    pub(crate) fn patient_reminder(
        &self,
        account: &str,
        project_id: &str,
        record_id: &str,
    ) -> ApiResult<PatientReminder> {
        let settings = self.reminder_settings(project_id)?;
        Ok(PatientReminder {
            plan_text: plan_text(&settings),
            consent: self.reminder_consent(record_id)?,
            credits: self.credits(account)?.0,
        })
    }

    /// One more WeChat subscription credit for the signed-in account. With WeChat configured the
    /// caller passes the openid it got from a fresh wx.login code; it must belong to this account.
    pub fn reminder_subscribe(
        &self,
        account: &str,
        openid: Option<(&str, &str)>,
    ) -> ApiResult<Subscription> {
        if let Some((app_id, openid)) = openid {
            let key: String = self.conn.query_row(
                "SELECT login_key FROM accounts WHERE id = ?1",
                [account],
                |r| r.get(0),
            )?;
            if key != sha256(&format!("wechat:{app_id}:{openid}")) {
                return Err(ApiError::forbidden("请用登录这个账号的微信订阅"));
            }
        }
        let (credits, old) = self.credits(account)?;
        let credits = (credits + 1).min(MAX_CREDITS);
        let openid = openid.map(|o| o.1.to_string()).or(old);
        self.conn.execute(
            "INSERT INTO remind_subscriptions (account_id, openid, credits, updated_at) VALUES (?1,?2,?3,?4)
             ON CONFLICT(account_id) DO UPDATE SET openid = excluded.openid, credits = excluded.credits, updated_at = excluded.updated_at",
            params![account, openid, credits, self.stamp()],
        )?;
        self.audit(
            account,
            "reminders.subscribe",
            "account",
            account,
            &credits.to_string(),
        )?;
        Ok(Subscription { credits })
    }

    /// Due reminders, after planning. Rows that can no longer be useful are closed here
    /// (visit already started, reminders turned off) so the sender only gets real work.
    pub fn reminders_due(&self, limit: i64) -> ApiResult<Vec<DueReminder>> {
        self.plan_reminders()?;
        let now = self.now_local_min();
        let mut stmt = self.conn.prepare(
            "SELECT q.id, q.account_id, q.record_id, q.project_id, a.starts_at, a.kind, q.kind
             FROM remind_queue q JOIN clinic_appointments a ON a.id = q.appointment_id
             WHERE q.status = 'queued' AND q.due_at <= ?1 ORDER BY q.due_at, q.id LIMIT ?2",
        )?;
        let rows = stmt
            .query_map(params![fmt_local(now), limit], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut out = vec![];
        for (id, account, record, project, starts, visit_kind, kind) in rows {
            if parse_local(&starts).map(|s| s <= now).unwrap_or(true) {
                self.reminder_result(&id, "skipped", "", "too_late")?;
                continue;
            }
            if !self.reminder_consent(&record)? {
                self.reminder_result(&id, "skipped", "", "consent_off")?;
                continue;
            }
            let p = self.project_view(&project)?;
            let place = match &p.department {
                Some(d) => format!("{} · {}", p.org.name, d.name),
                None => p.org.name.clone(),
            };
            let (credits, openid) = self.credits(&account)?;
            out.push(DueReminder {
                id,
                openid,
                credits,
                record_id: record,
                visit_kind,
                starts_at: starts,
                place,
                tip: if kind == "day_before" {
                    "明天就诊，请按时到达；不能来请提前取消".into()
                } else {
                    "就诊快到了，请带好证件和既往资料".into()
                },
            });
        }
        Ok(out)
    }

    /// Record what happened to one reminder. A sent WeChat message uses one credit; the openid
    /// is forgotten when the last credit is used.
    pub fn reminder_result(
        &self,
        id: &str,
        status: &str,
        channel: &str,
        reason: &str,
    ) -> ApiResult<()> {
        let account: String = self.conn.query_row(
            "SELECT account_id FROM remind_queue WHERE id = ?1",
            [id],
            |r| r.get(0),
        )?;
        self.conn.execute(
            "UPDATE remind_queue SET status = ?2, channel = ?3, reason = ?4, updated_at = ?5 WHERE id = ?1 AND status = 'queued'",
            params![id, status, channel, reason, self.stamp()],
        )?;
        if status == "sent" && channel == "wechat" {
            self.conn.execute(
                "UPDATE remind_subscriptions SET credits = MAX(credits - 1, 0),
                   openid = CASE WHEN credits <= 1 THEN NULL ELSE openid END, updated_at = ?2
                 WHERE account_id = ?1",
                params![account, self.stamp()],
            )?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_5_consents_are_rebuilt_with_rows_kept() {
        let c = rusqlite::Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE accounts (id TEXT PRIMARY KEY);
             CREATE TABLE patient_records (id TEXT PRIMARY KEY);
             INSERT INTO accounts VALUES ('acc_1'); INSERT INTO patient_records VALUES ('rec_1');
             CREATE TABLE clinic_consents (
               record_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('recall','research')),
               granted INTEGER NOT NULL CHECK (granted IN (0,1)), at TEXT NOT NULL, by_account TEXT NOT NULL,
               PRIMARY KEY (record_id, kind));
             INSERT INTO clinic_consents VALUES ('rec_1','recall',1,'2026-01-01T00:00:00Z','acc_1');",
        )
        .unwrap();
        migrate(&c).unwrap();
        migrate(&c).unwrap();
        c.execute(
            "INSERT INTO clinic_consents VALUES ('rec_1','reminder',0,'2026-01-02T00:00:00Z','acc_1')",
            [],
        )
        .unwrap();
        let n: i64 = c
            .query_row("SELECT COUNT(*) FROM clinic_consents", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 2);
    }

    #[test]
    fn plan_text_and_settings_checks() {
        let on = ReminderSettings {
            enabled: true,
            day_before_at: Some("18:00".into()),
            hours_before: Some(2),
        };
        assert_eq!(plan_text(&on), "就诊前一天 18:00、就诊前 2 小时提醒");
        assert_eq!(
            plan_text(&ReminderSettings {
                day_before_at: None,
                ..on.clone()
            }),
            "就诊前 2 小时提醒"
        );
        assert_eq!(
            plan_text(&ReminderSettings {
                enabled: false,
                ..on.clone()
            }),
            "不发送就诊前提醒"
        );
        assert!(
            check_settings(&ReminderSettings {
                day_before_at: Some("8:00".into()),
                ..on.clone()
            })
            .is_err()
        );
        assert!(
            check_settings(&ReminderSettings {
                hours_before: Some(0),
                ..on.clone()
            })
            .is_err()
        );
        assert_eq!(
            check_settings(&ReminderSettings {
                day_before_at: Some(" ".into()),
                ..on
            })
            .unwrap()
            .day_before_at,
            None
        );
        assert_eq!(reason_text("wechat:43101"), "微信返回 43101");
    }
}
