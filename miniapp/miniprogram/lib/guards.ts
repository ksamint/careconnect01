// Runtime shape checks for API responses. Small on purpose: a response that
// does not match is a contract break, reported with the path that failed.

type Shape =
  | "string"
  | "number"
  | "boolean"
  | "any"
  | { enum: readonly string[] }
  | { nullable: Shape }
  | { optional: Shape }
  | { array: Shape }
  | { record: Shape }
  | { [key: string]: Shape }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)

export class ContractError extends Error {}

export function check(value: unknown, shape: Shape, path = "$"): void {
  const fail = (want: string): never => {
    throw new ContractError(`${path}: expected ${want}, got ${JSON.stringify(value)?.slice(0, 80)}`)
  }
  if (shape === "any") return
  if (shape === "string" || shape === "number" || shape === "boolean") {
    if (typeof value !== shape) fail(shape)
    return
  }
  if ("enum" in shape && Array.isArray(shape.enum)) {
    if (typeof value !== "string" || !shape.enum.includes(value)) fail(`one of ${shape.enum.join("|")}`)
    return
  }
  if ("nullable" in shape && Object.keys(shape).length === 1) {
    if (value !== null) check(value, shape.nullable as Shape, path)
    return
  }
  if ("optional" in shape && Object.keys(shape).length === 1) {
    if (value !== undefined) check(value, shape.optional as Shape, path)
    return
  }
  if ("array" in shape && Object.keys(shape).length === 1) {
    if (!Array.isArray(value)) fail("array")
    ;(value as unknown[]).forEach((v, i) => check(v, shape.array as Shape, `${path}[${i}]`))
    return
  }
  if ("record" in shape && Object.keys(shape).length === 1) {
    if (!isObj(value)) fail("object")
    for (const [k, v] of Object.entries(value as object)) check(v, shape.record as Shape, `${path}.${k}`)
    return
  }
  if (!isObj(value)) fail("object")
  const obj = value as Record<string, unknown>
  const fields = shape as Record<string, Shape>
  for (const [k, s] of Object.entries(fields)) check(obj[k], s, `${path}.${k}`)
  for (const k of Object.keys(obj)) if (!(k in fields)) throw new ContractError(`${path}.${k}: field not in the TS contract`)
}

const I18N: Shape = { record: "string" }
const ORG_KIND = { enum: ["hospital", "clinic", "school", "company"] } as const
const THEME = { enum: ["companion", "atelier", "bloom", "almanac", "peach", "sky", "honey", "dawn"] } as const
const PERSON_THEME = { enum: ["", ...THEME.enum] } as const
const CARE_LINE = { enum: ["dental", "general", "oncology_epro", "ivf", "tcm", "mental", "neuro"] } as const
const RELATION = { enum: ["self", "child", "parent", "spouse", "other"] } as const
const SEX = { enum: ["", "female", "male"] } as const
const CHANNEL = { enum: ["qr", "card"] } as const
const ROLE = { enum: ["org_admin", "project_admin", "staff", "researcher"] } as const

const FIELD: Shape = {
  key: "string",
  label: I18N,
  kind: { enum: ["text", "select", "date", "phone", "bool"] },
  required: "boolean",
  options: { optional: { array: { value: "string", label: I18N } } },
}

export const S = {
  templates: {
    version: "string",
    org_kinds: { array: { id: ORG_KIND, names: I18N } },
    profile_fields: { array: FIELD },
    templates: {
      array: {
        code: "string", names: I18N, care_line: CARE_LINE, org_kinds: { array: ORG_KIND },
        department_hint: I18N, staff_roles: { array: "string" }, intake: { array: FIELD }, notice: { optional: I18N },
      },
    },
  },
  person: { id: "string", relation: RELATION, name: "string", sex: SEX, birth_date: "string", phone: "string", theme: PERSON_THEME },
  brief: { id: "string", relation: RELATION, name: "string", sex: SEX, birth_date: "string", phone_masked: "string", theme: PERSON_THEME },
  account: { id: "string", display_name: "string", theme: THEME },
  org: { id: "string", kind: ORG_KIND, name: "string", city: "string" },
  practitioner: { id: "string", name: "string", title: "string", specialty: "string", department: { nullable: "string" }, role: "string" },
  record: {
    id: "string", record_no: "string", status: { enum: ["active", "closed"] }, project_id: "string",
    person_id: "string", primary_practitioner_id: { nullable: "string" }, created_at: "string",
  },
} satisfies Record<string, Shape>

