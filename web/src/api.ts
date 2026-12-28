// Same-origin API client. Every response is checked against the shared TS contract
// (miniapp/miniprogram/lib/guards.ts), the same shapes the mini-program uses.

import { SHAPES, check } from "../../miniapp/miniprogram/lib/guards.ts"
import type { BookingView, ClosureRow, HoursRow, MonthView, MyAppt, ReminderBoard, ReminderSettings, ScheduleView, ServerInfo, SlotsView } from "../../miniapp/miniprogram/lib/booking.ts"
import type { ShapeName } from "../../miniapp/miniprogram/lib/guards.ts"
import type {
  AccountView, HomeView, InvitationCreated, LoginTicket, ManagedProject, MeView, RequestView, Session, Templates, Theme, TicketPoll,
} from "../../miniapp/miniprogram/lib/types.ts"
import type { Cohort, ConfigView, Instrument, ParticipantDetail } from "../../miniapp/miniprogram/lib/epro.ts"
import type {
  ApptStatus, ApptView, ClinicRecord, ContentBoard, ContentView, DailyReport, DayView, GrowthView, PatientList, RecallBoard, RecallSendResult,
} from "../../miniapp/miniprogram/lib/clinic.ts"

const KEY = "careconnect:web-session"

export class ApiFailure extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

interface Stored { token: string; expires_at: string }

export function session(): Stored | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Stored | null
    if (s && Date.parse(s.expires_at) > Date.now()) return s
  } catch {
    /* fall through */
  }
  sessionStorage.removeItem(KEY)
  return null
}

export function keep(s: Session): void {
  sessionStorage.setItem(KEY, JSON.stringify({ token: s.token, expires_at: s.expires_at }))
}

export function forget(): void {
  sessionStorage.removeItem(KEY)
}

type Method = "GET" | "POST" | "PUT" | "DELETE"

