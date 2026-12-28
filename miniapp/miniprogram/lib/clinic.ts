// 科室工作台 (department workspace) wire types and pure view helpers. Mirrors
// api/src/clinic.rs; the shapes in guards.ts check every response at run time.

import type { PersonView, PractitionerView, ProjectView } from "./types.ts"

export type ApptStatus = "booked" | "arrived" | "done" | "no_show" | "cancelled"
export type ApptSource = "staff" | "patient" | "ai_gap" | "recall"

export interface Labeled { value: string; label: string }

export interface ClinicPatient {
  record_id: string
  record_no: string
  name: string
  sex: PersonView["sex"]
  age: number | null
  phone_masked: string
  primary_practitioner: string | null
  channel: string
  channel_label: string
  recall_consent: boolean
  last_visit: string | null
  next_visit: string | null
  created_at: string
}

export interface PatientList { project: ProjectView; patients: ClinicPatient[] }

export interface ApptView {
  id: string
  record_id: string
  patient_name: string
  record_no: string
  practitioner_id: string | null
  practitioner_name: string | null
  resource_id: string | null
  /** The chair, room or device's current name. */
  resource: string
  service_id: string | null
  starts_at: string
  ends_at: string
  minutes: number
  kind: string
  status: ApptStatus
  source: ApptSource
  note: string
}

export interface Gap { resource_id: string; resource: string; starts_at: string; ends_at: string; minutes: number }
export interface GapSuggestion { record_id: string; patient_name: string; reason: string; resource_id: string; resource: string; starts_at: string; minutes: number; kind: string }

export interface DayView {
  project_id: string
  day: string
  today: string
  resources: import("./booking.ts").ResourceView[]
  /** That day's opening windows; empty when closed. */
  hours: string[][]
  closed: string | null
  appointments: ApptView[]
  gaps: Gap[]
  suggestions: GapSuggestion[]
  counts: Record<ApptStatus, number>
  care_team: PractitionerView[]
}

export interface ConsentView { kind: "recall" | "research" | "reminder"; label: string; granted: boolean; at: string | null }

export interface RecallStatus {
  rule_id: string
  name: string
  kind: string
  interval_days: number
  last_at: string | null
  due_at: string | null
  due: boolean
  contacted_at: string | null
}

export interface ClinicRecord {
  patient: ClinicPatient
  project: ProjectView
  intake: { key: string; label: string; value: string }[]
  consents: ConsentView[]
  appointments: ApptView[]
  recall: RecallStatus[]
  care_team: PractitionerView[]
}

export interface ReportItem { tone: "info" | "action" | "alert"; text: string; link: string }

export interface DailyReport {
  id: string | null
  project_id: string
  day: string
  status: "preview" | "draft" | "signed"
  generator: string
  stats: { booked: number; arrived: number; new_records: number; recall_due: number; gap_slots: number }
  items: ReportItem[]
  week: { day: string; arrived: number }[]
  generated_at: string | null
  signed_by: string | null
  signed_at: string | null
  can_sign: boolean
}

export interface ComplianceCheck { key: string; label: string; passed: boolean; hits: string[] }

export interface ContentView {
  id: string
  practitioner_id: string
  practitioner_name: string
  format: "video_script" | "article" | "post"
  format_label: string
  topic: string
  body: string
  generator: string
  status: "draft" | "signed" | "withdrawn"
  checks: ComplianceCheck[]
  channels: string[]
  scheduled_for: string
  created_at: string
  updated_at: string
  signed_at: string | null
  inquiries: number
  can_sign: boolean
}

export interface ContentBoard { project_id: string; practitioners: PractitionerView[]; formats: Labeled[]; channels: Labeled[]; items: ContentView[] }

export interface RecallRuleView { id: string; name: string; kind: string; interval_days: number; due: number; authorized: number; contacted: number; booked: number }

export interface RecallDue {
  record_id: string
  patient_name: string
  record_no: string
  rule_id: string
  rule_name: string
  last_at: string
  due_at: string
  overdue_days: number
  authorized: boolean
  contacted_at: string | null
}