const PROJECT: Shape = {
  id: "string", name: "string", status: { enum: ["active", "paused", "closed"] }, template_code: "string",
  template_name: "string", care_line: CARE_LINE, org: S.org, department: { nullable: { id: "string", name: "string" } },
}

const REQUEST: Shape = {
  id: "string", status: { enum: ["pending", "approved", "rejected", "withdrawn"] }, project: PROJECT, person: S.brief,
  intake: { record: "string" }, inviter_name: "string", channel: CHANNEL, note: "string", created_at: "string",
  decided_at: { nullable: "string" }, record: { nullable: S.record },
}

const ME: Shape = {
  account: S.account, self_person: S.person, persons: { array: S.person },
  roles: {
    array: {
      scope_kind: { enum: ["org", "project"] }, scope_id: "string", role: ROLE,
      org_id: "string", org_name: "string", project_name: { nullable: "string" },
    },
  },
  profile_complete: "boolean", missing_fields: { array: "string" },
}

// ---- oncology ePRO -----------------------------------------------------------
const VISIT_STATUS = { enum: ["done", "missed", "due", "overdue", "upcoming"] } as const
const ALERT = { enum: ["none", "medium", "high"] } as const
const RESPONSES: Shape = { record: { nullable: "number" } }
const CARE_ACTION: Shape = { kind: { enum: ["epro"] }, label: "string", status: { enum: [...VISIT_STATUS.enum, "waiting"] }, path: "string" }
const DUE: Shape = { cycle_no: "number", visit_label: "string", status: VISIT_STATUS, scheduled: "string", window_to: "string", draft_key: "string" }
const SUB_BRIEF = {
  id: "string", cycle_no: "number", visit_label: "string", completed_at: "string", mode: { enum: ["electronic", "paper", "phone"] },
  filler: { enum: ["self", "proxy"] }, alert: ALERT, symptom_mean: { nullable: "number" }, interference_mean: { nullable: "number" },
  display_mean: { nullable: "number" }, answered: "number", day_offset: "number", in_window: "boolean", revised: "boolean", verified: "boolean",
} satisfies Record<string, Shape>
const DIARY: Shape = {
  record_id: "string", record_no: "string", project_id: "string", project_name: "string", person_name: "string", code: "string",
  synthetic: "boolean", status: { enum: ["active", "withdrawn"] }, today: "string", instrument_version: "string",
  pending: { nullable: DUE }, next: { nullable: DUE }, notice: "string", can_submit: "boolean",
  cycles: {
    array: {
      cycle_no: "number", infusion_date: "string",
      visits: { array: { label: "string", scheduled: "string", window_from: "string", window_to: "string", status: VISIT_STATUS, contacts: "number", submission: { nullable: SUB_BRIEF } } },
    },
  },
}
const ACTION_TYPE = { enum: ["teleConsult", "pathwayUpdate", "medicationAdjust", "adviceOnly"] } as const
const ACTION: Shape = { id: "string", type: ACTION_TYPE, notes: "string", follow_up: "boolean", at: "string", by: "string" }
const CONTACT: Shape = { id: "string", cycle_no: "number", visit_label: "string", channel: { enum: ["push_am", "push_pm", "phone"] }, reached: "boolean", note: "string", at: "string", by: "string" }
const MISSED: Shape = { id: "string", cycle_no: "number", visit_label: "string", reason: "string", at: "string", by: "string" }
const I18N_LIST: Shape = { record: { array: "string" } }
const CONFIG: Shape = {
  project_id: "string", checklist_keys: { array: "string" }, missing_preconditions: { array: "string" }, can_edit: "boolean",
  config: {
    study_code: "string", instrument_version: "string", instrument_language: "string", instrument_licensed: "boolean",
    alert_rule_version: "string", consent_version: "string", ethics_approval_no: "string", ethics_approval_date: "string",
    checklist: { record: { by: "string", at: "string" } }, real_enrollment_enabled: "boolean",
    real_enrollment_changed_by: "string", real_enrollment_changed_at: "string",
  },
}

