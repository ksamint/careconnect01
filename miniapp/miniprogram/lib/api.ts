// wx.request wrapper: bearer session, `{data}` envelope, response shape checks.

import { config } from "../config"
import { SHAPES, check } from "./guards"
import type { ShapeName } from "./guards"
import type {
  AccountView, HomeView, InvitationCreated, InvitationPreview, ManagedProject, MeView, PersonView, Reading,
  RequestView, Session, Templates, Theme, TicketView,
} from "./types"
import type {
  ActionType, Channel, Cohort, ContactView, Diary, Draft, Instrument, MissedView, ParticipantDetail, Responses, ReviseResult, SubmitResult, ActionView, VerifyResult,
} from "./epro"
import type { BookingView, MyAppt, ServerInfo, SlotsView, Subscription } from "./booking"
import type { ConsentView } from "./clinic"

const SESSION_KEY = "careconnect:session"

export class ApiFailure extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

type Method = "GET" | "POST" | "PUT" | "DELETE"

function envVersion(): string {
  try {
    return wx.getAccountInfoSync().miniProgram.envVersion
  } catch {
    return "unknown"
  }
}

function base(): string {
  const url = config.apiBase.replace(/\/$/, "")
  if (/^https:\/\//.test(url)) return url
  if (envVersion() === "develop" && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url)) return url
  throw new ApiFailure(0, "unconfigured", "服务地址尚未配置为 HTTPS，请联系管理员")
}

export function token(): string {
  const s = wx.getStorageSync(SESSION_KEY) as { token?: string } | ""
  return (s && s.token) || ""
}

function request<T>(method: Method, path: string, shape: ShapeName, data?: object, auth = true): Promise<T> {
  return new Promise((resolve, reject) => {
    let url: string
    try {
      url = base() + "/api/v1" + path
    } catch (e) {
      reject(e)
      return
    }
    const header: Record<string, string> = {}
    const t = token()
    if (auth && t) header.Authorization = `Bearer ${t}`
    if (data) header["Content-Type"] = "application/json"
    wx.request({
      url,
      method,
      header,
      timeout: 15000,
      ...(data ? { data: data as WechatMiniprogram.IAnyObject } : {}),
      success(res) {
        const body = res.data as { data?: unknown; error?: { code: string; message: string } }
        if (res.statusCode >= 200 && res.statusCode < 300 && body && "data" in body) {
          try {
            check(body.data, SHAPES[shape], shape)
          } catch (e) {
            console.error("API contract", e)
            reject(new ApiFailure(res.statusCode, "contract", "应用版本与服务不一致，请更新小程序"))
            return
          }
          resolve(body.data as T)
          return
        }
        if (res.statusCode === 401) wx.removeStorageSync(SESSION_KEY)
        reject(new ApiFailure(res.statusCode, body?.error?.code ?? "http", body?.error?.message ?? "服务暂时不可用，请重试"))
      },
      fail() {
        reject(new ApiFailure(0, "network", "网络连接失败，请重试"))
      },
    })
  })
}

let loginTask: Promise<Session> | null = null

/** Sign in once per session: wx.login → server session; dev sign-in only in the developer tools. */
export function ensureLogin(): Promise<void> {
  if (token()) return Promise.resolve()
  if (!loginTask) {
    const dev = config.devLogin && envVersion() === "develop" ? config.devLogin : ""
    const code = dev
      ? Promise.resolve(dev)
      : new Promise<string>((resolve, reject) =>
          wx.login({
            success: r => (r.code ? resolve(r.code) : reject(new ApiFailure(0, "wx_login", "微信未返回登录凭证"))),
            fail: () => reject(new ApiFailure(0, "wx_login", "微信登录失败，请重试")),
          }),
        )
    loginTask = code
      .then(c => request<Session>("POST", dev ? "/auth/dev" : "/auth/wechat", "session", { code: c }, false))
      .then(s => {
        wx.setStorageSync(SESSION_KEY, { token: s.token, expires_at: s.expires_at })
        return s
      })
      .finally(() => {
        loginTask = null
      })
  }
  return loginTask.then(() => undefined)
}

export function logout(): Promise<void> {
  return request<unknown>("POST", "/auth/logout", "ok").then(
    () => wx.removeStorageSync(SESSION_KEY),
    () => wx.removeStorageSync(SESSION_KEY),
  )
}

let templatesCache: Templates | null = null
export async function templates(): Promise<Templates> {
  templatesCache ??= await request<Templates>("GET", "/templates", "templates", undefined, false)
  return templatesCache
}

const q = (v: string) => encodeURIComponent(v)

