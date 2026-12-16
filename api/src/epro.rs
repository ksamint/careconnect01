//! Oncology ePRO: symptom self-report at T0/T1/T2 of each chemotherapy cycle
//! (study C-194). Rust port of the JavaScript study server (`server/study.mjs`
//! and `h5/src/study/logic.ts` on branch `admin-hide-patients`).
//!
//! One participant per patient record of an `oncology_epro` project, created
//! when an admin approves the enrolment request (建档). The patient fills the
//! 19-item questionnaire in the mini-program; staff enter paper or phone
//! answers, revise with a reason and signature PIN (the original stays),
//! verify by double entry, log contacts, mark visits missed and record what
//! they did about alerts. Hidden participants drop out of every list.

use crate::core::Core;
use crate::error::{ApiError, ApiResult};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::Sha256;
use std::collections::BTreeMap;
use std::sync::OnceLock;
use time::format_description::well_known::Rfc3339;
use time::{Date, Duration, OffsetDateTime, UtcOffset};

pub const TEMPLATE: &str = "oncology_epro";
const INSTRUMENT_JSON: &str = include_str!("../../ontology/instruments/mdasi_c.json");

// ---- instrument (shared with the mini-program through the API) ------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Item {
    pub id: String,
    pub order: u32,
    pub domain: String,
    pub label: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VisitDef {
    pub label: String,
    pub target_day: i64,
    pub window_from: i64,
    pub window_to: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlertRule {
    pub version: String,
    pub high: i64,
    pub medium: i64,
    pub domain: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Crf {
    pub demographics: Vec<String>,
    pub clinical: Vec<String>,
    pub outcome: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Scale {
    pub min: i64,
    pub max: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Instrument {
    pub id: String,
    pub version: String,
    pub note: String,
    pub timezone_offset_hours: i8,
    pub scale: Scale,
    pub items: Vec<Item>,
    pub prompts: BTreeMap<String, BTreeMap<String, String>>,
    pub anchors: BTreeMap<String, BTreeMap<String, Vec<String>>>,
    pub visits: Vec<VisitDef>,
    pub alert_rule: AlertRule,
    pub max_contacts_before_missing: i64,
    pub checklist: Vec<String>,
    pub crf: Crf,
}

pub fn instrument() -> &'static Instrument {
    static I: OnceLock<Instrument> = OnceLock::new();
    I.get_or_init(|| {
        serde_json::from_str(INSTRUMENT_JSON).expect("ontology/instruments/mdasi_c.json")
    })
}

fn visit_def(label: &str) -> Option<&'static VisitDef> {
    instrument().visits.iter().find(|v| v.label == label)
}

pub const MODES: [&str; 3] = ["electronic", "paper", "phone"];
pub const FILLERS: [&str; 2] = ["self", "proxy"];
pub const CONTACT_CHANNELS: [&str; 3] = ["push_am", "push_pm", "phone"];
pub const ACTION_TYPES: [&str; 4] = [
    "teleConsult",
    "pathwayUpdate",
    "medicationAdjust",
    "adviceOnly",
];

const PIN_ITERATIONS: u32 = 60_000;
const PIN_MAX_FAILURES: i64 = 5;
const PIN_LOCK_MINUTES: i64 = 15;
const DRAFT_KEY_MAX: usize = 80;
const DRAFT_DATA_MAX: usize = 20_000;

pub const SAFETY_HIGH: &str = "您有症状达到 7 分或以上。本问卷不能代替看病：如果症状严重或持续加重，请立即联系责任医生，或直接去急诊。研究团队会在工作时间查看并联系您。";
pub const SAFETY_ALWAYS: &str = "本记录用于研究随访，不作诊断。身体不适请及时联系医生。";

// ---- scoring (alert rule v1) --------------------------------------------

/// Item id -> 0..=10, or None when the item was skipped. 0 is an answer; None is not.
pub type Responses = BTreeMap<String, Option<i64>>;

pub fn parse_responses(v: &Value) -> ApiResult<Responses> {
    let invalid = || ApiError::bad("invalid_responses", "答案格式不正确");
    let obj = v.as_object().ok_or_else(invalid)?;
    let ins = instrument();
    for k in obj.keys() {
        if !ins.items.iter().any(|i| &i.id == k) {
            return Err(invalid());
        }
    }
    let mut out = Responses::new();
    for item in &ins.items {
        let val = match obj.get(&item.id) {
            None | Some(Value::Null) => None,
            Some(Value::Number(n)) => match n.as_i64() {
                Some(x) if (ins.scale.min..=ins.scale.max).contains(&x) && n.is_i64() => Some(x),
                _ => return Err(invalid()),
            },
            _ => return Err(invalid()),
        };
        out.insert(item.id.clone(), val);
    }
    Ok(out)
}

fn domain_values(r: &Responses, domain: &str) -> Vec<Option<i64>> {
    instrument()
        .items
        .iter()
        .filter(|i| i.domain == domain)
        .map(|i| r.get(&i.id).copied().flatten())
        .collect()
}

fn round_to(x: f64, places: i32) -> f64 {
    let f = 10f64.powi(places);
    (x * f).round() / f
}

fn mean(vals: &[i64]) -> f64 {
    round_to(vals.iter().sum::<i64>() as f64 / vals.len() as f64, 2)
}

/// Domain mean only when every item in the domain is answered; no imputation.
pub fn domain_mean(r: &Responses, domain: &str) -> Option<f64> {
    let vals = domain_values(r, domain);
    if vals.iter().all(Option::is_some) && !vals.is_empty() {
        Some(mean(&vals.into_iter().flatten().collect::<Vec<_>>()))
    } else {
        None
    }
}

/// Mean of the answered symptom items, for display only (never exported as a score).
pub fn display_mean(r: &Responses) -> Option<f64> {
    let vals: Vec<i64> = domain_values(r, "symptom").into_iter().flatten().collect();
    if vals.is_empty() {
        None
    } else {
        Some(round_to(mean(&vals), 1))
    }
}

/// Any symptom item >= 7 is high, any >= 4 medium; interference items never alert.
pub fn alert_level(r: &Responses) -> &'static str {
    let rule = &instrument().alert_rule;
    let vals: Vec<i64> = domain_values(r, &rule.domain)
        .into_iter()
        .flatten()
        .collect();
    if vals.iter().any(|v| *v >= rule.high) {
        "high"
    } else if vals.iter().any(|v| *v >= rule.medium) {
        "medium"
    } else {
        "none"
    }
}

pub fn answered(r: &Responses) -> usize {
    r.values().filter(|v| v.is_some()).count()
}

fn responses_json(r: &Responses) -> Value {
    Value::Object(r.iter().map(|(k, v)| (k.clone(), json!(v))).collect())
}

// ---- configuration --------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChecklistTick {
    pub by: String,
    pub at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct EproConfig {
    pub study_code: String,
    pub instrument_version: String,
    pub instrument_language: String,
    pub instrument_licensed: bool,
    pub alert_rule_version: String,
    pub consent_version: String,
    pub ethics_approval_no: String,
    pub ethics_approval_date: String,
    pub checklist: BTreeMap<String, ChecklistTick>,
    pub real_enrollment_enabled: bool,
    pub real_enrollment_changed_by: String,
    pub real_enrollment_changed_at: String,
}

impl Default for EproConfig {
    fn default() -> Self {
        let ins = instrument();
        Self {
            study_code: "C-194".into(),
            instrument_version: ins.version.clone(),
            instrument_language: "zh-CN".into(),
            instrument_licensed: false,
            alert_rule_version: ins.alert_rule.version.clone(),
            consent_version: String::new(),
            ethics_approval_no: String::new(),
            ethics_approval_date: String::new(),
            checklist: BTreeMap::new(),
            real_enrollment_enabled: false,
            real_enrollment_changed_by: String::new(),
            real_enrollment_changed_at: String::new(),
        }
    }
}

impl EproConfig {
    /// What still blocks real (non-demo) enrolment.
    pub fn missing_preconditions(&self) -> Vec<String> {
        let mut m = Vec::new();
        if !self.instrument_licensed {
            m.push("instrument_licensed".to_string());
        }
        if self.instrument_version.is_empty() || self.instrument_version.contains("placeholder") {
            m.push("instrument_version".into());
        }
        if self.consent_version.is_empty() {
            m.push("consent_version".into());
        }
        if self.ethics_approval_no.is_empty() {
            m.push("ethics_approval_no".into());
        }
        for k in &instrument().checklist {
            if !self.checklist.contains_key(k) {
                m.push(format!("checklist.{k}"));
            }
        }
        m
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ConfigView {
    pub project_id: String,
    pub config: EproConfig,
    pub checklist_keys: Vec<String>,
    pub missing_preconditions: Vec<String>,
    pub can_edit: bool,
}

// ---- request bodies -------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
pub struct SubmitBody {
    pub cycle_no: i64,
    pub visit_label: String,
    pub responses: Value,
    pub completed_at: String,
    pub client_id: Option<String>,
    pub mode: Option<String>,
    pub filler: Option<String>,
    pub duration_sec: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CycleBody {
    pub cycle_no: i64,
    pub infusion_date: String,
    #[serde(default)]
    pub outcome: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct CrfBody {
    pub alias: Option<String>,
    pub demographics: Option<Map<String, Value>>,
    pub clinical: Option<Map<String, Value>>,
    pub sus_score: Option<String>,
    pub cycles: Option<Vec<CycleBody>>,
    #[serde(default)]
    pub withdraw: bool,
    #[serde(default)]
    pub withdraw_reason: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ReviseBody {
    pub responses: Value,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub signature_pin: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct VerifyBody {
    pub responses: Value,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ContactBody {
    pub cycle_no: i64,
    pub visit_label: String,
    pub channel: String,
    #[serde(default)]
    pub reached: bool,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct MissedBody {
    pub cycle_no: i64,
    pub visit_label: String,
    #[serde(default)]
    pub reason: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ActionBody {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub follow_up: bool,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct HideBody {
    #[serde(default)]
    pub reason: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct ConfigBody {
    pub ethics_approval_no: Option<String>,
    pub ethics_approval_date: Option<String>,
    pub consent_version: Option<String>,
    pub instrument_version: Option<String>,
    pub instrument_licensed: Option<bool>,
    pub instrument_language: Option<String>,
    pub alert_rule_version: Option<String>,
    #[serde(default)]
    pub signature_pin: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ChecklistBody {
    pub key: String,
    pub done: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RealEnrollmentBody {
    pub enabled: bool,
    #[serde(default)]
    pub signature_pin: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PinBody {
    #[serde(default)]
    pub current_pin: String,
    pub new_pin: String,
}

// ---- views ----------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct SubmissionBrief {
    pub id: String,
    pub cycle_no: i64,
    pub visit_label: String,
    pub completed_at: String,
    pub mode: String,
    pub filler: String,
    pub alert: String,
    pub symptom_mean: Option<f64>,
    pub interference_mean: Option<f64>,
    pub display_mean: Option<f64>,
    pub answered: usize,
    pub day_offset: i64,
    pub in_window: bool,
    pub revised: bool,
    pub verified: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct VisitView {
    pub label: String,
    pub scheduled: String,
    pub window_from: String,
    pub window_to: String,
    pub status: String,
    pub contacts: i64,
    pub submission: Option<SubmissionBrief>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CycleView {
    pub cycle_no: i64,
    pub infusion_date: String,
    pub visits: Vec<VisitView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DueVisit {
    pub cycle_no: i64,
    pub visit_label: String,
    pub status: String,
    pub scheduled: String,
    pub window_to: String,
    pub draft_key: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Diary {
    pub record_id: String,
    pub record_no: String,
    pub project_id: String,
    pub project_name: String,
    pub person_name: String,
    pub code: String,
    pub synthetic: bool,
    pub status: String,
    pub today: String,
    pub instrument_version: String,
    pub pending: Option<DueVisit>,
    pub next: Option<DueVisit>,
    pub cycles: Vec<CycleView>,
    pub notice: String,
    pub can_submit: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SubmitResult {
    pub submission: SubmissionBrief,
    pub duplicate: bool,
    pub safety: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Draft {
    pub key: String,
    pub data: Value,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CohortRow {
    pub record_id: String,
    pub code: String,
    pub synthetic: bool,
    pub status: String,
    /// Staff only; None for researchers.
    pub name: Option<String>,
    pub alias: Option<String>,
    pub record_no: Option<String>,
    pub cycles: i64,
    pub submissions: i64,
    pub latest_alert: Option<String>,
    pub latest_completed_at: Option<String>,
    pub open_alerts: i64,
    pub pending: Option<DueVisit>,
    pub overdue: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct HiddenRow {
    pub record_id: String,
    pub code: String,
    pub hidden_at: String,
    pub hidden_reason: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Cohort {
    pub project_id: String,
    pub project_name: String,
    pub my_role: String,
    pub deidentified: bool,
    pub today: String,
    pub real_enrollment_enabled: bool,
    pub rows: Vec<CohortRow>,
    pub hidden: Vec<HiddenRow>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RevisionView {
    pub id: String,
    pub responses: Value,
    pub reason: String,
    pub edited_by: String,
    pub edited_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Verification {
    pub by: String,
    pub at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActionView {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub notes: String,
    pub follow_up: bool,
    pub at: String,
    pub by: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SubmissionFull {
    #[serde(flatten)]
    pub brief: SubmissionBrief,
    pub responses: Value,
    pub original: Value,
    pub entered_by: String,
    pub entered_at: String,
    pub duration_sec: Option<i64>,
    pub instrument_version: String,
    pub instrument_language: String,
    pub alert_rule_version: String,
    pub revisions: Vec<RevisionView>,
    pub verification: Option<Verification>,
    pub actions: Vec<ActionView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ContactView {
    pub id: String,
    pub cycle_no: i64,
    pub visit_label: String,
    pub channel: String,
    pub reached: bool,
    pub note: String,
    pub at: String,
    pub by: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MissedView {
    pub id: String,
    pub cycle_no: i64,
    pub visit_label: String,
    pub reason: String,
    pub at: String,
    pub by: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CycleCrf {
    pub cycle_no: i64,
    pub infusion_date: String,
    pub outcome: Value,
    pub rdi: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Completeness {
    pub demographics: i64,
    pub clinical: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ParticipantDetail {
    pub diary: Diary,
    pub my_role: String,
    pub alias: String,
    pub consent_version: String,
    pub consent_at: String,
    pub withdrawn_at: Option<String>,
    pub withdraw_reason: String,
    pub demographics: Value,
    pub clinical: Value,
    pub sus_score: String,
    pub completeness: Completeness,
    pub cycles: Vec<CycleCrf>,
    pub submissions: Vec<SubmissionFull>,
    pub contacts: Vec<ContactView>,
    pub missed: Vec<MissedView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct VerifyResult {
    pub verified: bool,
    pub mismatches: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ReviseResult {
    pub revision_id: String,
    pub changes: Vec<Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Export {
    pub project_id: String,
    pub study_code: String,
    pub generated_at: String,
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CareAction {
    pub kind: String,
    pub label: String,
    pub status: String,
    pub path: String,
}

// ---- internal rows ---------------------------------------------------------

struct Participant {
    record_id: String,
    project_id: String,
    owner: String,
    person_relation: String,
    person_name: String,
    record_no: String,
    code: String,
    synthetic: bool,
    status: String,
    hidden: bool,
}

struct SubRow {
    id: String,
    cycle_no: i64,
    visit_label: String,
    completed_at: String,
    mode: String,
    filler: String,
    responses: Responses,
    original: Responses,
    revised: bool,
    verified: bool,
}

#[derive(PartialEq, Eq, Clone, Copy)]
enum Access {
    Owner,
    Admin,
    Staff,
    Researcher,
}

fn parse_day(s: &str) -> Option<Date> {
    let fmt = time::macros::format_description!("[year]-[month]-[day]");
    Date::parse(s, &fmt).ok()
}

fn fmt_date(d: Date) -> String {
    let fmt = time::macros::format_description!("[year]-[month]-[day]");
    d.format(&fmt).expect("date")
}

fn study_offset() -> UtcOffset {
    UtcOffset::from_hms(instrument().timezone_offset_hours, 0, 0).expect("offset")
}

/// Calendar date of an instant in the study time zone (Asia/Shanghai, no DST).
fn study_date(at: OffsetDateTime) -> Date {
    at.to_offset(study_offset()).date()
}

fn clip(s: &str, max: usize) -> String {
    s.trim().chars().take(max).collect()
}

fn clean_object(src: &Map<String, Value>, keys: &[String], what: &'static str) -> ApiResult<Value> {
    for k in src.keys() {
        if !keys.contains(k) {
            return Err(ApiError::bad(what, format!("未知字段：{k}")));
        }
    }
    let mut out = Map::new();
    for k in keys {
        let v = match src.get(k) {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(s)) => clip(s, 500),
            Some(Value::Number(n)) => n.to_string(),
            Some(Value::Bool(b)) => b.to_string(),
            _ => return Err(ApiError::bad(what, format!("{k} 格式不正确"))),
        };
        out.insert(k.clone(), Value::String(v));
    }
    Ok(Value::Object(out))
}

fn hash_pin(salt: &str, pin: &str) -> String {
    let mut out = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<Sha256>(pin.as_bytes(), salt.as_bytes(), PIN_ITERATIONS, &mut out);
    hex::encode(out)
}

fn parse_json(s: &str) -> Value {
    serde_json::from_str(s).unwrap_or(Value::Null)
}

impl Core {
    fn stamp_of(t: OffsetDateTime) -> String {
        t.format(&Rfc3339).expect("rfc3339")
    }

    // ---- configuration ----------------------------------------------------

    pub fn epro_config(&self, project_id: &str) -> ApiResult<EproConfig> {
        let row: Option<String> = self
            .conn
            .query_row(
                "SELECT data FROM epro_config WHERE project_id = ?1",
                [project_id],
                |r| r.get(0),
            )
            .optional()?;
        Ok(match row {
            Some(s) => serde_json::from_str(&s)?,
            None => EproConfig::default(),
        })
    }

    fn save_epro_config(&self, project_id: &str, cfg: &EproConfig) -> ApiResult<()> {
        self.conn.execute(
            "INSERT INTO epro_config (project_id, data, updated_at) VALUES (?1,?2,?3)
             ON CONFLICT(project_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
            params![project_id, serde_json::to_string(cfg)?, self.stamp()],
        )?;
        Ok(())
    }

    fn epro_project(&self, project_id: &str) -> ApiResult<String> {
        let row: Option<(String, String)> = self
            .conn
            .query_row(
                "SELECT template_code, name FROM projects WHERE id = ?1",
                [project_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        match row {
            Some((t, name)) if t == TEMPLATE => Ok(name),
            Some(_) => Err(ApiError::bad("not_epro", "该项目不是肿瘤随访项目")),
            None => Err(ApiError::not_found("项目")),
        }
    }

    fn require_role(&self, account: &str, project_id: &str) -> ApiResult<String> {
        self.project_role(account, project_id)?
            .ok_or_else(|| ApiError::forbidden("只有本项目的医护、管理员或研究人员可以查看"))
    }

    fn require_admin(&self, account: &str, project_id: &str) -> ApiResult<()> {
        match self.project_role(account, project_id)?.as_deref() {
            Some("org_admin" | "project_admin") => Ok(()),
            _ => Err(ApiError::forbidden("只有机构或项目管理员可以操作")),
        }
    }

    // ---- signature PIN ------------------------------------------------------

    /// Set or change the six-digit signature PIN that signs revisions and study changes.
    pub fn set_pin(&self, account: &str, b: &PinBody) -> ApiResult<Value> {
        if b.new_pin.len() != 6 || !b.new_pin.bytes().all(|c| c.is_ascii_digit()) {
            return Err(ApiError::bad("bad_pin", "签名密码须为 6 位数字"));
        }
        let has: bool = self
            .conn
            .query_row(
                "SELECT 1 FROM staff_pins WHERE account_id = ?1",
                [account],
                |_| Ok(true),
            )
            .optional()?
            .unwrap_or(false);
        if has {
            self.check_pin(account, &b.current_pin)?;
        } else {
            let staff: i64 = self.conn.query_row(
                "SELECT COUNT(*) FROM memberships WHERE account_id = ?1 AND role <> 'researcher'",
                [account],
                |r| r.get(0),
            )?;
            if staff == 0 {
                return Err(ApiError::forbidden("只有医护和管理员需要签名密码"));
            }
        }
        let salt = self.new_secret();
        let tx = self.conn.unchecked_transaction()?;
        self.conn.execute(
            "INSERT INTO staff_pins (account_id, salt, hash, failures, locked_until, updated_at) VALUES (?1,?2,?3,0,NULL,?4)
             ON CONFLICT(account_id) DO UPDATE SET salt = excluded.salt, hash = excluded.hash, failures = 0, locked_until = NULL, updated_at = excluded.updated_at",
            params![account, salt, hash_pin(&salt, &b.new_pin), self.stamp()],
        )?;
        self.audit(
            account,
            if has { "pin.change" } else { "pin.set" },
            "account",
            account,
            "",
        )?;
        tx.commit()?;
        Ok(json!({ "ok": true }))
    }

    /// Re-entry check; five wrong tries lock the PIN for 15 minutes. Failures are kept
    /// even though the caller's action is refused.
    fn check_pin(&self, account: &str, pin: &str) -> ApiResult<()> {
        let row: Option<(String, String, i64, Option<String>)> = self
            .conn
            .query_row(
                "SELECT salt, hash, failures, locked_until FROM staff_pins WHERE account_id = ?1",
                [account],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((salt, hash, failures, locked)) = row else {
            return Err(ApiError::new(
                403,
                "pin_not_set",
                "请先在「我的」中设置签名密码",
            ));
        };
        let now = self.now();
        if let Some(until) = locked
            && OffsetDateTime::parse(&until, &Rfc3339)
                .map(|u| u > now)
                .unwrap_or(false)
        {
            return Err(ApiError::new(
                423,
                "pin_locked",
                "签名密码错误次数过多，请 15 分钟后再试",
            ));
        }
        if hash_pin(&salt, pin) == hash {
            self.conn.execute(
                "UPDATE staff_pins SET failures = 0, locked_until = NULL WHERE account_id = ?1",
                [account],
            )?;
            return Ok(());
        }
        let failures = failures + 1;
        let lock = (failures >= PIN_MAX_FAILURES)
            .then(|| Self::stamp_of(now + Duration::minutes(PIN_LOCK_MINUTES)));
        self.conn.execute(
            "UPDATE staff_pins SET failures = ?2, locked_until = ?3 WHERE account_id = ?1",
            params![account, if lock.is_some() { 0 } else { failures }, lock],
        )?;
        self.audit(
            account,
            "pin.wrong",
            "account",
            account,
            &failures.to_string(),
        )?;
        Err(ApiError::new(403, "wrong_pin", "签名密码不正确"))
    }

    // ---- participants -------------------------------------------------------

    /// Called inside the approval transaction for oncology_epro projects.
    pub(crate) fn epro_enroll(
        &self,
        actor: &str,
        project_id: &str,
        record_id: &str,
        consent_at: &str,
    ) -> ApiResult<()> {
        let cfg = self.epro_config(project_id)?;
        let synthetic = !cfg.real_enrollment_enabled;
        let prefix = if synthetic {
            "DEMO".to_string()
        } else {
            cfg.study_code.replace('-', "")
        };
        let n: i64 = self.conn.query_row(
            "SELECT COUNT(*) + 1 FROM epro_participants WHERE project_id = ?1 AND synthetic = ?2",
            params![project_id, synthetic],
            |r| r.get(0),
        )?;
        let code = format!("{prefix}-{n:03}");
        self.conn.execute(
            "INSERT INTO epro_participants (record_id, project_id, code, synthetic, consent_version, consent_at, created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![record_id, project_id, code, synthetic, cfg.consent_version, consent_at, self.stamp()],
        )?;
        self.audit(actor, "epro.enroll", "participant", record_id, &code)
    }

    fn participant(&self, record_id: &str) -> ApiResult<Participant> {
        self.conn
            .query_row(
                "SELECT ep.record_id, ep.project_id, pe.account_id, pe.relation, pe.name, pr.record_no,
                        ep.code, ep.synthetic, ep.status, ep.hidden_at IS NOT NULL
                   FROM epro_participants ep
                   JOIN patient_records pr ON pr.id = ep.record_id
                   JOIN persons pe ON pe.id = pr.person_id
                  WHERE ep.record_id = ?1",
                [record_id],
                |r| {
                    Ok(Participant {
                        record_id: r.get(0)?,
                        project_id: r.get(1)?,
                        owner: r.get(2)?,
                        person_relation: r.get(3)?,
                        person_name: r.get(4)?,
                        record_no: r.get(5)?,
                        code: r.get(6)?,
                        synthetic: r.get(7)?,
                        status: r.get(8)?,
                        hidden: r.get(9)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found("随访记录"))
    }

    /// Who is asking about this participant. Hidden participants exist for nobody but admins.
    fn access(&self, account: &str, p: &Participant) -> ApiResult<Access> {
        let role = self.project_role(account, &p.project_id)?;
        let access = match role.as_deref() {
            Some("org_admin" | "project_admin") => Access::Admin,
            Some("staff") => Access::Staff,
            _ if p.owner == account => Access::Owner,
            Some("researcher") => Access::Researcher,
            _ => return Err(ApiError::not_found("随访记录")),
        };
        if p.hidden && access != Access::Admin {
            return Err(ApiError::not_found("随访记录"));
        }
        Ok(access)
    }

    fn staff_access(&self, account: &str, p: &Participant) -> ApiResult<Access> {
        match self.access(account, p)? {
            a @ (Access::Admin | Access::Staff) => Ok(a),
            Access::Researcher => Err(ApiError::forbidden("研究人员只读，不能修改数据")),
            Access::Owner => Err(ApiError::forbidden("只有本项目的医护或管理员可以操作")),
        }
    }

    fn sub_rows(&self, record_id: &str) -> ApiResult<Vec<SubRow>> {
        let mut st = self.conn.prepare(
            "SELECT s.id, s.cycle_no, s.visit_label, s.completed_at, s.mode, s.filler, s.responses,
                    (SELECT r.responses FROM epro_revisions r WHERE r.submission_id = s.id ORDER BY r.edited_at DESC, r.rowid DESC LIMIT 1),
                    EXISTS (SELECT 1 FROM epro_verifications v WHERE v.submission_id = s.id)
               FROM epro_submissions s WHERE s.record_id = ?1 ORDER BY s.cycle_no, s.visit_label",
        )?;
        let rows = st
            .query_map([record_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, Option<String>>(7)?,
                    r.get::<_, bool>(8)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        rows.into_iter()
            .map(
                |(id, cycle_no, visit_label, completed_at, mode, filler, orig, rev, verified)| {
                    let original: Responses = serde_json::from_str(&orig)?;
                    let responses = match &rev {
                        Some(s) => serde_json::from_str(s)?,
                        None => original.clone(),
                    };
                    Ok(SubRow {
                        id,
                        cycle_no,
                        visit_label,
                        completed_at,
                        mode,
                        filler,
                        responses,
                        original,
                        revised: rev.is_some(),
                        verified,
                    })
                },
            )
            .collect()
    }

    fn cycles_of(&self, record_id: &str) -> ApiResult<Vec<(i64, String, String)>> {
        let mut st = self.conn.prepare(
            "SELECT cycle_no, infusion_date, outcome FROM epro_cycles WHERE record_id = ?1 ORDER BY cycle_no",
        )?;
        let rows = st
            .query_map([record_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    fn sub_brief(s: &SubRow, infusion: Date) -> SubmissionBrief {
        let def = visit_def(&s.visit_label);
        let day_offset = OffsetDateTime::parse(&s.completed_at, &Rfc3339)
            .map(|t| (study_date(t) - infusion).whole_days())
            .unwrap_or(0);
        SubmissionBrief {
            id: s.id.clone(),
            cycle_no: s.cycle_no,
            visit_label: s.visit_label.clone(),
            completed_at: s.completed_at.clone(),
            mode: s.mode.clone(),
            filler: s.filler.clone(),
            alert: alert_level(&s.responses).into(),
            symptom_mean: domain_mean(&s.responses, "symptom"),
            interference_mean: domain_mean(&s.responses, "interference"),
            display_mean: display_mean(&s.responses),
            answered: answered(&s.responses),
            day_offset,
            in_window: def.is_some_and(|d| (d.window_from..=d.window_to).contains(&day_offset)),
            revised: s.revised,
            verified: s.verified,
        }
    }

    fn cycle_views(
        &self,
        p: &Participant,
        subs: &[SubRow],
        today: Date,
    ) -> ApiResult<Vec<CycleView>> {
        let missed: Vec<(i64, String)> = {
            let mut st = self
                .conn
                .prepare("SELECT cycle_no, visit_label FROM epro_missed WHERE record_id = ?1")?;
            st.query_map([&p.record_id], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<Result<Vec<_>, _>>()?
        };
        let contacts: Vec<(i64, String)> = {
            let mut st = self
                .conn
                .prepare("SELECT cycle_no, visit_label FROM epro_contacts WHERE record_id = ?1")?;
            st.query_map([&p.record_id], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<Result<Vec<_>, _>>()?
        };
        let mut out = Vec::new();
        for (cycle_no, infusion_date, _) in self.cycles_of(&p.record_id)? {
            let infusion = parse_day(&infusion_date)
                .ok_or_else(|| ApiError::bad("invalid_date", "日期格式不正确"))?;
            let offset = (today - infusion).whole_days();
            let visits = instrument()
                .visits
                .iter()
                .map(|def| {
                    let sub = subs
                        .iter()
                        .find(|s| s.cycle_no == cycle_no && s.visit_label == def.label);
                    let is_missed = missed
                        .iter()
                        .any(|(c, l)| *c == cycle_no && *l == def.label);
                    let status = if sub.is_some() {
                        "done"
                    } else if is_missed {
                        "missed"
                    } else if offset < def.window_from {
                        "upcoming"
                    } else if offset <= def.window_to {
                        "due"
                    } else {
                        "overdue"
                    };
                    VisitView {
                        label: def.label.clone(),
                        scheduled: fmt_date(infusion + Duration::days(def.target_day)),
                        window_from: fmt_date(infusion + Duration::days(def.window_from)),
                        window_to: fmt_date(infusion + Duration::days(def.window_to)),
                        status: status.into(),
                        contacts: contacts
                            .iter()
                            .filter(|(c, l)| *c == cycle_no && *l == def.label)
                            .count() as i64,
                        submission: sub.map(|s| Self::sub_brief(s, infusion)),
                    }
                })
                .collect();
            out.push(CycleView {
                cycle_no,
                infusion_date,
                visits,
            });
        }
        Ok(out)
    }

    fn due(p: &Participant, c: &CycleView, v: &VisitView) -> DueVisit {
        DueVisit {
            cycle_no: c.cycle_no,
            visit_label: v.label.clone(),
            status: v.status.clone(),
            scheduled: v.scheduled.clone(),
            window_to: v.window_to.clone(),
            draft_key: format!("{}:{}:{}", p.record_id, c.cycle_no, v.label),
        }
    }

    /// The visit to fill now (due today, else the oldest overdue) and the next upcoming one.
    fn pending_next(p: &Participant, cycles: &[CycleView]) -> (Option<DueVisit>, Option<DueVisit>) {
        let find = |status: &str| {
            cycles.iter().find_map(|c| {
                c.visits
                    .iter()
                    .find(|v| v.status == status)
                    .map(|v| Self::due(p, c, v))
            })
        };
        (find("due").or_else(|| find("overdue")), find("upcoming"))
    }

    fn diary_of(&self, p: &Participant) -> ApiResult<Diary> {
        let today = study_date(self.now());
        let subs = self.sub_rows(&p.record_id)?;
        let cycles = self.cycle_views(p, &subs, today)?;
        let (pending, next) = Self::pending_next(p, &cycles);
        let cfg = self.epro_config(&p.project_id)?;
        let project_name = self.epro_project(&p.project_id)?;
        let notice = if p.synthetic {
            format!(
                "演示模式：本研究尚未开放正式入组，您的记录编号为 {}，数据不用于研究分析。{SAFETY_ALWAYS}",
                p.code
            )
        } else {
            SAFETY_ALWAYS.to_string()
        };
        Ok(Diary {
            record_id: p.record_id.clone(),
            record_no: p.record_no.clone(),
            project_id: p.project_id.clone(),
            project_name,
            person_name: p.person_name.clone(),
            code: p.code.clone(),
            synthetic: p.synthetic,
            status: p.status.clone(),
            today: fmt_date(today),
            instrument_version: cfg.instrument_version,
            pending,
            next,
            cycles,
            notice,
            can_submit: p.status == "active" && !p.hidden,
        })
    }

    /// The patient's own symptom diary (or any staff member's view of it).
    pub fn epro_diary(&self, account: &str, record_id: &str) -> ApiResult<Diary> {
        let p = self.participant(record_id)?;
        // The diary names the patient: researchers work from de-identified lists only.
        if self.access(account, &p)? == Access::Researcher {
            return Err(ApiError::forbidden("研究人员只能查看去标识化数据"));
        }
        self.diary_of(&p)
    }

    /// Home-page call to action for an oncology record, if any.
    pub fn epro_action(&self, record_id: &str) -> ApiResult<Option<CareAction>> {
        let Ok(p) = self.participant(record_id) else {
            return Ok(None);
        };
        if p.hidden || p.status != "active" {
            return Ok(None);
        }
        let today = study_date(self.now());
        let subs = self.sub_rows(&p.record_id)?;
        let cycles = self.cycle_views(&p, &subs, today)?;
        let (pending, next) = Self::pending_next(&p, &cycles);
        let path = format!("/pages/epro/epro?record={}", p.record_id);
        let (label, status) = match (pending, next) {
            (Some(d), _) => (
                format!("完成第 {} 周期 {} 症状评估", d.cycle_no, d.visit_label),
                d.status,
            ),
            (None, Some(n)) => (
                format!(
                    "下次症状评估：{}（第 {} 周期 {}）",
                    n.scheduled, n.cycle_no, n.visit_label
                ),
                n.status,
            ),
            (None, None) if cycles.is_empty() => {
                ("等待医护安排化疗周期".to_string(), "waiting".to_string())
            }
            (None, None) => ("查看症状记录".to_string(), "done".to_string()),
        };
        Ok(Some(CareAction {
            kind: "epro".into(),
            label,
            status,
            path,
        }))
    }

    // ---- submit ---------------------------------------------------------------

    pub fn epro_submit(
        &self,
        account: &str,
        record_id: &str,
        b: &SubmitBody,
    ) -> ApiResult<SubmitResult> {
        let p = self.participant(record_id)?;
        let access = self.access(account, &p)?;
        if access == Access::Researcher {
            return Err(ApiError::forbidden("研究人员只读，不能修改数据"));
        }
        if p.hidden {
            return Err(ApiError::conflict("participant_hidden", "该受试者已隐藏"));
        }
        if p.status != "active" {
            return Err(ApiError::conflict("withdrawn", "已退出研究，不能再提交"));
        }
        let cycles = self.cycles_of(record_id)?;
        let Some((_, infusion, _)) = cycles.iter().find(|(n, _, _)| *n == b.cycle_no) else {
            return Err(ApiError::bad("invalid_cycle", "化疗周期不存在"));
        };
        if visit_def(&b.visit_label).is_none() {
            return Err(ApiError::bad("invalid_visit", "随访时点不正确"));
        }
        // The account holder fills for themselves or a family member (proxy); staff enter paper or phone.
        let (mode, filler) = if access == Access::Owner {
            (
                "electronic".to_string(),
                if p.person_relation == "self" {
                    "self"
                } else {
                    "proxy"
                }
                .to_string(),
            )
        } else {
            (
                b.mode.clone().unwrap_or_default(),
                b.filler.clone().unwrap_or_default(),
            )
        };
        if !MODES.contains(&mode.as_str()) || !FILLERS.contains(&filler.as_str()) {
            return Err(ApiError::bad("invalid_mode", "填写方式不正确"));
        }
        if access != Access::Owner && mode == "electronic" {
            return Err(ApiError::bad("invalid_mode", "医护代录只能选纸质或电话"));
        }
        let now = self.now();
        let completed = OffsetDateTime::parse(b.completed_at.trim(), &Rfc3339)
            .ok()
            .filter(|t| *t <= now + Duration::minutes(10))
            .ok_or_else(|| ApiError::bad("invalid_completed_at", "完成时间不正确"))?;
        let responses = parse_responses(&b.responses)?;
        let client_id = b
            .client_id
            .as_deref()
            .map(|c| clip(c, 80))
            .filter(|c| !c.is_empty());
        let infusion =
            parse_day(infusion).ok_or_else(|| ApiError::bad("invalid_date", "日期格式不正确"))?;

        let existing: Option<(String, Option<String>)> = self
            .conn
            .query_row(
                "SELECT id, client_id FROM epro_submissions WHERE record_id = ?1 AND cycle_no = ?2 AND visit_label = ?3",
                params![record_id, b.cycle_no, b.visit_label],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((id, existing_client)) = existing {
            // The same phone retrying a queued submit: idempotent success.
            if client_id.is_some() && existing_client == client_id {
                let sub = self
                    .sub_rows(record_id)?
                    .into_iter()
                    .find(|s| s.id == id)
                    .expect("row");
                return Ok(SubmitResult {
                    submission: Self::sub_brief(&sub, infusion),
                    duplicate: true,
                    safety: None,
                });
            }
            return Err(ApiError::conflict(
                "already_submitted",
                "该时点已提交，如需修改请联系研究护士",
            ));
        }
        let cfg = self.epro_config(&p.project_id)?;
        let id = self.new_id("sub");
        let tx = self.conn.unchecked_transaction()?;
        self.conn.execute(
            "DELETE FROM epro_missed WHERE record_id = ?1 AND cycle_no = ?2 AND visit_label = ?3",
            params![record_id, b.cycle_no, b.visit_label],
        )?;
        self.conn.execute(
            "INSERT INTO epro_submissions (id, record_id, cycle_no, visit_label, client_id, completed_at, entered_at, entered_by,
                                           mode, filler, duration_sec, instrument_version, instrument_language, alert_rule_version, responses)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",
            params![
                id, record_id, b.cycle_no, b.visit_label, client_id,
                Self::stamp_of(completed.to_offset(UtcOffset::UTC)), Self::stamp_of(now), account,
                mode, filler, b.duration_sec.filter(|d| d.is_finite()).map(|d| d.max(0.0).round() as i64),
                cfg.instrument_version, cfg.instrument_language, cfg.alert_rule_version,
                responses_json(&responses).to_string()
            ],
        )?;
        self.conn.execute(
            "DELETE FROM epro_drafts WHERE draft_key = ?1",
            [format!("{}:{}:{}", record_id, b.cycle_no, b.visit_label)],
        )?;
        self.audit(
            account,
            "epro.submit",
            "submission",
            &id,
            &json!({ "record": record_id, "cycle": b.cycle_no, "visit": b.visit_label, "mode": mode, "filler": filler }).to_string(),
        )?;
        tx.commit()?;
        let sub = self
            .sub_rows(record_id)?
            .into_iter()
            .find(|s| s.id == id)
            .expect("row");
        let brief = Self::sub_brief(&sub, infusion);
        let safety = (brief.alert == "high").then(|| SAFETY_HIGH.to_string());
        Ok(SubmitResult {
            submission: brief,
            duplicate: false,
            safety,
        })
    }

    // ---- drafts ------------------------------------------------------------------

    pub fn draft_get(&self, account: &str, key: &str) -> ApiResult<Option<Draft>> {
        Ok(self
            .conn
            .query_row(
                "SELECT data, updated_at FROM epro_drafts WHERE account_id = ?1 AND draft_key = ?2",
                params![account, key],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?
            .map(|(d, at)| Draft {
                key: key.to_string(),
                data: parse_json(&d),
                updated_at: at,
            }))
    }

    pub fn draft_put(&self, account: &str, key: &str, data: &Value) -> ApiResult<Draft> {
        if key.is_empty() || key.chars().count() > DRAFT_KEY_MAX {
            return Err(ApiError::bad("invalid_key", "草稿键不正确"));
        }
        let s = data.to_string();
        if s.len() > DRAFT_DATA_MAX {
            return Err(ApiError::new(413, "draft_too_large", "草稿过大"));
        }
        let at = self.stamp();
        self.conn.execute(
            "INSERT INTO epro_drafts (account_id, draft_key, data, updated_at) VALUES (?1,?2,?3,?4)
             ON CONFLICT(account_id, draft_key) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
            params![account, key, s, at],
        )?;
        Ok(Draft {
            key: key.to_string(),
            data: data.clone(),
            updated_at: at,
        })
    }

    pub fn draft_delete(&self, account: &str, key: &str) -> ApiResult<Value> {
        self.conn.execute(
            "DELETE FROM epro_drafts WHERE account_id = ?1 AND draft_key = ?2",
            params![account, key],
        )?;
        Ok(json!({ "ok": true }))
    }

    // ---- staff: cohort, detail, export ------------------------------------------

    pub fn epro_cohort(&self, account: &str, project_id: &str) -> ApiResult<Cohort> {
        let project_name = self.epro_project(project_id)?;
        let role = self.require_role(account, project_id)?;
        let deidentified = role == "researcher";
        let admin = role == "org_admin" || role == "project_admin";
        let today = study_date(self.now());
        let mut st = self.conn.prepare(
            "SELECT record_id FROM epro_participants WHERE project_id = ?1 ORDER BY synthetic, code",
        )?;
        let ids = st
            .query_map([project_id], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let mut rows = Vec::new();
        let mut hidden = Vec::new();
        for id in ids {
            let p = self.participant(&id)?;
            if p.hidden {
                if admin {
                    let (at, reason): (String, String) = self.conn.query_row(
                        "SELECT hidden_at, hidden_reason FROM epro_participants WHERE record_id = ?1",
                        [&id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )?;
                    hidden.push(HiddenRow {
                        record_id: id,
                        code: p.code,
                        hidden_at: at,
                        hidden_reason: reason,
                    });
                }
                continue;
            }
            let subs = self.sub_rows(&id)?;
            let cycles = self.cycle_views(&p, &subs, today)?;
            let (pending, _) = Self::pending_next(&p, &cycles);
            let latest = subs
                .iter()
                .max_by(|a, b| a.completed_at.cmp(&b.completed_at));
            let open_alerts = subs
                .iter()
                .filter(|s| alert_level(&s.responses) != "none")
                .filter(|s| {
                    !self
                        .conn
                        .query_row(
                            "SELECT 1 FROM epro_alert_actions WHERE submission_id = ?1",
                            [&s.id],
                            |_| Ok(()),
                        )
                        .optional()
                        .ok()
                        .flatten()
                        .is_some()
                })
                .count() as i64;
            let alias: String = self.conn.query_row(
                "SELECT alias FROM epro_participants WHERE record_id = ?1",
                [&id],
                |r| r.get(0),
            )?;
            rows.push(CohortRow {
                record_id: id,
                code: p.code.clone(),
                synthetic: p.synthetic,
                status: p.status.clone(),
                name: (!deidentified).then(|| p.person_name.clone()),
                alias: (!deidentified).then_some(alias),
                record_no: (!deidentified).then(|| p.record_no.clone()),
                cycles: cycles.len() as i64,
                submissions: subs.len() as i64,
                latest_alert: latest.map(|s| alert_level(&s.responses).to_string()),
                latest_completed_at: latest.map(|s| s.completed_at.clone()),
                open_alerts,
                pending: if p.status == "active" { pending } else { None },
                overdue: cycles
                    .iter()
                    .flat_map(|c| &c.visits)
                    .filter(|v| v.status == "overdue")
                    .count() as i64,
            });
        }
        // Open alerts first, then overdue, then by code.
        rows.sort_by(|a, b| {
            (b.open_alerts > 0)
                .cmp(&(a.open_alerts > 0))
                .then((b.overdue > 0).cmp(&(a.overdue > 0)))
                .then(a.synthetic.cmp(&b.synthetic))
                .then(a.code.cmp(&b.code))
        });
        Ok(Cohort {
            project_id: project_id.to_string(),
            project_name,
            my_role: role,
            deidentified,
            today: fmt_date(today),
            real_enrollment_enabled: self.epro_config(project_id)?.real_enrollment_enabled,
            rows,
            hidden,
        })
    }

    fn account_name(&self, account: &str) -> String {
        self.conn
            .query_row(
                "SELECT display_name FROM accounts WHERE id = ?1",
                [account],
                |r| r.get(0),
            )
            .unwrap_or_else(|_| account.to_string())
    }

    pub fn epro_detail(&self, account: &str, record_id: &str) -> ApiResult<ParticipantDetail> {
        let p = self.participant(record_id)?;
        let access = self.staff_access(account, &p)?;
        let diary = self.diary_of(&p)?;
        type PRow = (
            String,
            String,
            String,
            Option<String>,
            String,
            String,
            String,
            String,
        );
        let (alias, consent_version, consent_at, withdrawn_at, withdraw_reason, demo, clin, sus): PRow =
            self.conn.query_row(
                "SELECT alias, consent_version, consent_at, withdrawn_at, withdraw_reason, demographics, clinical, sus_score
                   FROM epro_participants WHERE record_id = ?1",
                [record_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?)),
            )?;
        let ins = instrument();
        let demographics = parse_json(&demo);
        let clinical = parse_json(&clin);
        let pct = |v: &Value, keys: &[String]| -> i64 {
            if keys.is_empty() {
                return 0;
            }
            let filled = keys
                .iter()
                .filter(|k| {
                    v.get(k.as_str())
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.is_empty())
                })
                .count();
            ((filled as f64 / keys.len() as f64) * 100.0).round() as i64
        };
        let clin_keys: Vec<String> = ins
            .crf
            .clinical
            .iter()
            .filter(|k| *k != "comorbidityDetail")
            .cloned()
            .collect();
        let completeness = Completeness {
            demographics: pct(&demographics, &ins.crf.demographics),
            clinical: pct(&clinical, &clin_keys),
        };
        let cycle_rows = self.cycles_of(record_id)?;
        let cycles = cycle_rows
            .iter()
            .map(|(n, d, o)| {
                let outcome = parse_json(o);
                let num = |k: &str| {
                    outcome
                        .get(k)
                        .and_then(Value::as_str)
                        .and_then(|s| s.trim().parse::<f64>().ok())
                };
                let rdi = match (num("plannedDose"), num("actualDose")) {
                    (Some(pl), Some(ac)) if pl != 0.0 => Some(round_to(ac / pl, 3)),
                    _ => None,
                };
                CycleCrf {
                    cycle_no: *n,
                    infusion_date: d.clone(),
                    outcome,
                    rdi,
                }
            })
            .collect();
        let infusion_of = |n: i64| {
            cycle_rows
                .iter()
                .find(|(c, _, _)| *c == n)
                .and_then(|(_, d, _)| parse_day(d))
                .unwrap_or(Date::MIN)
        };
        let mut submissions = Vec::new();
        for s in self.sub_rows(record_id)? {
            type SRow = (String, String, Option<i64>, String, String, String);
            let (entered_by, entered_at, duration_sec, iv, il, arv): SRow = self.conn.query_row(
                "SELECT entered_by, entered_at, duration_sec, instrument_version, instrument_language, alert_rule_version
                   FROM epro_submissions WHERE id = ?1",
                [&s.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )?;
            let mut st = self.conn.prepare(
                "SELECT id, responses, reason, edited_by, edited_at FROM epro_revisions WHERE submission_id = ?1 ORDER BY edited_at, rowid",
            )?;
            let revisions = st
                .query_map([&s.id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?
                .into_iter()
                .map(|(id, resp, reason, by, at)| RevisionView {
                    id,
                    responses: parse_json(&resp),
                    reason,
                    edited_by: self.account_name(&by),
                    edited_at: at,
                })
                .collect();
            let verification = self
                .conn
                .query_row(
                    "SELECT verified_by, verified_at FROM epro_verifications WHERE submission_id = ?1",
                    [&s.id],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()?
                .map(|(by, at)| Verification {
                    by: self.account_name(&by),
                    at,
                });
            let mut st = self.conn.prepare(
                "SELECT id, type, notes, follow_up, at, by_account FROM epro_alert_actions WHERE submission_id = ?1 ORDER BY at, rowid",
            )?;
            let actions = st
                .query_map([&s.id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, bool>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?
                .into_iter()
                .map(|(id, kind, notes, follow_up, at, by)| ActionView {
                    id,
                    kind,
                    notes,
                    follow_up,
                    at,
                    by: self.account_name(&by),
                })
                .collect();
            submissions.push(SubmissionFull {
                brief: Self::sub_brief(&s, infusion_of(s.cycle_no)),
                responses: responses_json(&s.responses),
                original: responses_json(&s.original),
                entered_by: self.account_name(&entered_by),
                entered_at,
                duration_sec,
                instrument_version: iv,
                instrument_language: il,
                alert_rule_version: arv,
                revisions,
                verification,
                actions,
            });
        }
        let mut st = self.conn.prepare(
            "SELECT id, cycle_no, visit_label, channel, reached, note, at, by_account FROM epro_contacts WHERE record_id = ?1 ORDER BY at, rowid",
        )?;
        let contacts = st
            .query_map([record_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, bool>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .map(
                |(id, cycle_no, visit_label, channel, reached, note, at, by)| ContactView {
                    id,
                    cycle_no,
                    visit_label,
                    channel,
                    reached,
                    note,
                    at,
                    by: self.account_name(&by),
                },
            )
            .collect();
        let mut st = self.conn.prepare(
            "SELECT id, cycle_no, visit_label, reason, at, by_account FROM epro_missed WHERE record_id = ?1 ORDER BY at, rowid",
        )?;
        let missed = st
            .query_map([record_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .map(|(id, cycle_no, visit_label, reason, at, by)| MissedView {
                id,
                cycle_no,
                visit_label,
                reason,
                at,
                by: self.account_name(&by),
            })
            .collect();
        Ok(ParticipantDetail {
            diary,
            my_role: if access == Access::Admin {
                "admin"
            } else {
                "staff"
            }
            .into(),
            alias,
            consent_version,
            consent_at,
            withdrawn_at,
            withdraw_reason,
            demographics,
            clinical,
            sus_score: sus,
            completeness,
            cycles,
            submissions,
            contacts,
            missed,
        })
    }

    /// De-identified, analysis-ready rows: one per submission, current values after revisions.
    pub fn epro_export(&self, account: &str, project_id: &str) -> ApiResult<Export> {
        self.epro_project(project_id)?;
        self.require_role(account, project_id)?;
        let cfg = self.epro_config(project_id)?;
        let ins = instrument();
        let mut columns: Vec<String> = [
            "participant",
            "synthetic",
            "status",
            "cycle_no",
            "visit_label",
            "infusion_date",
            "completed_at",
            "day_offset",
            "in_window",
            "mode",
            "filler",
            "instrument_version",
            "alert_rule_version",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        columns.extend(ins.items.iter().map(|i| i.id.clone()));
        columns.extend(
            [
                "symptom_mean",
                "interference_mean",
                "alert",
                "revised",
                "verified",
            ]
            .iter()
            .map(|s| s.to_string()),
        );
        let mut st = self.conn.prepare(
            "SELECT record_id FROM epro_participants WHERE project_id = ?1 AND hidden_at IS NULL ORDER BY synthetic, code",
        )?;
        let ids = st
            .query_map([project_id], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let mut rows = Vec::new();
        for id in ids {
            let p = self.participant(&id)?;
            let cycles = self.cycles_of(&id)?;
            for s in self.sub_rows(&id)? {
                let (inf_str, inf) = cycles
                    .iter()
                    .find(|(n, _, _)| *n == s.cycle_no)
                    .map(|(_, d, _)| (d.clone(), parse_day(d).unwrap_or(Date::MIN)))
                    .unwrap_or((String::new(), Date::MIN));
                let b = Self::sub_brief(&s, inf);
                let (iv, arv): (String, String) = self.conn.query_row(
                    "SELECT instrument_version, alert_rule_version FROM epro_submissions WHERE id = ?1",
                    [&s.id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                let mut row = vec![
                    json!(p.code),
                    json!(p.synthetic),
                    json!(p.status),
                    json!(s.cycle_no),
                    json!(s.visit_label),
                    json!(inf_str),
                    json!(s.completed_at),
                    json!(b.day_offset),
                    json!(b.in_window),
                    json!(s.mode),
                    json!(s.filler),
                    json!(iv),
                    json!(arv),
                ];
                row.extend(
                    ins.items
                        .iter()
                        .map(|i| json!(s.responses.get(&i.id).copied().flatten())),
                );
                row.extend([
                    json!(b.symptom_mean),
                    json!(b.interference_mean),
                    json!(b.alert),
                    json!(b.revised),
                    json!(b.verified),
                ]);
                rows.push(row);
            }
        }
        self.audit(
            account,
            "epro.export",
            "project",
            project_id,
            &rows.len().to_string(),
        )?;
        Ok(Export {
            project_id: project_id.to_string(),
            study_code: cfg.study_code,
            generated_at: self.stamp(),
            columns,
            rows,
        })
    }

    // ---- staff: CRF, revise, verify, contacts, missed, actions -----------------

    pub fn epro_update_crf(
        &self,
        account: &str,
        record_id: &str,
        b: &CrfBody,
    ) -> ApiResult<ParticipantDetail> {
        let p = self.participant(record_id)?;
        self.staff_access(account, &p)?;
        if p.hidden {
            return Err(ApiError::conflict("participant_hidden", "该受试者已隐藏"));
        }
        let ins = instrument();
        let before = json!({
            "participant": self.conn.query_row(
                "SELECT json_object('alias', alias, 'demographics', json(demographics), 'clinical', json(clinical), 'sus_score', sus_score, 'status', status)
                   FROM epro_participants WHERE record_id = ?1", [record_id], |r| r.get::<_, String>(0))?,
            "cycles": self.cycles_of(record_id)?.iter().map(|(n, d, o)| json!([n, d, parse_json(o)])).collect::<Vec<_>>(),
        });
        let tx = self.conn.unchecked_transaction()?;
        if let Some(a) = &b.alias {
            self.conn.execute(
                "UPDATE epro_participants SET alias = ?2 WHERE record_id = ?1",
                params![record_id, clip(a, 40)],
            )?;
        }
        if let Some(d) = &b.demographics {
            let v = clean_object(d, &ins.crf.demographics, "invalid_crf")?;
            self.conn.execute(
                "UPDATE epro_participants SET demographics = ?2 WHERE record_id = ?1",
                params![record_id, v.to_string()],
            )?;
        }
        if let Some(c) = &b.clinical {
            let v = clean_object(c, &ins.crf.clinical, "invalid_crf")?;
            self.conn.execute(
                "UPDATE epro_participants SET clinical = ?2 WHERE record_id = ?1",
                params![record_id, v.to_string()],
            )?;
        }
        if let Some(s) = &b.sus_score {
            let s = clip(s, 6);
            if !s.is_empty() && !s.parse::<f64>().is_ok_and(|x| (0.0..=100.0).contains(&x)) {
                return Err(ApiError::bad("invalid_sus", "SUS 评分须为 0–100"));
            }
            self.conn.execute(
                "UPDATE epro_participants SET sus_score = ?2 WHERE record_id = ?1",
                params![record_id, s],
            )?;
        }
        if let Some(cycles) = &b.cycles {
            let mut seen = Vec::new();
            for c in cycles {
                if !(1..=99).contains(&c.cycle_no)
                    || seen.contains(&c.cycle_no)
                    || parse_day(&c.infusion_date).is_none()
                {
                    return Err(ApiError::bad("invalid_cycles", "化疗周期或输注日期不正确"));
                }
                seen.push(c.cycle_no);
            }
            // Removing a cycle that already has answers would orphan them.
            let mut st = self
                .conn
                .prepare("SELECT DISTINCT cycle_no FROM epro_submissions WHERE record_id = ?1")?;
            let used = st
                .query_map([record_id], |r| r.get::<_, i64>(0))?
                .collect::<Result<Vec<_>, _>>()?;
            if used.iter().any(|n| !seen.contains(n)) {
                return Err(ApiError::conflict(
                    "cycle_has_data",
                    "该周期已有问卷数据，不能删除",
                ));
            }
            self.conn
                .execute("DELETE FROM epro_cycles WHERE record_id = ?1", [record_id])?;
            for c in cycles {
                let outcome = clean_object(&c.outcome, &ins.crf.outcome, "invalid_cycles")?;
                self.conn.execute(
                    "INSERT INTO epro_cycles (record_id, cycle_no, infusion_date, outcome) VALUES (?1,?2,?3,?4)",
                    params![record_id, c.cycle_no, c.infusion_date, outcome.to_string()],
                )?;
            }
        }
        if b.withdraw {
            let reason = clip(&b.withdraw_reason, 300);
            if reason.is_empty() {
                return Err(ApiError::bad("reason_required", "请填写退出原因"));
            }
            self.conn.execute(
                "UPDATE epro_participants SET status = 'withdrawn', withdrawn_at = ?2, withdraw_reason = ?3 WHERE record_id = ?1 AND status = 'active'",
                params![record_id, self.stamp(), reason],
            )?;
        }
        let after = json!({
            "participant": self.conn.query_row(
                "SELECT json_object('alias', alias, 'demographics', json(demographics), 'clinical', json(clinical), 'sus_score', sus_score, 'status', status)
                   FROM epro_participants WHERE record_id = ?1", [record_id], |r| r.get::<_, String>(0))?,
            "cycles": self.cycles_of(record_id)?.iter().map(|(n, d, o)| json!([n, d, parse_json(o)])).collect::<Vec<_>>(),
        });
        self.audit(
            account,
            if b.withdraw {
                "epro.withdraw"
            } else {
                "epro.update"
            },
            "participant",
            record_id,
            &json!({ "before": before, "after": after }).to_string(),
        )?;
        tx.commit()?;
        self.epro_detail(account, record_id)
    }

    fn submission_owner(&self, submission_id: &str) -> ApiResult<(Participant, String)> {
        let (record_id, entered_by): (String, String) = self
            .conn
            .query_row(
                "SELECT record_id, entered_by FROM epro_submissions WHERE id = ?1",
                [submission_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found("问卷"))?;
        Ok((self.participant(&record_id)?, entered_by))
    }

    fn current_of(&self, submission_id: &str, record_id: &str) -> ApiResult<SubRow> {
        self.sub_rows(record_id)?
            .into_iter()
            .find(|s| s.id == submission_id)
            .ok_or_else(|| ApiError::not_found("问卷"))
    }

    /// Correct answers with a reason, signed by PIN; the original stays and verification is voided.
    pub fn epro_revise(
        &self,
        account: &str,
        submission_id: &str,
        b: &ReviseBody,
    ) -> ApiResult<ReviseResult> {
        let (p, _) = self.submission_owner(submission_id)?;
        self.staff_access(account, &p)?;
        if p.hidden {
            return Err(ApiError::conflict("participant_hidden", "该受试者已隐藏"));
        }
        let reason = clip(&b.reason, 500);
        if reason.is_empty() {
            return Err(ApiError::bad("reason_required", "请填写修改原因"));
        }
        let next = parse_responses(&b.responses)?;
        self.check_pin(account, &b.signature_pin)?;
        let prev = self.current_of(submission_id, &p.record_id)?.responses;
        let changes: Vec<Value> = instrument()
            .items
            .iter()
            .filter(|i| prev.get(&i.id) != next.get(&i.id))
            .map(|i| json!({ "item": i.id, "from": prev.get(&i.id).copied().flatten(), "to": next.get(&i.id).copied().flatten() }))
            .collect();
        if changes.is_empty() {
            return Err(ApiError::bad("no_changes", "答案没有变化"));
        }
        let id = self.new_id("rev");
        let tx = self.conn.unchecked_transaction()?;
        self.conn.execute(
            "INSERT INTO epro_revisions (id, submission_id, responses, reason, edited_by, edited_at) VALUES (?1,?2,?3,?4,?5,?6)",
            params![id, submission_id, responses_json(&next).to_string(), reason, account, self.stamp()],
        )?;
        // The values changed, so an earlier double-entry check no longer covers them.
        self.conn.execute(
            "DELETE FROM epro_verifications WHERE submission_id = ?1",
            [submission_id],
        )?;
        self.audit(
            account,
            "epro.revise",
            "submission",
            submission_id,
            &json!({ "reason": reason, "changes": changes }).to_string(),
        )?;
        tx.commit()?;
        Ok(ReviseResult {
            revision_id: id,
            changes,
        })
    }

    /// Double entry: a second person keys the paper form blind; a match verifies it.
    pub fn epro_verify(
        &self,
        account: &str,
        submission_id: &str,
        b: &VerifyBody,
    ) -> ApiResult<VerifyResult> {
        let (p, entered_by) = self.submission_owner(submission_id)?;
        self.staff_access(account, &p)?;
        if p.hidden {
            return Err(ApiError::conflict("participant_hidden", "该受试者已隐藏"));
        }
        let last_editor: Option<String> = self
            .conn
            .query_row(
                "SELECT edited_by FROM epro_revisions WHERE submission_id = ?1 ORDER BY edited_at DESC, rowid DESC LIMIT 1",
                [submission_id],
                |r| r.get(0),
            )
            .optional()?;
        if entered_by == account || last_editor.as_deref() == Some(account) {
            return Err(ApiError::new(
                403,
                "same_person",
                "核对须由录入人以外的人完成",
            ));
        }
        let blind = parse_responses(&b.responses)?;
        let current = self.current_of(submission_id, &p.record_id)?.responses;
        let mismatches: Vec<String> = instrument()
            .items
            .iter()
            .filter(|i| current.get(&i.id) != blind.get(&i.id))
            .map(|i| i.id.clone())
            .collect();
        let tx = self.conn.unchecked_transaction()?;
        if mismatches.is_empty() {
            self.conn.execute(
                "INSERT INTO epro_verifications (submission_id, verified_by, verified_at) VALUES (?1,?2,?3)
                 ON CONFLICT(submission_id) DO UPDATE SET verified_by = excluded.verified_by, verified_at = excluded.verified_at",
                params![submission_id, account, self.stamp()],
            )?;
            self.audit(account, "epro.verify", "submission", submission_id, "")?;
        } else {
            self.audit(
                account,
                "epro.verify_mismatch",
                "submission",
                submission_id,
                &json!({ "mismatches": mismatches }).to_string(),
            )?;
        }
        tx.commit()?;
        Ok(VerifyResult {
            verified: mismatches.is_empty(),
            mismatches,
        })
    }

    fn check_visit(&self, record_id: &str, cycle_no: i64, label: &str) -> ApiResult<()> {
        if visit_def(label).is_none() {
            return Err(ApiError::bad("invalid_visit", "随访时点不正确"));
        }
        if !self
            .cycles_of(record_id)?
            .iter()
            .any(|(n, _, _)| *n == cycle_no)
        {
            return Err(ApiError::bad("invalid_cycle", "化疗周期不存在"));
        }
        Ok(())
    }

    pub fn epro_contact(
        &self,
        account: &str,
        record_id: &str,
        b: &ContactBody,
    ) -> ApiResult<ContactView> {
        let p = self.participant(record_id)?;
        self.staff_access(account, &p)?;
        self.check_visit(record_id, b.cycle_no, &b.visit_label)?;
        if !CONTACT_CHANNELS.contains(&b.channel.as_str()) {
            return Err(ApiError::bad("invalid_contact", "联系方式不正确"));
        }
        let id = self.new_id("con");
        let at = self.stamp();
        let note = clip(&b.note, 300);
        let tx = self.conn.unchecked_transaction()?;
        self.conn.execute(
            "INSERT INTO epro_contacts (id, record_id, cycle_no, visit_label, channel, reached, note, at, by_account) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![id, record_id, b.cycle_no, b.visit_label, b.channel, b.reached, note, at, account],
        )?;
        self.audit(
            account,
            "epro.contact",
            "participant",
            record_id,
            &json!({ "cycle": b.cycle_no, "visit": b.visit_label, "channel": b.channel, "reached": b.reached }).to_string(),
        )?;
        tx.commit()?;
        Ok(ContactView {
            id,
            cycle_no: b.cycle_no,
            visit_label: b.visit_label.clone(),
            channel: b.channel.clone(),
            reached: b.reached,
            note,
            at,
            by: self.account_name(account),
        })
    }

    pub fn epro_missed(
        &self,
        account: &str,
        record_id: &str,
        b: &MissedBody,
    ) -> ApiResult<MissedView> {
        let p = self.participant(record_id)?;
        self.staff_access(account, &p)?;
        self.check_visit(record_id, b.cycle_no, &b.visit_label)?;
        let reason = clip(&b.reason, 300);
        if reason.is_empty() {
            return Err(ApiError::bad("reason_required", "请填写缺失原因"));
        }
        let done: Option<i64> = self
            .conn
            .query_row(
                "SELECT 1 FROM epro_submissions WHERE record_id = ?1 AND cycle_no = ?2 AND visit_label = ?3",
                params![record_id, b.cycle_no, b.visit_label],
                |r| r.get(0),
            )
            .optional()?;
        if done.is_some() {
            return Err(ApiError::conflict("already_submitted", "该时点已提交"));
        }
        let id = self.new_id("mis");
        let at = self.stamp();
        let tx = self.conn.unchecked_transaction()?;
        let n = self.conn.execute(
            "INSERT INTO epro_missed (id, record_id, cycle_no, visit_label, reason, at, by_account) VALUES (?1,?2,?3,?4,?5,?6,?7)
             ON CONFLICT DO NOTHING",
            params![id, record_id, b.cycle_no, b.visit_label, reason, at, account],
        )?;
        if n == 0 {
            return Err(ApiError::conflict("already_missed", "该时点已标记缺失"));
        }
        self.audit(
            account,
            "epro.mark_missed",
            "participant",
            record_id,
            &json!({ "cycle": b.cycle_no, "visit": b.visit_label, "reason": reason }).to_string(),
        )?;
        tx.commit()?;
        Ok(MissedView {
            id,
            cycle_no: b.cycle_no,
            visit_label: b.visit_label.clone(),
            reason,
            at,
            by: self.account_name(account),
        })
    }

    pub fn epro_alert_action(
        &self,
        account: &str,
        submission_id: &str,
        b: &ActionBody,
    ) -> ApiResult<ActionView> {
        let (p, _) = self.submission_owner(submission_id)?;
        self.staff_access(account, &p)?;
        if p.hidden {
            return Err(ApiError::conflict("participant_hidden", "该受试者已隐藏"));
        }
        if !ACTION_TYPES.contains(&b.kind.as_str()) {
            return Err(ApiError::bad("invalid_action", "处理方式不正确"));
        }
        let id = self.new_id("act");
        let at = self.stamp();
        let notes = clip(&b.notes, 1000);
        let tx = self.conn.unchecked_transaction()?;
        self.conn.execute(
            "INSERT INTO epro_alert_actions (id, submission_id, type, notes, follow_up, at, by_account) VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![id, submission_id, b.kind, notes, b.follow_up, at, account],
        )?;
        self.audit(
            account,
            "epro.alert_action",
            "submission",
            submission_id,
            &json!({ "type": b.kind, "follow_up": b.follow_up }).to_string(),
        )?;
        tx.commit()?;
        Ok(ActionView {
            id,
            kind: b.kind.clone(),
            notes,
            follow_up: b.follow_up,
            at,
            by: self.account_name(account),
        })
    }

    // ---- admin: hide, config, checklist, real enrolment ---------------------------

    /// Reversible: hides a participant (e.g. a test or duplicate) from every list; nothing is deleted.
    pub fn epro_set_hidden(
        &self,
        account: &str,
        record_id: &str,
        hide: bool,
        b: &HideBody,
    ) -> ApiResult<Value> {
        let p = self.participant(record_id)?;
        self.require_admin(account, &p.project_id)?;
        let reason = clip(&b.reason, 300);
        if reason.is_empty() {
            return Err(ApiError::bad("reason_required", "请填写原因"));
        }
        if hide == p.hidden {
            return Err(ApiError::conflict(
                if hide { "already_hidden" } else { "not_hidden" },
                if hide { "已经隐藏" } else { "未隐藏" },
            ));
        }
        let tx = self.conn.unchecked_transaction()?;
        if hide {
            self.conn.execute(
                "UPDATE epro_participants SET hidden_at = ?2, hidden_by = ?3, hidden_reason = ?4 WHERE record_id = ?1",
                params![record_id, self.stamp(), account, reason],
            )?;
        } else {
            self.conn.execute(
                "UPDATE epro_participants SET hidden_at = NULL, hidden_by = NULL, hidden_reason = '' WHERE record_id = ?1",
                [record_id],
            )?;
        }
        self.audit(
            account,
            if hide { "epro.hide" } else { "epro.restore" },
            "participant",
            record_id,
            &reason,
        )?;
        tx.commit()?;
        Ok(json!({ "record_id": record_id, "hidden": hide }))
    }

    pub fn epro_config_view(&self, account: &str, project_id: &str) -> ApiResult<ConfigView> {
        self.epro_project(project_id)?;
        let role = self.require_role(account, project_id)?;
        let config = self.epro_config(project_id)?;
        Ok(ConfigView {
            project_id: project_id.to_string(),
            missing_preconditions: config.missing_preconditions(),
            config,
            checklist_keys: instrument().checklist.clone(),
            can_edit: role == "org_admin" || role == "project_admin",
        })
    }

    pub fn epro_update_config(
        &self,
        account: &str,
        project_id: &str,
        b: &ConfigBody,
    ) -> ApiResult<ConfigView> {
        self.epro_project(project_id)?;
        self.require_admin(account, project_id)?;
        if let Some(d) = &b.ethics_approval_date
            && !d.is_empty()
            && parse_day(d).is_none()
        {
            return Err(ApiError::bad("invalid_date", "日期格式不正确"));
        }
        self.check_pin(account, &b.signature_pin)?;
        let before = self.epro_config(project_id)?;
        let mut next = before.clone();
        let set = |dst: &mut String, src: &Option<String>, max: usize| {
            if let Some(s) = src {
                *dst = clip(s, max);
            }
        };
        set(&mut next.ethics_approval_no, &b.ethics_approval_no, 80);
        set(&mut next.ethics_approval_date, &b.ethics_approval_date, 10);
        set(&mut next.consent_version, &b.consent_version, 80);
        set(&mut next.instrument_version, &b.instrument_version, 120);
        set(&mut next.instrument_language, &b.instrument_language, 20);
        set(&mut next.alert_rule_version, &b.alert_rule_version, 120);
        if let Some(l) = b.instrument_licensed {
            next.instrument_licensed = l;
        }
        let tx = self.conn.unchecked_transaction()?;
        self.save_epro_config(project_id, &next)?;
        self.audit(
            account,
            "epro.update_config",
            "project",
            project_id,
            &json!({ "before": before, "after": next }).to_string(),
        )?;
        tx.commit()?;
        self.epro_config_view(account, project_id)
    }

    pub fn epro_checklist(
        &self,
        account: &str,
        project_id: &str,
        b: &ChecklistBody,
    ) -> ApiResult<ConfigView> {
        self.epro_project(project_id)?;
        self.require_admin(account, project_id)?;
        if !instrument().checklist.contains(&b.key) {
            return Err(ApiError::bad("invalid_key", "清单项不存在"));
        }
        let mut cfg = self.epro_config(project_id)?;
        if b.done {
            cfg.checklist.insert(
                b.key.clone(),
                ChecklistTick {
                    by: account.to_string(),
                    at: self.stamp(),
                },
            );
        } else {
            cfg.checklist.remove(&b.key);
        }
        let tx = self.conn.unchecked_transaction()?;
        self.save_epro_config(project_id, &cfg)?;
        self.audit(
            account,
            if b.done {
                "epro.checklist_tick"
            } else {
                "epro.checklist_untick"
            },
            "project",
            project_id,
            &b.key,
        )?;
        tx.commit()?;
        self.epro_config_view(account, project_id)
    }

    /// Real enrolment opens only when the licence, consent, ethics approval and every
    /// checklist item are in place; until then approvals enrol DEMO participants.
    pub fn epro_real_enrollment(
        &self,
        account: &str,
        project_id: &str,
        b: &RealEnrollmentBody,
    ) -> ApiResult<ConfigView> {
        self.epro_project(project_id)?;
        self.require_admin(account, project_id)?;
        self.check_pin(account, &b.signature_pin)?;
        let mut cfg = self.epro_config(project_id)?;
        if b.enabled {
            let missing = cfg.missing_preconditions();
            if !missing.is_empty() {
                return Err(ApiError::conflict(
                    "preconditions_not_met",
                    format!("正式入组条件未满足：{}", missing.join(", ")),
                ));
            }
        }
        cfg.real_enrollment_enabled = b.enabled;
        cfg.real_enrollment_changed_by = account.to_string();
        cfg.real_enrollment_changed_at = self.stamp();
        let tx = self.conn.unchecked_transaction()?;
        self.save_epro_config(project_id, &cfg)?;
        self.audit(
            account,
            if b.enabled {
                "epro.enable_real_enrollment"
            } else {
                "epro.disable_real_enrollment"
            },
            "project",
            project_id,
            "",
        )?;
        tx.commit()?;
        self.epro_config_view(account, project_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(pairs: &[(&str, Option<i64>)]) -> Responses {
        let mut out: Responses = instrument()
            .items
            .iter()
            .map(|i| (i.id.clone(), Some(0)))
            .collect();
        for (k, v) in pairs {
            out.insert(k.to_string(), *v);
        }
        out
    }

    #[test]
    fn zero_is_an_answer_and_null_is_not() {
        let all_zero = r(&[]);
        assert_eq!(domain_mean(&all_zero, "symptom"), Some(0.0));
        assert_eq!(answered(&all_zero), 19);
        let skipped = r(&[("s4", None)]);
        assert_eq!(domain_mean(&skipped, "symptom"), None);
        assert_eq!(domain_mean(&skipped, "interference"), Some(0.0));
        assert_eq!(display_mean(&skipped), Some(0.0));
        assert_eq!(answered(&skipped), 18);
    }

    #[test]
    fn alert_rule_v1() {
        assert_eq!(alert_level(&r(&[("s2", Some(3))])), "none");
        assert_eq!(alert_level(&r(&[("s2", Some(4))])), "medium");
        assert_eq!(alert_level(&r(&[("s2", Some(7))])), "high");
        // Interference items never alert.
        assert_eq!(alert_level(&r(&[("i1", Some(10))])), "none");
    }

    #[test]
    fn responses_are_strict() {
        assert!(parse_responses(&json!({ "s1": 3, "i6": null })).is_ok());
        assert!(parse_responses(&json!({ "s1": 3.5 })).is_err());
        assert!(parse_responses(&json!({ "s1": -1 })).is_err());
        assert!(parse_responses(&json!({ "s1": "3" })).is_err());
        assert!(parse_responses(&json!({ "s99": 3 })).is_err());
    }

    #[test]
    fn instrument_matches_the_study() {
        let i = instrument();
        assert_eq!(i.items.iter().filter(|x| x.domain == "symptom").count(), 13);
        assert_eq!(
            i.items
                .iter()
                .filter(|x| x.domain == "interference")
                .count(),
            6
        );
        assert_eq!(
            i.visits
                .iter()
                .map(|v| v.label.as_str())
                .collect::<Vec<_>>(),
            ["T0", "T1", "T2"]
        );
        assert_eq!(i.checklist.len(), 11);
        let d = parse_day("2026-11-28").unwrap();
        // 2026-11-28 16:30 UTC is already the 29th in Shanghai.
        assert_eq!(
            study_date(time::macros::datetime!(2026-11-28 16:30 UTC)),
            d + Duration::days(1)
        );
    }

    #[test]
    fn real_enrollment_preconditions() {
        let mut c = EproConfig::default();
        assert!(
            c.missing_preconditions()
                .contains(&"instrument_licensed".to_string())
        );
        c.instrument_licensed = true;
        c.instrument_version = "licensed".into();
        c.consent_version = "v1".into();
        c.ethics_approval_no = "IRB".into();
        for k in &instrument().checklist {
            c.checklist.insert(
                k.clone(),
                ChecklistTick {
                    by: "a".into(),
                    at: "t".into(),
                },
            );
        }
        assert!(c.missing_preconditions().is_empty());
    }
}
