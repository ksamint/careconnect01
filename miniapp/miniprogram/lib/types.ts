// Wire types of the Rust API (`api/src/model.rs`). `test/contract.test.ts`
// replays `api/tests/golden/flow.json` through `guards.ts` to keep them in step.

import type { CareAction } from "./epro"

export type I18n = Record<string, string>
export type OrgKind = "hospital" | "clinic" | "school" | "company"
/** Portal persona themes, then the warm companion themes of design B. */
export type Theme = "companion" | "atelier" | "bloom" | "almanac" | "peach" | "sky" | "honey" | "dawn"
export type CareLine = "dental" | "general" | "oncology_epro" | "ivf" | "tcm" | "mental" | "neuro"
export type Relation = "self" | "child" | "parent" | "spouse" | "other"
export type Role = "org_admin" | "project_admin" | "staff" | "researcher"
export type RequestStatus = "pending" | "approved" | "rejected" | "withdrawn"
export type Channel = "qr" | "card"
export type ReadingStatus = "in_range" | "low" | "high" | "unrated"
export type HealthLevel = "good" | "watch" | "unknown"

export interface FieldDef {
  key: string
  label: I18n
  kind: "text" | "select" | "date" | "phone" | "bool"
  required: boolean
  options?: { value: string; label: I18n }[]
}

export interface Template {
  code: string
  names: I18n
  care_line: CareLine
  org_kinds: OrgKind[]
  department_hint: I18n
  staff_roles: string[]
  intake: FieldDef[]
  notice?: I18n
}

export interface Templates {
  version: string
  org_kinds: { id: OrgKind; names: I18n }[]
  profile_fields: FieldDef[]
  templates: Template[]
}

export interface AccountView { id: string; display_name: string; theme: Theme }
export interface PersonView { id: string; relation: Relation; name: string; sex: "" | "female" | "male"; birth_date: string; phone: string; theme: Theme | "" }
export interface PersonBrief { id: string; relation: Relation; name: string; sex: "" | "female" | "male"; birth_date: string; phone_masked: string; theme: Theme | "" }
export interface RoleView { scope_kind: "org" | "project"; scope_id: string; role: Role; org_id: string; org_name: string; project_name: string | null }

export interface MeView {
  account: AccountView
  self_person: PersonView
  persons: PersonView[]
  roles: RoleView[]
  profile_complete: boolean
  missing_fields: string[]
}

export interface Session { token: string; expires_at: string; me: MeView }

export interface OrgView { id: string; kind: OrgKind; name: string; city: string }
export interface DepartmentView { id: string; name: string }
export interface PractitionerView { id: string; name: string; title: string; specialty: string; department: string | null; role: string }

export interface ProjectView {
  id: string
  name: string
  status: "active" | "paused" | "closed"
  template_code: string
  template_name: string
  care_line: CareLine
  org: OrgView
  department: DepartmentView | null
}

export interface ProjectEntry { project: ProjectView; care_team: PractitionerView[] }
export interface DirectoryView { org: OrgView; departments: DepartmentView[]; projects: ProjectEntry[] }
export interface ShareCard { path: string; scene: string; title: string; subtitle: string }

export interface InvitationCreated {
  id: string
  token: string
  channel: Channel
  expires_at: string
  max_uses: number | null
  share: ShareCard
}

export interface RecordView {
  id: string
  record_no: string
  status: "active" | "closed"
  project_id: string
  person_id: string
  primary_practitioner_id: string | null
  created_at: string
}

export interface RequestView {
  id: string
  status: RequestStatus
  project: ProjectView
  person: PersonBrief
  intake: Record<string, string>
  inviter_name: string
  channel: Channel
  note: string
  created_at: string
  decided_at: string | null
  record: RecordView | null
}

export interface MineEntry { person_id: string; person_name: string; request: RequestView | null; record: RecordView | null }

export interface InvitationPreview {
  channel: Channel
  valid: boolean
  reason: string | null
  project: ProjectView
  inviter_name: string
  practitioner: PractitionerView | null
  invitee_name: string
  profile_fields: FieldDef[]
  intake: FieldDef[]
  notice: string
  mine: MineEntry[] | null
}

export interface Reading { code: string; name: string; unit: string; value: number; at: string; status: ReadingStatus }
export interface HealthStatus { level: HealthLevel; headline: string; readings: Reading[] }
export interface CareEntry {
  record: RecordView
  action: CareAction | null
  next_appointment: import("./booking.ts").MyAppt | null
  project: ProjectView
  care_team: PractitionerView[]
}

export interface HomeView {
  person: PersonView
  persons: PersonBrief[]
  theme: Theme
  profile_complete: boolean
  status: HealthStatus
  care: CareEntry[]
  pending: RequestView[]
  is_staff: boolean
}

export interface ManagedProject {
  project: ProjectView
  my_role: Role
  can_approve: boolean
  can_invite: boolean
  can_invite_qr: boolean
  pending_count: number
  care_team: PractitionerView[]
}

export interface ApiErrorBody { error: { code: string; message: string } }

// ---- web sign-in (scan the browser's QR code with the mini-program) -------------
export type TicketStatus = "waiting" | "scanned" | "approved" | "denied" | "expired" | "used"
export interface LoginTicket { id: string; secret: string; qr: string; expires_at: string; poll_ms: number }
export interface TicketPoll { status: TicketStatus; session: Session | null }
export interface TicketView { id: string; status: "scanned" | "approved" | "denied"; device: string; created_at: string; expires_at: string }
