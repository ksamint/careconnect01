// Scheduling and patient self-booking wire types and pure helpers. Mirrors api/src/schedule.rs;
// guards.ts checks every response at run time.

import type { ApptSource, ApptStatus } from "./clinic.ts"
import type { PractitionerView, ProjectView } from "./types.ts"

export type ResourceKind = "chair" | "room" | "device"

export interface ResourceView { id: string; kind: ResourceKind; kind_label: string; name: string; sort: number; active: boolean }
export interface HoursRow { weekday: number; opens: string; closes: string }
export interface ClosureRow { day: string; reason: string }

export interface ServiceView {
  id: string
  name: string
  minutes: number
  resource_kind: ResourceKind | "none"
  patient_bookable: boolean
  active: boolean
  sort: number
}

export interface BookingRules { slot_minutes: number; lead_minutes: number; horizon_days: number; cancel_minutes: number; max_upcoming: number }

export interface PractitionerHours { practitioner_id: string; name: string; title: string; follows_project: boolean; hours: HoursRow[] }

export interface ScheduleView {
  project_id: string
  today: string
  resources: ResourceView[]
  hours: HoursRow[]
  closures: ClosureRow[]
  services: ServiceView[]
  practitioners: PractitionerHours[]
  resource_kinds: { value: string; label: string }[]
  rules: BookingRules
}

export interface MonthDay {
  day: string
  weekday: number
  closed: string | null
  capacity_minutes: number
  booked_minutes: number
  counts: Record<ApptStatus, number>
}
export interface MonthView { project_id: string; month: string; today: string; days: MonthDay[] }

/** An appointment as the patient sees it. */
export interface MyAppt {
  id: string
  record_id: string
  project_name: string
  place: string
  starts_at: string
  ends_at: string
  minutes: number
  kind: string
  status: ApptStatus
  source: ApptSource
  practitioner_name: string | null
  resource: string
  can_cancel: boolean
}

export interface BookingView {
  record_id: string
  record_no: string
  person_name: string
  project: ProjectView
  services: ServiceView[]
  care_team: PractitionerView[]
  primary_practitioner_id: string | null
  upcoming: MyAppt[]
  past: MyAppt[]
  rules: BookingRules
  reminder: PatientReminder
}

/** 就诊前提醒 (api/src/reminders.rs). */
export interface PatientReminder { plan_text: string; consent: boolean; credits: number }
export interface ReminderSettings { enabled: boolean; day_before_at: string | null; hours_before: number | null }
export type ReminderStatus = "queued" | "sent" | "skipped" | "failed" | "cancelled"
export interface ReminderRow {
  id: string
  appointment_id: string
  record_id: string
  patient_name: string
  starts_at: string
  visit_kind: string
  kind: "day_before" | "hours_before"
  kind_text: string
  due_at: string
  status: ReminderStatus
  status_text: string
  reason: string
  reason_text: string
}
export interface ReminderBoard {
  project_id: string
  settings: ReminderSettings
  plan_text: string
  rows: ReminderRow[]
  counts: Record<Exclude<ReminderStatus, never>, number>
}
export interface Subscription { credits: number }
/** The parts of GET /health the clients use. */
export interface ServerInfo { reminders: { wechat: boolean; template_id: string | null } }

/** Text for the reminder line under a booking: what will happen, or why nothing will. */
export function reminderLine(r: PatientReminder, wechat: boolean): string {
  if (r.plan_text === "不发送就诊前提醒") return "这个科室暂不发送就诊前提醒。"
  if (!r.consent) return "你关闭了就诊前提醒，可以在「隐私与授权」里打开。"
  if (!wechat) return `科室会在${r.plan_text.replace(/提醒$/, "")}提醒；微信消息还没开通，请记好时间。`
  if (r.credits > 0) return `小暖会在${r.plan_text.replace(/提醒$/, "")}通过微信提醒你（还可提醒 ${r.credits} 次）。`
  return `预约时点「允许」，小暖就会在${r.plan_text.replace(/提醒$/, "")}通过微信提醒你。`
}

export interface SlotDay { day: string; weekday: number; weekday_text: string; closed: string | null; slots: string[] }
export interface SlotsView { record_id: string; service: ServiceView; practitioner_id: string | null; days: SlotDay[] }

export const WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"] as const

/** "2026-12-04T09:00" → "12月4日 周五 09:00" */
export function whenText(startsAt: string): string {
  const [d = "", t = ""] = startsAt.split("T")
  const [y, m, day] = d.split("-").map(Number)
  if (!y || !m || !day) return startsAt
  const w = new Date(Date.UTC(y, m - 1, day)).getUTCDay()
  return `${m}月${day}日 ${WEEKDAYS[(w + 6) % 7]} ${t.slice(0, 5)}`
}

/** Days until a visit, relative to today ("今天", "明天", "3 天后"). */
export function daysAway(startsAt: string, today: string): string {
  const a = Date.parse(`${startsAt.slice(0, 10)}T00:00:00Z`)
  const b = Date.parse(`${today}T00:00:00Z`)
  const n = Math.round((a - b) / 86_400_000)
  if (Number.isNaN(n)) return ""
  return n <= 0 ? "今天" : n === 1 ? "明天" : n === 2 ? "后天" : `${n} 天后`
}

/** Group a day's free times into 上午 / 下午 / 晚上 for display. */
export function partsOfDay(slots: string[]): { label: string; slots: string[] }[] {
  const parts = [
    { label: "上午", slots: slots.filter(s => s < "12:00") },
    { label: "下午", slots: slots.filter(s => s >= "12:00" && s < "18:00") },
    { label: "晚上", slots: slots.filter(s => s >= "18:00") },
  ]
  return parts.filter(p => p.slots.length > 0)
}

/** Weekly hours as one line per weekday, e.g. "周一 09:00–12:00 · 13:30–18:00". */
export function hoursLines(rows: HoursRow[]): { weekday: number; label: string; text: string }[] {
  return WEEKDAYS.map((label, i) => {
    const w = i + 1
    const day = rows.filter(r => r.weekday === w).sort((a, b) => a.opens.localeCompare(b.opens))
    return { weekday: w, label, text: day.length ? day.map(r => `${r.opens}–${r.closes}`).join(" · ") : "休息" }
  })
}

/** Parse "09:00-12:00, 14:00-17:00" (also with – or ～) into windows; null when malformed. */
export function parseWindows(text: string, weekday: number): HoursRow[] | null {
  const t = text.trim()
  if (t === "" || t === "休息") return []
  const out: HoursRow[] = []
  for (const part of t.split(/[,，、;；·\s]+/).filter(Boolean)) {
    const m = /^(\d{1,2}):(\d{2})\s*[-–~～至]\s*(\d{1,2}):(\d{2})$/.exec(part)
    if (!m) return null
    const pad = (h: string, mm: string) => `${h.padStart(2, "0")}:${mm}`
    out.push({ weekday, opens: pad(m[1]!, m[2]!), closes: pad(m[3]!, m[4]!) })
  }
  return out
}

/** How full a day is, 0–1, for the month calendar's heat. */
export function load(d: MonthDay): number {
  return d.capacity_minutes > 0 ? Math.min(1, d.booked_minutes / d.capacity_minutes) : 0
}
