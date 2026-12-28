// Pure logic for the web portal: routes, sign-in states, QR drawing. No DOM here, so
// node:test can load it.

import type { MeView, TicketStatus } from "../../miniapp/miniprogram/lib/types.ts"

export type Route =
  | { page: "login"; mode: "user" | "staff" }
  | { page: "home"; person: string | null }
  | { page: "admin" }
  | { page: "project"; id: string; tab: "queue" | "invite" | "team" }
  | { page: "epro"; id: string; tab: "cohort" | "settings" }
  | { page: "participant"; id: string }
  | { page: "clinic"; id: string; tab: ClinicTab; day: string | null; month: string | null }
  | { page: "clinicRecord"; id: string }
  | { page: "book"; record: string }
  | { page: "account" }

export const CLINIC_TABS = ["today", "appointments", "schedule", "patients", "content", "recall", "growth"] as const
export type ClinicTab = (typeof CLINIC_TABS)[number]
export const CLINIC_TAB_TEXT: Record<ClinicTab, string> = {
  today: "今日日报", appointments: "预约", schedule: "日历与资源", patients: "患者档案", content: "医生 IP · 内容", recall: "私域复购", growth: "增长管理",
}
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

const ID = /^[A-Za-z0-9_-]{1,64}$/

/** `#/admin/projects/prj_gm_dental/queue` → route. Anything unknown goes home. */
export function parseRoute(hash: string): Route {
  const [path = "", query = ""] = hash.replace(/^#/, "").split("?")
  const parts = path.split("/").filter(Boolean)
  const params = new URLSearchParams(query)
  const id = parts[2] && ID.test(parts[2]) ? parts[2] : null
  switch (parts[0]) {
    case "login":
      return { page: "login", mode: parts[1] === "staff" ? "staff" : "user" }
    case "account":
      return { page: "account" }
    case "book":
      return parts[1] && ID.test(parts[1]) ? { page: "book", record: parts[1] } : { page: "home", person: null }
    case "admin":
      if (parts[1] === "projects" && id) {
        const tab = parts[3] === "invite" || parts[3] === "team" ? parts[3] : "queue"
        return { page: "project", id, tab }
      }
      if (parts[1] === "epro" && id) return { page: "epro", id, tab: parts[3] === "settings" ? "settings" : "cohort" }
      if (parts[1] === "records" && id) return { page: "participant", id }
      if (parts[1] === "clinic" && id) {
        const tab = (CLINIC_TABS as readonly string[]).includes(parts[3] ?? "") ? (parts[3] as ClinicTab) : "today"
        const day = params.get("day")
        const month = params.get("month")
        return { page: "clinic", id, tab, day: day && validDay(day) ? day : null, month: month && MONTH.test(month) ? month : null }
      }
      if (parts[1] === "patients" && id) return { page: "clinicRecord", id }
      return { page: "admin" }
    default: {
      const person = params.get("person")
      return { page: "home", person: person && ID.test(person) ? person : null }
    }
  }
}

export function routeHash(r: Route): string {
  switch (r.page) {
    case "login": return `#/login/${r.mode}`
    case "home": return r.person ? `#/home?person=${encodeURIComponent(r.person)}` : "#/home"
    case "admin": return "#/admin"
    case "project": return `#/admin/projects/${r.id}/${r.tab}`
    case "epro": return `#/admin/epro/${r.id}/${r.tab}`
    case "participant": return `#/admin/records/${r.id}`
    case "clinic": {
      const q = new URLSearchParams()
      if (r.day) q.set("day", r.day)
      if (r.month) q.set("month", r.month)
      const qs = q.toString()
      return `#/admin/clinic/${r.id}/${r.tab}${qs ? `?${qs}` : ""}`
    }
    case "clinicRecord": return `#/admin/patients/${r.id}`
    case "book": return `#/book/${r.record}`
    case "account": return "#/account"
  }
}

/** Pages that need a signed-in account with at least one org or project role. */
export function needsStaff(r: Route): boolean {
  return r.page === "admin" || r.page === "project" || r.page === "epro" || r.page === "participant" || r.page === "clinic" || r.page === "clinicRecord"
}

/** Where to go right after signing in. Staff signing in on the staff tab land in the console. */
export function landing(me: MeView, mode: "user" | "staff"): Route {
  return mode === "staff" && me.roles.length > 0 ? { page: "admin" } : { page: "home", person: null }
}

export interface TicketText { title: string; detail: string; tone: "muted" | "good" | "warn" | "bad"; renew: boolean }

export function ticketText(status: TicketStatus | "error"): TicketText {
  switch (status) {
    case "waiting":
      return { title: "请用微信扫码", detail: "打开 CareConnect 小程序，点「扫一扫」，扫描上方二维码", tone: "muted", renew: false }
    case "scanned":
      return { title: "已扫码", detail: "请在手机上确认登录", tone: "good", renew: false }
    case "approved":
      return { title: "登录成功", detail: "正在进入…", tone: "good", renew: false }
    case "denied":
      return { title: "已在手机上取消", detail: "如需登录，请刷新二维码后重新扫描", tone: "warn", renew: true }
    case "expired":
    case "used":
      return { title: "二维码已失效", detail: "二维码 2 分钟内有效，请刷新", tone: "warn", renew: true }
    case "error":
      return { title: "暂时无法连接服务", detail: "请检查网络后刷新二维码", tone: "bad", renew: true }
  }
}

/** One SVG path for the dark modules of a QR matrix (1 unit per module). */
export function qrPath(matrix: boolean[][]): string {
  const out: string[] = []
  matrix.forEach((row, y) => {
    let x = 0
    while (x < row.length) {
      if (!row[x]) {
        x++
        continue
      }
      const start = x
      while (x < row.length && row[x]) x++
      out.push(`M${start} ${y}h${x - start}v1h${start - x}z`)
    }
  })
  return out.join("")
}

/** Seconds left on a ticket, never negative. */
export function secondsLeft(expiresAt: string, now: Date): number {
  return Math.max(0, Math.round((Date.parse(expiresAt) - now.getTime()) / 1000))
}

export function staffSummary(me: MeView): string {
  const orgs = [...new Set(me.roles.map(r => r.org_name))]
  return orgs.join("、")
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
export function validDay(s: string): boolean {
  if (!DAY.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

export function validPin(s: string): boolean {
  return /^\d{6}$/.test(s)
}