export const api = {
  me: () => request<MeView>("GET", "/me", "me"),
  home: (personId?: string) => request<HomeView>("GET", personId ? `/home?person_id=${q(personId)}` : "/home", "home"),
  updateProfile: (p: { name: string; sex: string; birth_date: string; phone: string }) => request<MeView>("PUT", "/me/profile", "me", p),
  setTheme: (theme: Theme) => request<AccountView>("PUT", "/me/theme", "account", { theme }),
  /** A family member's own theme; "" follows the account's. */
  setPersonTheme: (personId: string, theme: Theme | "") => request<PersonView>("PUT", `/persons/${q(personId)}/theme`, "person", { theme }),
  /** The patient's own consents for one record (recall, research). */
  consents: (record: string) => request<ConsentView[]>("GET", `/clinic/records/${q(record)}/consents`, "clinicConsents"),
  setConsent: (record: string, kind: ConsentView["kind"], granted: boolean) =>
    request<ConsentView[]>("PUT", `/clinic/records/${q(record)}/consents`, "clinicConsents", { kind, granted }),
  addPerson: (p: { relation: string; name: string; sex: string; birth_date: string }) => request<PersonView>("POST", "/me/persons", "person", p),
  myRequests: () => request<RequestView[]>("GET", "/me/requests", "requests"),
  addObservation: (personId: string, code: string, value: number) =>
    request<Reading>("POST", `/persons/${q(personId)}/observations`, "reading", { code, value }),
  preview: (t: string) => request<InvitationPreview>("GET", `/invite/${q(t)}`, "preview"),
  accept: (t: string, body: { person_id?: string; intake: Record<string, string> }) =>
    request<RequestView>("POST", `/invite/${q(t)}/accept`, "request", body),
  withdraw: (id: string) => request<RequestView>("POST", `/requests/${q(id)}/withdraw`, "request"),
  staffProjects: () => request<ManagedProject[]>("GET", "/staff/projects", "managed"),
  invite: (projectId: string, body: { channel: "card" | "qr"; invitee_name?: string; practitioner_id?: string }) =>
    request<InvitationCreated>("POST", `/projects/${q(projectId)}/invitations`, "invitation", body),
  revoke: (id: string) => request<unknown>("DELETE", `/invitations/${q(id)}`, "ok"),
  queue: (status = "pending") => request<RequestView[]>("GET", `/staff/requests?status=${q(status)}`, "requests"),
  approve: (id: string, practitionerId?: string) =>
    request<RequestView>("POST", `/requests/${q(id)}/approve`, "request", practitionerId ? { practitioner_id: practitionerId } : {}),
  reject: (id: string, reason: string) => request<RequestView>("POST", `/requests/${q(id)}/reject`, "request", { reason }),
  /** Web portal sign-in: the browser's QR code was scanned here. */
  webScan: (id: string) => request<TicketView>("POST", `/auth/tickets/${q(id)}/scan`, "ticketView"),
  webApprove: (id: string) => request<TicketView>("POST", `/auth/tickets/${q(id)}/approve`, "ticketView"),
  webDeny: (id: string) => request<TicketView>("POST", `/auth/tickets/${q(id)}/deny`, "ticketView"),
}

let instrumentCache: Instrument | null = null
export async function instrument(): Promise<Instrument> {
  instrumentCache ??= await request<Instrument>("GET", "/epro/instrument", "instrument", undefined, false)
  return instrumentCache
}

export interface SubmitBody {
  cycle_no: number
  visit_label: string
  responses: Responses
  completed_at: string
  client_id: string
  duration_sec?: number
  mode?: "paper" | "phone"
  filler?: "self" | "proxy"
}

