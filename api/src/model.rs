//! Wire types. Mirrored by `miniapp/src/api/types.ts`; the golden test in
//! `tests/flow.rs` writes real responses that the TS contract test checks.

use crate::catalog::FieldDef;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize)]
pub struct AccountView {
    pub id: String,
    pub display_name: String,
    pub theme: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PersonView {
    pub id: String,
    pub relation: String,
    pub name: String,
    pub sex: String,
    pub birth_date: String,
    pub phone: String,
    /// This person's own theme; empty means the account's theme.
    pub theme: String,
}

/// What staff see of a person: no full phone number.
#[derive(Debug, Clone, Serialize)]
pub struct PersonBrief {
    pub id: String,
    pub relation: String,
    pub name: String,
    pub sex: String,
    pub birth_date: String,
    pub phone_masked: String,
    pub theme: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct RoleView {
    pub scope_kind: String,
    pub scope_id: String,
    pub role: String,
    pub org_id: String,
    pub org_name: String,
    pub project_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MeView {
    pub account: AccountView,
    pub self_person: PersonView,
    pub persons: Vec<PersonView>,
    pub roles: Vec<RoleView>,
    pub profile_complete: bool,
    pub missing_fields: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Session {
    pub token: String,
    pub expires_at: String,
    pub me: MeView,
}

#[derive(Debug, Clone, Serialize)]
pub struct OrgView {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub city: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DepartmentView {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PractitionerView {
    pub id: String,
    pub name: String,
    pub title: String,
    pub specialty: String,
    pub department: Option<String>,
    pub role: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProjectView {
    pub id: String,
    pub name: String,
    pub status: String,
    pub template_code: String,
    pub template_name: String,
    pub care_line: String,
    pub org: OrgView,
    pub department: Option<DepartmentView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProjectEntry {
    pub project: ProjectView,
    pub care_team: Vec<PractitionerView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DirectoryView {
    pub org: OrgView,
    pub departments: Vec<DepartmentView>,
    pub projects: Vec<ProjectEntry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShareCard {
    /// Mini-program page path for `onShareAppMessage` (card channel).
    pub path: String,
    /// `scene` for wxacode.getUnlimited (QR channel); at most 32 characters.
    pub scene: String,
    pub title: String,
    pub subtitle: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct InvitationCreated {
    pub id: String,
    pub token: String,
    pub channel: String,
    pub expires_at: String,
    pub max_uses: Option<i64>,
    pub share: ShareCard,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecordView {
    pub id: String,
    pub record_no: String,
    pub status: String,
    pub project_id: String,
    pub person_id: String,
    pub primary_practitioner_id: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct RequestView {
    pub id: String,
    pub status: String,
    pub project: ProjectView,
    pub person: PersonBrief,
    pub intake: Value,
    pub inviter_name: String,
    pub channel: String,
    pub note: String,
    pub created_at: String,
    pub decided_at: Option<String>,
    pub record: Option<RecordView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct InvitationPreview {
    pub channel: String,
    pub valid: bool,
    pub reason: Option<String>,
    pub project: ProjectView,
    pub inviter_name: String,
    pub practitioner: Option<PractitionerView>,
    pub invitee_name: String,
    pub profile_fields: Vec<FieldDef>,
    pub intake: Vec<FieldDef>,
    /// The template's notice in Chinese, or empty.
    pub notice: String,
    /// Present when the caller is signed in: their request or record in this project.
    pub mine: Option<Vec<MineEntry>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MineEntry {
    pub person_id: String,
    pub person_name: String,
    pub request: Option<RequestView>,
    pub record: Option<RecordView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Reading {
    pub code: String,
    pub name: String,
    pub unit: String,
    pub value: f64,
    pub at: String,
    /// in_range | low | high | unrated
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct HealthStatus {
    /// good | watch | unknown
    pub level: String,
    pub headline: String,
    pub readings: Vec<Reading>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CareEntry {
    pub record: RecordView,
    /// What to do next in this project, e.g. the symptom check due today (oncology ePRO).
    pub action: Option<crate::epro::CareAction>,
    /// The next booked visit in this project, if any.
    pub next_appointment: Option<crate::schedule::MyAppt>,
    pub project: ProjectView,
    pub care_team: Vec<PractitionerView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HomeView {
    pub person: PersonView,
    pub persons: Vec<PersonBrief>,
    /// The theme to show: the person's own, else the account's.
    pub theme: String,
    pub profile_complete: bool,
    pub status: HealthStatus,
    pub care: Vec<CareEntry>,
    pub pending: Vec<RequestView>,
    pub is_staff: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ManagedProject {
    pub project: ProjectView,
    pub my_role: String,
    pub can_approve: bool,
    /// Researchers read de-identified data only and never invite.
    pub can_invite: bool,
    pub can_invite_qr: bool,
    pub pending_count: i64,
    pub care_team: Vec<PractitionerView>,
}

// ---- request bodies -------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
pub struct LoginBody {
    pub code: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ProfileBody {
    pub name: String,
    pub sex: String,
    pub birth_date: String,
    pub phone: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PersonBody {
    pub relation: String,
    pub name: String,
    pub sex: String,
    pub birth_date: String,
    #[serde(default)]
    pub phone: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ThemeBody {
    pub theme: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct InviteBody {
    pub channel: String,
    #[serde(default)]
    pub invitee_name: String,
    pub practitioner_id: Option<String>,
    pub max_uses: Option<i64>,
    pub ttl_hours: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AcceptBody {
    pub person_id: Option<String>,
    #[serde(default)]
    pub intake: serde_json::Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct ApproveBody {
    pub practitioner_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct RejectBody {
    #[serde(default)]
    pub reason: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ObservationBody {
    pub code: String,
    pub value: f64,
}