export const EPRO_SHAPES = {
  instrument: {
    id: "string", version: "string", note: "string", timezone_offset_hours: "number", scale: { min: "number", max: "number" },
    items: { array: { id: "string", order: "number", domain: { enum: ["symptom", "interference"] }, label: I18N } },
    prompts: { record: I18N }, anchors: { record: I18N_LIST },
    visits: { array: { label: "string", target_day: "number", window_from: "number", window_to: "number" } },
    alert_rule: { version: "string", high: "number", medium: "number", domain: "string" },
    max_contacts_before_missing: "number", checklist: { array: "string" },
    crf: { demographics: { array: "string" }, clinical: { array: "string" }, outcome: { array: "string" } },
  } as Shape,
  diary: DIARY,
  submit: { submission: SUB_BRIEF, duplicate: "boolean", safety: { nullable: "string" } } as Shape,
  draft: { nullable: { key: "string", data: "any", updated_at: "string" } } as Shape,
  cohort: {
    project_id: "string", project_name: "string", my_role: ROLE, deidentified: "boolean", today: "string", real_enrollment_enabled: "boolean",
    rows: {
      array: {
        record_id: "string", code: "string", synthetic: "boolean", status: { enum: ["active", "withdrawn"] }, name: { nullable: "string" },
        alias: { nullable: "string" }, record_no: { nullable: "string" }, cycles: "number", submissions: "number",
        latest_alert: { nullable: ALERT }, latest_completed_at: { nullable: "string" }, open_alerts: "number", pending: { nullable: DUE }, overdue: "number",
      },
    },
    hidden: { array: { record_id: "string", code: "string", hidden_at: "string", hidden_reason: "string" } },
  } as Shape,
  detail: {
    diary: DIARY, my_role: { enum: ["admin", "staff"] }, alias: "string", consent_version: "string", consent_at: "string",
    withdrawn_at: { nullable: "string" }, withdraw_reason: "string", demographics: { record: "string" }, clinical: { record: "string" },
    sus_score: "string", completeness: { demographics: "number", clinical: "number" },
    cycles: { array: { cycle_no: "number", infusion_date: "string", outcome: { record: "string" }, rdi: { nullable: "number" } } },
    submissions: {
      array: {
        ...SUB_BRIEF, responses: RESPONSES, original: RESPONSES, entered_by: "string", entered_at: "string", duration_sec: { nullable: "number" },
        instrument_version: "string", instrument_language: "string", alert_rule_version: "string",
        revisions: { array: { id: "string", responses: RESPONSES, reason: "string", edited_by: "string", edited_at: "string" } },
        verification: { nullable: { by: "string", at: "string" } }, actions: { array: ACTION },
      },
    },
    contacts: { array: CONTACT }, missed: { array: MISSED },
  } as Shape,
  contact: CONTACT,
  missed: MISSED,
  action: ACTION,
  revise: { revision_id: "string", changes: { array: { item: "string", from: { nullable: "number" }, to: { nullable: "number" } } } } as Shape,
  verify: { verified: "boolean", mismatches: { array: "string" } } as Shape,
  config: CONFIG,
  hidden: { record_id: "string", hidden: "boolean" } as Shape,
  export: { project_id: "string", study_code: "string", generated_at: "string", columns: { array: "string" }, rows: { array: { array: "any" } } } as Shape,
}