/** Oncology ePRO (症状记录): patient diary, drafts, staff cohort and follow-up actions. */
export const epro = {
  diary: (record: string) => request<Diary>("GET", `/epro/records/${q(record)}/diary`, "diary"),
  submit: (record: string, body: SubmitBody) => request<SubmitResult>("POST", `/epro/records/${q(record)}/submissions`, "submit", body),
  draft: (key: string) => request<Draft | null>("GET", `/epro/drafts/${q(key)}`, "draft"),
  saveDraft: (key: string, data: object) => request<Draft>("PUT", `/epro/drafts/${q(key)}`, "draft", data),
  dropDraft: (key: string) => request<unknown>("DELETE", `/epro/drafts/${q(key)}`, "ok"),
  cohort: (project: string) => request<Cohort>("GET", `/epro/projects/${q(project)}/cohort`, "cohort"),
  detail: (record: string) => request<ParticipantDetail>("GET", `/epro/records/${q(record)}`, "detail"),
  scheduleCycles: (record: string, cycles: { cycle_no: number; infusion_date: string; outcome?: Record<string, string> }[]) =>
    request<ParticipantDetail>("PUT", `/epro/records/${q(record)}/crf`, "detail", { cycles }),
  withdraw: (record: string, reason: string) =>
    request<ParticipantDetail>("PUT", `/epro/records/${q(record)}/crf`, "detail", { withdraw: true, withdraw_reason: reason }),
  contact: (record: string, body: { cycle_no: number; visit_label: string; channel: Channel; reached: boolean; note?: string }) =>
    request<ContactView>("POST", `/epro/records/${q(record)}/contacts`, "contact", body),
  missed: (record: string, body: { cycle_no: number; visit_label: string; reason: string }) =>
    request<MissedView>("POST", `/epro/records/${q(record)}/missed`, "missed", body),
  action: (submission: string, body: { type: ActionType; notes: string; follow_up: boolean }) =>
    request<ActionView>("POST", `/epro/submissions/${q(submission)}/actions`, "action", body),
  revise: (submission: string, body: { responses: Responses; reason: string; signature_pin: string }) =>
    request<ReviseResult>("POST", `/epro/submissions/${q(submission)}/revise`, "revise", body),
  verify: (submission: string, responses: Responses) =>
    request<VerifyResult>("POST", `/epro/submissions/${q(submission)}/verify`, "verify", { responses }),
  setPin: (current: string, next: string) => request<unknown>("PUT", "/epro/me/pin", "ok", { current_pin: current, new_pin: next }),
  hide: (record: string, reason: string) => request<unknown>("POST", `/epro/records/${q(record)}/hide`, "hidden", { reason }),
}

/** Mini-program code image for a QR poster, written to a local file for preview, save or print. */
export function qrcodeImage(inviteToken: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let url: string
    try {
      url = `${base()}/api/v1/invite/${encodeURIComponent(inviteToken)}/qrcode`
    } catch (e) {
      reject(e)
      return
    }
    wx.request({
      url,
      method: "POST",
      header: { Authorization: `Bearer ${token()}` },
      responseType: "arraybuffer",
      timeout: 20000,
      success(res) {
        if (res.statusCode !== 200) {
          reject(new ApiFailure(res.statusCode, "qrcode", "小程序码生成失败，请稍后重试"))
          return
        }
        const file = `${wx.env.USER_DATA_PATH}/invite-${inviteToken.slice(0, 8)}.png`
        wx.getFileSystemManager().writeFile({
          filePath: file,
          data: res.data as ArrayBuffer,
          success: () => resolve(file),
          fail: () => reject(new ApiFailure(0, "fs", "无法保存图片")),
        })
      },
      fail() {
        reject(new ApiFailure(0, "network", "网络连接失败，请重试"))
      },
    })
  })
}

export function toast(e: unknown): void {
  const msg = e instanceof Error ? e.message : String(e)
  wx.showToast({ title: msg.slice(0, 40), icon: "none", duration: 2500 })
}

/** Patient self-booking (预约). */
export const booking = {
  view: (record: string) => request<BookingView>("GET", `/booking/records/${q(record)}`, "booking"),
  slots: (record: string, service: string, opts: { practitioner?: string; from?: string; days?: number } = {}) => {
    const p = [`service=${q(service)}`]
    if (opts.practitioner) p.push(`practitioner=${q(opts.practitioner)}`)
    if (opts.from) p.push(`from=${q(opts.from)}`)
    if (opts.days) p.push(`days=${opts.days}`)
    return request<SlotsView>("GET", `/booking/records/${q(record)}/slots?${p.join("&")}`, "slots")
  },
  book: (record: string, body: { service_id: string; starts_at: string; practitioner_id?: string; note?: string }) =>
    request<MyAppt>("POST", `/booking/records/${q(record)}/appointments`, "myAppt", body),
  cancel: (id: string) => request<MyAppt>("POST", `/booking/appointments/${q(id)}/cancel`, "myAppt"),
}

let serverInfo: Promise<ServerInfo> | null = null
/** What the server offers (cached for the session): e.g. whether WeChat reminders are set up. */
export function server(): Promise<ServerInfo> {
  serverInfo ??= request<ServerInfo>("GET", "/health", "health", undefined, false).catch(e => {
    serverInfo = null
    throw e
  })
  return serverInfo
}

/** A fresh wx.login code (not a sign-in): lets the server check whose WeChat this is. */
export function wxCode(): Promise<string> {
  return new Promise((resolve, reject) => {
    wx.login({
      success: r => (r.code ? resolve(r.code) : reject(new ApiFailure(0, "wx_login", "微信未返回登录凭证"))),
      fail: () => reject(new ApiFailure(0, "wx_login", "微信登录失败，请重试")),
    })
  })
}

/** 就诊前提醒: record one WeChat subscription (the person tapped 允许). */
export const reminders = {
  subscribe: (code?: string) => request<Subscription>("POST", "/reminders/subscribe", "subscription", code ? { code } : {}),
}