async function request<T>(method: Method, path: string, shape: ShapeName, body?: object): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" }
  const s = session()
  if (s) headers.Authorization = `Bearer ${s.token}`
  if (body) headers["Content-Type"] = "application/json"
  let res: Response
  try {
    res = await fetch(`/api/v1${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) })
  } catch {
    throw new ApiFailure(0, "network", "网络连接失败，请重试")
  }
  const json = (await res.json().catch(() => null)) as { data?: unknown; error?: { code: string; message: string } } | null
  if (res.ok && json && "data" in json) {
    try {
      check(json.data, SHAPES[shape], shape)
    } catch (e) {
      console.error("API contract", e)
      throw new ApiFailure(res.status, "contract", "网页版本与服务不一致，请刷新页面")
    }
    return json.data as T
  }
  if (res.status === 401) forget()
  throw new ApiFailure(res.status, json?.error?.code ?? "http", json?.error?.message ?? "服务暂时不可用，请重试")
}

const q = encodeURIComponent

export interface Health { auth: { wechat: boolean; dev: boolean; scan: boolean; password: boolean } }

let templatesCache: Promise<Templates> | null = null
let instrumentCache: Promise<Instrument> | null = null

export const api = {
  health: () => request<Health>("GET", "/health", "health"),
  templates: () => (templatesCache ??= request<Templates>("GET", "/templates", "templates")),
  instrument: () => (instrumentCache ??= request<Instrument>("GET", "/epro/instrument", "instrument")),

  // sign-in
  ticket: () => request<LoginTicket>("POST", "/auth/tickets", "ticket"),
  poll: (id: string, secret: string) => request<TicketPoll>("POST", `/auth/tickets/${q(id)}/poll`, "ticketPoll", { secret }),
  password: (username: string, password: string) => request<Session>("POST", "/auth/password", "session", { username, password }),
  changePassword: (current: string, next: string) => request<unknown>("PUT", "/auth/password", "ok", { current, new: next }),
  dev: (code: string) => request<Session>("POST", "/auth/dev", "session", { code }),
  logout: () => request<unknown>("POST", "/auth/logout", "ok").finally(forget),

  // self
  me: () => request<MeView>("GET", "/me", "me"),
  home: (person: string | null) => request<HomeView>("GET", person ? `/home?person_id=${q(person)}` : "/home", "home"),
  setTheme: (theme: Theme) => request<AccountView>("PUT", "/me/theme", "account", { theme }),

  // staff
  projects: () => request<ManagedProject[]>("GET", "/staff/projects", "managed"),
  queue: (status = "pending") => request<RequestView[]>("GET", `/staff/requests?status=${q(status)}`, "requests"),
  approve: (id: string, practitioner?: string) =>
    request<RequestView>("POST", `/requests/${q(id)}/approve`, "request", practitioner ? { practitioner_id: practitioner } : {}),
  reject: (id: string, reason: string) => request<RequestView>("POST", `/requests/${q(id)}/reject`, "request", { reason }),
  invite: (project: string, body: { channel: "card" | "qr"; invitee_name?: string; practitioner_id?: string }) =>
    request<InvitationCreated>("POST", `/projects/${q(project)}/invitations`, "invitation", body),
  revoke: (id: string) => request<unknown>("DELETE", `/invitations/${q(id)}`, "ok"),

  // oncology ePRO
  cohort: (project: string) => request<Cohort>("GET", `/epro/projects/${q(project)}/cohort`, "cohort"),
  detail: (record: string) => request<ParticipantDetail>("GET", `/epro/records/${q(record)}`, "detail"),
  config: (project: string) => request<ConfigView>("GET", `/epro/projects/${q(project)}/config`, "config"),
  updateConfig: (project: string, body: Record<string, string | boolean>) =>
    request<ConfigView>("PUT", `/epro/projects/${q(project)}/config`, "config", body),
  tick: (project: string, key: string, done: boolean) =>
    request<ConfigView>("POST", `/epro/projects/${q(project)}/checklist`, "config", { key, done }),
  realEnrollment: (project: string, enabled: boolean, pin: string) =>
    request<ConfigView>("POST", `/epro/projects/${q(project)}/real-enrollment`, "config", { enabled, signature_pin: pin }),
  setPin: (current: string, next: string) => request<unknown>("PUT", "/epro/me/pin", "ok", { current_pin: current, new_pin: next }),
  // 科室工作台
  clinicPatients: (project: string) => request<PatientList>("GET", `/clinic/projects/${q(project)}/patients`, "clinicPatients"),
  clinicRecord: (record: string) => request<ClinicRecord>("GET", `/clinic/records/${q(record)}`, "clinicRecord"),
  clinicDay: (project: string, day: string | null) =>
    request<DayView>("GET", `/clinic/projects/${q(project)}/day${day ? `?day=${q(day)}` : ""}`, "clinicDay"),
  book: (project: string, body: { record_id: string; resource_id: string; starts_at: string; service_id?: string; minutes?: number; kind?: string; practitioner_id?: string; source?: "staff" | "ai_gap" | "recall"; note?: string }) =>
    request<ApptView>("POST", `/clinic/projects/${q(project)}/appointments`, "clinicAppt", body),
  apptStatus: (id: string, status: ApptStatus) => request<ApptView>("POST", `/clinic/appointments/${q(id)}/status`, "clinicAppt", { status }),
  report: (project: string, day: string | null) =>
    request<DailyReport>("GET", `/clinic/projects/${q(project)}/report${day ? `?day=${q(day)}` : ""}`, "clinicReport"),
  generateReport: (project: string, day: string) => request<DailyReport>("POST", `/clinic/projects/${q(project)}/report/generate`, "clinicReport", { day }),
  signReport: (project: string, day: string) => request<DailyReport>("POST", `/clinic/projects/${q(project)}/report/sign`, "clinicReport", { day }),
  content: (project: string) => request<ContentBoard>("GET", `/clinic/projects/${q(project)}/content`, "clinicContentBoard"),
  draftContent: (project: string, body: { practitioner_id: string; format: string; topic: string }) =>
    request<ContentView>("POST", `/clinic/projects/${q(project)}/content`, "clinicContent", body),
  editContent: (id: string, body: { topic?: string; body?: string; channels?: string[]; scheduled_for?: string }) =>
    request<ContentView>("PUT", `/clinic/content/${q(id)}`, "clinicContent", body),
  signContent: (id: string) => request<ContentView>("POST", `/clinic/content/${q(id)}/sign`, "clinicContent"),
  recall: (project: string) => request<RecallBoard>("GET", `/clinic/projects/${q(project)}/recall`, "clinicRecall"),
  sendRecall: (project: string, rule: string, channel: string) =>
    request<RecallSendResult>("POST", `/clinic/projects/${q(project)}/recall/send`, "clinicRecallSend", { rule_id: rule, channel }),
  growth: (project: string, month: string | null) =>
    request<GrowthView>("GET", `/clinic/projects/${q(project)}/growth${month ? `?month=${q(month)}` : ""}`, "clinicGrowth"),
  setChannelStats: (project: string, body: { month: string; channel: string; impressions: number; inquiries: number }) =>
    request<GrowthView>("PUT", `/clinic/projects/${q(project)}/growth`, "clinicGrowth", body),
  tagInvitation: (id: string, channel: string) => request<unknown>("PUT", `/clinic/invitations/${q(id)}/source`, "ok", { channel }),
  // 日历与资源 (generic scheduling)
  schedule: (project: string) => request<ScheduleView>("GET", `/clinic/projects/${q(project)}/schedule`, "schedule"),
  setHours: (project: string, hours: HoursRow[]) => request<ScheduleView>("PUT", `/clinic/projects/${q(project)}/schedule/hours`, "schedule", { hours }),
  setClosures: (project: string, closures: ClosureRow[]) =>
    request<ScheduleView>("PUT", `/clinic/projects/${q(project)}/schedule/closures`, "schedule", { closures }),
  addResource: (project: string, kind: string, name: string) =>
    request<ScheduleView>("POST", `/clinic/projects/${q(project)}/resources`, "schedule", { kind, name }),
  editResource: (id: string, body: { name?: string; active?: boolean; sort?: number }) =>
    request<ScheduleView>("PUT", `/clinic/resources/${q(id)}`, "schedule", body),
  addService: (project: string, body: { name: string; minutes: number; resource_kind: string; patient_bookable: boolean }) =>
    request<ScheduleView>("POST", `/clinic/projects/${q(project)}/services`, "schedule", body),
  editService: (id: string, body: { name?: string; minutes?: number; resource_kind?: string; patient_bookable?: boolean; active?: boolean }) =>
    request<ScheduleView>("PUT", `/clinic/services/${q(id)}`, "schedule", body),
  setPractitionerHours: (project: string, practitioner: string, hours: HoursRow[]) =>
    request<ScheduleView>("PUT", `/clinic/projects/${q(project)}/practitioners/${q(practitioner)}/hours`, "schedule", { hours }),
  calendar: (project: string, month: string | null) =>
    request<MonthView>("GET", `/clinic/projects/${q(project)}/calendar${month ? `?month=${q(month)}` : ""}`, "calendar"),
  // Patient self-booking
  booking: (record: string) => request<BookingView>("GET", `/booking/records/${q(record)}`, "booking"),
  // 就诊前提醒
  reminders: (project: string) => request<ReminderBoard>("GET", `/clinic/projects/${q(project)}/reminders`, "reminderBoard"),
  setReminders: (project: string, s: ReminderSettings) =>
    request<ReminderBoard>("PUT", `/clinic/projects/${q(project)}/reminders/settings`, "reminderBoard", s),
  server: () => request<ServerInfo>("GET", "/health", "health"),
  slots: (record: string, service: string, practitioner: string | null, days: number) =>
    request<SlotsView>("GET", `/booking/records/${q(record)}/slots?service=${q(service)}${practitioner ? `&practitioner=${q(practitioner)}` : ""}&days=${days}`, "slots"),
  bookSelf: (record: string, body: { service_id: string; starts_at: string; practitioner_id?: string; note?: string }) =>
    request<MyAppt>("POST", `/booking/records/${q(record)}/appointments`, "myAppt", body),
  cancelSelf: (id: string) => request<MyAppt>("POST", `/booking/appointments/${q(id)}/cancel`, "myAppt"),
  hide: (record: string, reason: string) => request<unknown>("POST", `/epro/records/${q(record)}/hide`, "hidden", { reason }),
  restore: (record: string, reason: string) => request<unknown>("POST", `/epro/records/${q(record)}/restore`, "hidden", { reason }),
}

/** The WeChat mini-program code image for a QR invitation, as an object URL. */
export async function qrcodeUrl(token: string): Promise<string> {
  const s = session()
  const res = await fetch(`/api/v1/invite/${q(token)}/qrcode`, { method: "POST", headers: s ? { Authorization: `Bearer ${s.token}` } : {} })
  if (!res.ok) {
    const j = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null
    throw new ApiFailure(res.status, j?.error?.code ?? "qrcode", j?.error?.message ?? "小程序码生成失败")
  }
  return URL.createObjectURL(await res.blob())
}