// ---- 科室工作台 (department workspace) -----------------------------------------
const APPT_STATUS = { enum: ["booked", "arrived", "done", "no_show", "cancelled"] } as const
const APPT: Shape = {
  id: "string", record_id: "string", patient_name: "string", record_no: "string", practitioner_id: { nullable: "string" },
  practitioner_name: { nullable: "string" }, resource_id: { nullable: "string" }, resource: "string", service_id: { nullable: "string" }, starts_at: "string", ends_at: "string", minutes: "number", kind: "string",
  status: APPT_STATUS, source: { enum: ["staff", "patient", "ai_gap", "recall"] }, note: "string",
}
const RESOURCE: Shape = { id: "string", kind: { enum: ["chair", "room", "device"] }, kind_label: "string", name: "string", sort: "number", active: "boolean" }
const SERVICE: Shape = {
  id: "string", name: "string", minutes: "number", resource_kind: { enum: ["chair", "room", "device", "none"] },
  patient_bookable: "boolean", active: "boolean", sort: "number",
}
const HOURS: Shape = { weekday: "number", opens: "string", closes: "string" }
const RULES: Shape = { slot_minutes: "number", lead_minutes: "number", horizon_days: "number", cancel_minutes: "number", max_upcoming: "number" }
const DAY_COUNTS: Shape = { booked: "number", arrived: "number", done: "number", no_show: "number", cancelled: "number" }
const MY_APPT: Shape = {
  id: "string", record_id: "string", project_name: "string", place: "string", starts_at: "string", ends_at: "string", minutes: "number",
  kind: "string", status: APPT_STATUS, source: { enum: ["staff", "patient", "ai_gap", "recall"] }, practitioner_name: { nullable: "string" },
  resource: "string", can_cancel: "boolean",
}
const CLINIC_PATIENT: Shape = {
  record_id: "string", record_no: "string", name: "string", sex: SEX, age: { nullable: "number" }, phone_masked: "string",
  primary_practitioner: { nullable: "string" }, channel: "string", channel_label: "string", recall_consent: "boolean",
  last_visit: { nullable: "string" }, next_visit: { nullable: "string" }, created_at: "string",
}
const LABELED: Shape = { value: "string", label: "string" }
const CONSENT: Shape = { kind: { enum: ["recall", "research", "reminder"] }, label: "string", granted: "boolean", at: { nullable: "string" } }
const CHECK: Shape = { key: "string", label: "string", passed: "boolean", hits: { array: "string" } }
const CONTENT: Shape = {
  id: "string", practitioner_id: "string", practitioner_name: "string", format: { enum: ["video_script", "article", "post"] },
  format_label: "string", topic: "string", body: "string", generator: "string", status: { enum: ["draft", "signed", "withdrawn"] },
  checks: { array: CHECK }, channels: { array: "string" }, scheduled_for: "string", created_at: "string", updated_at: "string",
  signed_at: { nullable: "string" }, inquiries: "number", can_sign: "boolean",
}
const GROWTH: Shape = {
  project_id: "string", month: "string", can_edit: "boolean",
  funnel: { impressions: "number", inquiries: "number", bookings: "number", arrivals: "number", repeat: "number" },
  channels: {
    array: {
      channel: "string", label: "string", impressions: "number", inquiries: "number", inquiries_counted: "boolean",
      bookings: "number", arrivals: "number", repeat: "number",
    },
  },
}