export interface RecallBoard { project_id: string; rules: RecallRuleView[]; due: RecallDue[]; channels: Labeled[]; delivery: string }
export interface RecallSendResult { queued: number; skipped_unauthorized: number; skipped_contacted: number; preview: string; delivery: string }

export interface Funnel { impressions: number; inquiries: number; bookings: number; arrivals: number; repeat: number }
export interface ChannelRow {
  channel: string
  label: string
  impressions: number
  inquiries: number
  inquiries_counted: boolean
  bookings: number
  arrivals: number
  repeat: number
}
export interface GrowthView { project_id: string; month: string; channels: ChannelRow[]; funnel: Funnel; can_edit: boolean }

// ---- view helpers ---------------------------------------------------------------

export const APPT_STATUS_TEXT: Record<ApptStatus, string> = {
  booked: "已预约", arrived: "已到诊", done: "已完成", no_show: "爽约", cancelled: "已取消",
}

export const APPT_SOURCE_TEXT: Record<ApptSource, string> = {
  staff: "前台", patient: "患者自约", ai_gap: "AI 补位", recall: "回访预约",
}

/** The moves the API accepts from each status (api/src/clinic.rs, clinic_appt_status). */
export function nextStatuses(s: ApptStatus): { to: ApptStatus; label: string }[] {
  switch (s) {
    case "booked": return [{ to: "arrived", label: "签到" }, { to: "no_show", label: "爽约" }, { to: "cancelled", label: "取消" }]
    case "arrived": return [{ to: "done", label: "完成" }, { to: "cancelled", label: "取消" }]
    default: return []
  }
}

export const minutesOf = (hhmm: string): number => {
  const [h = "0", m = "0"] = hhmm.split(":")
  return Number(h) * 60 + Number(m)
}

/** `2026-12-02T10:30` → `10:30`. */
export const clock = (local: string): string => local.slice(11, 16)

export interface Block { top: number; height: number }

/**
 * Place a block on a day column that runs from the first opening hour to the last
 * closing hour; `top` and `height` are fractions of the column (0–1), clamped.
 */
export function place(day: Pick<DayView, "hours">, startsAt: string, minutes: number): Block {
  const open = Math.min(...day.hours.map(h => minutesOf(h[0] ?? "09:00")))
  const close = Math.max(...day.hours.map(h => minutesOf(h[1] ?? "17:00")))
  const span = Math.max(close - open, 1)
  const start = minutesOf(clock(startsAt))
  const a = Math.min(Math.max(start - open, 0), span)
  const b = Math.min(Math.max(start + minutes - open, 0), span)
  return { top: a / span, height: Math.max(b - a, 0) / span }
}

/** Whole-percent conversion rate, or "—" when there is nothing to divide by. */
export function rate(part: number, whole: number): string {
  if (whole <= 0) return "—"
  const r = (part / whole) * 100
  return r >= 10 || r === 0 ? `${Math.round(r)}%` : `${r.toFixed(1)}%`
}

export const FUNNEL_STEPS: { key: keyof Funnel; label: string }[] = [
  { key: "impressions", label: "曝光" },
  { key: "inquiries", label: "咨询 / 建档申请" },
  { key: "bookings", label: "预约" },
  { key: "arrivals", label: "到诊" },
  { key: "repeat", label: "复购到诊" },
]

/** Day ± n, on calendar dates only (no time zone involved). */
export function shiftDay(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number)
  const t = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) + n * 86_400_000)
  return t.toISOString().slice(0, 10)
}

export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number)
  const t = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1 + n, 1))
  return t.toISOString().slice(0, 7)
}

const WEEKDAY = ["日", "一", "二", "三", "四", "五", "六"]
export function weekday(day: string): string {
  const [y, m, d] = day.split("-").map(Number)
  return `周${WEEKDAY[new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).getUTCDay()]}`
}

export const GENERATOR_TEXT: Record<string, string> = {
  template: "按科室数据自动生成（规则模板）",
}
