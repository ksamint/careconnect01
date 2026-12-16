// wx.request wrapper: bearer session, `{data}` envelope, response shape checks.

import { config } from "../config"
import { SHAPES, check } from "./guards"
import type { ShapeName } from "./guards"
import type {
  AccountView, HomeView, InvitationCreated, InvitationPreview, ManagedProject, MeView, PersonView, Reading,
  RequestView, Session, Templates, Theme,
} from "./types"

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