export const CLINIC_SHAPES = {
  clinicPatients: { project: PROJECT, patients: { array: CLINIC_PATIENT } } as Shape,
  clinicRecord: {
    patient: CLINIC_PATIENT, project: PROJECT, intake: { array: { key: "string", label: "string", value: "string" } },
    consents: { array: CONSENT }, appointments: { array: APPT }, care_team: { array: S.practitioner },
    recall: {
      array: {
        rule_id: "string", name: "string", kind: "string", interval_days: "number", last_at: { nullable: "string" },
        due_at: { nullable: "string" }, due: "boolean", contacted_at: { nullable: "string" },
      },
    },
  } as Shape,
  clinicConsents: { array: CONSENT } as Shape,
  clinicDay: {
    project_id: "string", day: "string", today: "string", resources: { array: RESOURCE }, hours: { array: { array: "string" } },
    closed: { nullable: "string" },
    appointments: { array: APPT }, care_team: { array: S.practitioner },
    gaps: { array: { resource_id: "string", resource: "string", starts_at: "string", ends_at: "string", minutes: "number" } },
    suggestions: {
      array: {
        record_id: "string", patient_name: "string", reason: "string", resource_id: "string", resource: "string", starts_at: "string",
        minutes: "number", kind: "string",
      },
    },
    counts: { booked: "number", arrived: "number", done: "number", no_show: "number", cancelled: "number" },
  } as Shape,
  clinicAppt: APPT,
  clinicReport: {
    id: { nullable: "string" }, project_id: "string", day: "string", status: { enum: ["preview", "draft", "signed"] }, generator: "string",
    stats: { booked: "number", arrived: "number", new_records: "number", recall_due: "number", gap_slots: "number" },
    items: { array: { tone: { enum: ["info", "action", "alert"] }, text: "string", link: "string" } },
    week: { array: { day: "string", arrived: "number" } },
    generated_at: { nullable: "string" }, signed_by: { nullable: "string" }, signed_at: { nullable: "string" }, can_sign: "boolean",
  } as Shape,
  clinicContentBoard: {
    project_id: "string", practitioners: { array: S.practitioner }, formats: { array: LABELED }, channels: { array: LABELED },
    items: { array: CONTENT },
  } as Shape,
  clinicContent: CONTENT,
  clinicRecall: {
    project_id: "string", channels: { array: LABELED }, delivery: "string",
    rules: {
      array: {
        id: "string", name: "string", kind: "string", interval_days: "number", due: "number", authorized: "number",
        contacted: "number", booked: "number",
      },
    },
    due: {
      array: {
        record_id: "string", patient_name: "string", record_no: "string", rule_id: "string", rule_name: "string", last_at: "string",
        due_at: "string", overdue_days: "number", authorized: "boolean", contacted_at: { nullable: "string" },
      },
    },
  } as Shape,
  clinicRecallSend: {
    queued: "number", skipped_unauthorized: "number", skipped_contacted: "number", preview: "string", delivery: "string",
  } as Shape,
  clinicGrowth: GROWTH,
  schedule: {
    project_id: "string", today: "string", resources: { array: RESOURCE }, hours: { array: HOURS },
    closures: { array: { day: "string", reason: "string" } }, services: { array: SERVICE },
    practitioners: { array: { practitioner_id: "string", name: "string", title: "string", follows_project: "boolean", hours: { array: HOURS } } },
    resource_kinds: { array: LABELED }, rules: RULES,
  } as Shape,
  calendar: {
    project_id: "string", month: "string", today: "string",
    days: { array: { day: "string", weekday: "number", closed: { nullable: "string" }, capacity_minutes: "number", booked_minutes: "number", counts: DAY_COUNTS } },
  } as Shape,
  booking: {
    record_id: "string", record_no: "string", person_name: "string", project: PROJECT, services: { array: SERVICE },
    care_team: { array: S.practitioner }, primary_practitioner_id: { nullable: "string" }, upcoming: { array: MY_APPT }, past: { array: MY_APPT },
    rules: RULES,
    reminder: { plan_text: "string", consent: "boolean", credits: "number" },
  } as Shape,
  reminderBoard: {
    project_id: "string",
    settings: { enabled: "boolean", day_before_at: { nullable: "string" }, hours_before: { nullable: "number" } },
    plan_text: "string",
    rows: {
      array: {
        id: "string", appointment_id: "string", record_id: "string", patient_name: "string", starts_at: "string", visit_kind: "string",
        kind: { enum: ["day_before", "hours_before"] }, kind_text: "string", due_at: "string",
        status: { enum: ["queued", "sent", "skipped", "failed", "cancelled"] }, status_text: "string", reason: "string", reason_text: "string",
      },
    },
    counts: { queued: "number", sent: "number", skipped: "number", failed: "number", cancelled: "number" },
  } as Shape,
  subscription: { credits: "number" } as Shape,
  slots: {
    record_id: "string", service: SERVICE, practitioner_id: { nullable: "string" },
    days: { array: { day: "string", weekday: "number", weekday_text: "string", closed: { nullable: "string" }, slots: { array: "string" } } },
  } as Shape,
  myAppt: MY_APPT,
}

const READING: Shape = { code: "string", name: "string", unit: "string", value: "number", at: "string", status: { enum: ["in_range", "low", "high", "unrated"] } }

export const SHAPES = {
  templates: S.templates as Shape,
  session: { token: "string", expires_at: "string", me: ME } as Shape,
  me: ME,
  account: S.account as Shape,
  person: S.person as Shape,
  reading: READING,
  request: REQUEST,
  requests: { array: REQUEST } as Shape,
  directory: { org: S.org, departments: { array: { id: "string", name: "string" } }, projects: { array: { project: PROJECT, care_team: { array: S.practitioner } } } } as Shape,
  invitation: {
    id: "string", token: "string", channel: CHANNEL, expires_at: "string", max_uses: { nullable: "number" },
    share: { path: "string", scene: "string", title: "string", subtitle: "string" },
  } as Shape,
  preview: {
    channel: CHANNEL, valid: "boolean", reason: { nullable: "string" }, project: PROJECT, inviter_name: "string",
    practitioner: { nullable: S.practitioner }, invitee_name: "string", profile_fields: { array: FIELD }, intake: { array: FIELD }, notice: "string",
    mine: { nullable: { array: { person_id: "string", person_name: "string", request: { nullable: REQUEST }, record: { nullable: S.record } } } },
  } as Shape,
  home: {
    person: S.person, persons: { array: S.brief }, theme: THEME, profile_complete: "boolean",
    status: { level: { enum: ["good", "watch", "unknown"] }, headline: "string", readings: { array: READING } },
    care: {
      array: { record: S.record, action: { nullable: CARE_ACTION }, next_appointment: { nullable: MY_APPT }, project: PROJECT, care_team: { array: S.practitioner } },
    },
    pending: { array: REQUEST }, is_staff: "boolean",
  } as Shape,
  managed: {
    array: {
      project: PROJECT, my_role: ROLE, can_approve: "boolean",
      can_invite: "boolean", can_invite_qr: "boolean", pending_count: "number", care_team: { array: S.practitioner },
    },
  } as Shape,
  ok: { ok: "boolean" } as Shape,
  ticket: { id: "string", secret: "string", qr: "string", expires_at: "string", poll_ms: "number" } as Shape,
  ticketPoll: {
    status: { enum: ["waiting", "scanned", "approved", "denied", "expired", "used"] },
    session: { nullable: { token: "string", expires_at: "string", me: ME } },
  } as Shape,
  ticketView: {
    id: "string", status: { enum: ["scanned", "approved", "denied"] }, device: "string", created_at: "string", expires_at: "string",
  } as Shape,
  health: "any" as Shape,
  error: { error: { code: "string", message: "string" } } as Shape,
  ...EPRO_SHAPES,
  ...CLINIC_SHAPES,
}

export type ShapeName = keyof typeof SHAPES
