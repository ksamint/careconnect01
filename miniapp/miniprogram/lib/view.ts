// Pure view-models for the pages. No `wx` here, so node:test can run it.

import type { CareAction } from "./epro"
import type { MyAppt } from "./booking"
import type {
  CareLine, FieldDef, HealthLevel, HomeView, ManagedProject, PractitionerView, Reading, RequestView, Role, Theme,
} from "./types"

export interface ThemeTokens {
  bg: string
  card: string
  ink: string
  sub: string
  line: string
  accent: string
  onAccent: string
  soft: string
  radius: number
  buttonRadius: number
  /** Base font size in rpx; the senior theme reads larger. */
  font: number
  label: string
  /** 小暖's body colour and a matching pale tint. */
  body: string
  bodySoft: string
  /** Who the theme suits, shown in the picker. */
  hint: string
}

const OK = "#2F7A5F"
const OK_SOFT = "#DDF2E8"
const HONEY = "#F2C14E"
const HONEY_SOFT = "#FFF3D1"

// Design B (掌心陪伴) first: four warm themes, one per family member if they like. Then the
// portal's persona themes (portal/src/styles.css), kept for people who already chose one.
export const THEMES: Record<Theme, ThemeTokens> = {
  peach: { bg: "#FFF6F0", card: "#FFFFFF", ink: "#2B2220", sub: "#6E5D57", line: "#F3DED4", accent: "#C2513B", onAccent: "#FFFFFF", soft: "#FFE3D9", radius: 26, buttonRadius: 99, font: 30, label: "暖桃", body: "#F7AE85", bodySoft: "#FFEDE2", hint: "温暖柔和，适合大多数人" },
  sky: { bg: "#F2F8FF", card: "#FFFFFF", ink: "#1F2A36", sub: "#55667A", line: "#D9E8F7", accent: "#2F6FA8", onAccent: "#FFFFFF", soft: "#DCEBFA", radius: 26, buttonRadius: 99, font: 30, label: "童趣天蓝", body: "#8EC5F2", bodySoft: "#E6F2FD", hint: "清爽活泼，适合孩子" },
  honey: { bg: "#FFF8EE", card: "#FFFFFF", ink: "#1F1612", sub: "#55443C", line: "#F0DCC0", accent: "#A33F28", onAccent: "#FFFFFF", soft: "#F8DCCD", radius: 26, buttonRadius: 99, font: 36, label: "大字蜂蜜", body: HONEY, bodySoft: "#FFF1CC", hint: "字更大、对比更强，适合长辈" },
  dawn: { bg: "#FFF4F6", card: "#FFFFFF", ink: "#2B2220", sub: "#6E5D57", line: "#F5DCE2", accent: "#A8445E", onAccent: "#FFFFFF", soft: "#FADDE5", radius: 26, buttonRadius: 99, font: 30, label: "晨曦", body: "#F4A9B8", bodySoft: "#FDE8EC", hint: "柔和安静，适合长期随访" },
  companion: { bg: "#fff8ea", card: "#ffffff", ink: "#1f1b2e", sub: "#6c6479", line: "#ece3cf", accent: "#13865a", onAccent: "#ffffff", soft: "#e4f7ee", radius: 22, buttonRadius: 18, font: 30, label: "童趣", body: "#8fd9b3", bodySoft: "#e4f7ee", hint: "门户主题" },
  atelier: { bg: "#f6eee4", card: "#fffaf3", ink: "#2a0f1d", sub: "#7d6470", line: "#e4d6c6", accent: "#5a1e35", onAccent: "#f6eee4", soft: "#efe2d3", radius: 6, buttonRadius: 2, font: 30, label: "雅致", body: "#d9a7b4", bodySoft: "#efe2d3", hint: "门户主题" },
  bloom: { bg: "#faf7f2", card: "#ffffff", ink: "#141414", sub: "#6e6a64", line: "#e9e3d9", accent: "#141414", onAccent: "#faf7f2", soft: "#efeaff", radius: 24, buttonRadius: 99, font: 30, label: "轻盈", body: "#c9b8ff", bodySoft: "#efeaff", hint: "门户主题" },
  almanac: { bg: "#f3e9d2", card: "#fbf5e6", ink: "#2b1d14", sub: "#6b5747", line: "#dccdb0", accent: "#b3261e", onAccent: "#fff8ec", soft: "#f0dcc7", radius: 10, buttonRadius: 10, font: 36, label: "长辈大字", body: "#e8b16a", bodySoft: "#f0dcc7", hint: "门户主题" },
}

export const THEME_ORDER: Theme[] = ["peach", "sky", "honey", "dawn", "companion", "atelier", "bloom", "almanac"]
/** The design B themes offered first in the picker. */
export const WARM_THEMES: Theme[] = ["peach", "sky", "honey", "dawn"]

export const tokens = (theme: Theme | ""): ThemeTokens => THEMES[theme as Theme] ?? THEMES.peach

/** Colours for 小暖 in a theme (see lib/mascot.ts). */
export function mascotColors(theme: Theme | ""): { body: string; accent: string; ok: string; honey: string } {
  const t = tokens(theme)
  return { body: t.body, accent: t.accent, ok: OK, honey: HONEY }
}

/** Inline style for a page root: WXSS reads these as CSS variables. */
export function themeStyle(theme: Theme | ""): string {
  const t = tokens(theme)
  return [
    `--bg:${t.bg}`, `--card:${t.card}`, `--ink:${t.ink}`, `--sub:${t.sub}`, `--line:${t.line}`,
    `--accent:${t.accent}`, `--on-accent:${t.onAccent}`, `--soft:${t.soft}`,
    `--body:${t.body}`, `--body-soft:${t.bodySoft}`, `--ok:${OK}`, `--ok-soft:${OK_SOFT}`, `--honey:${HONEY}`, `--honey-soft:${HONEY_SOFT}`,
    `--r:${t.radius * 2}rpx`, `--rbtn:${t.buttonRadius * 2}rpx`, `--fs:${t.font}rpx`,
  ].join(";")
}

export const CARE_LINE_LABEL: Record<CareLine, string> = { dental: "口腔", general: "全身健康", oncology_epro: "肿瘤随访", ivf: "辅助生殖", tcm: "中医", mental: "心理健康", neuro: "神经" }
export const CARE_LINE_ICON: Record<CareLine, string> = { dental: "🦷", general: "❤️", oncology_epro: "🛡️", ivf: "🌱", tcm: "🌿", mental: "🫶", neuro: "🧠" }

const ROLE_LABEL: Record<string, string> = {
  doctor: "医生", hygienist: "口腔卫生士", nurse: "护士", coordinator: "协调员",
  org_admin: "机构管理员", project_admin: "项目管理员", staff: "医护", researcher: "研究人员（只读）",
}
export const roleLabel = (r: Role | string): string => ROLE_LABEL[r] ?? r

const LEVEL: Record<HealthLevel, { label: string; tone: "good" | "warn" | "muted" }> = {
  good: { label: "状态良好", tone: "good" },
  watch: { label: "需要关注", tone: "warn" },
  unknown: { label: "待记录", tone: "muted" },
}

const READING_TONE: Record<Reading["status"], { text: string; tone: "good" | "warn" | "muted" }> = {
  in_range: { text: "达标", tone: "good" },
  high: { text: "偏高", tone: "warn" },
  low: { text: "偏低", tone: "warn" },
  unrated: { text: "已记录", tone: "muted" },
}

export function formatReading(r: Reading): string {
  const v = Number.isInteger(r.value) ? String(r.value) : r.value.toFixed(1)
  return `${v} ${r.unit}`
}

export function greeting(hour: number): string {
  if (hour < 5) return "夜深了"
  if (hour < 11) return "早上好"
  if (hour < 13) return "中午好"
  if (hour < 18) return "下午好"
  return "晚上好"
}

export interface DoctorItem { id: string; name: string; title: string; specialty: string; role: string; primary: boolean }

export function doctorItems(team: PractitionerView[], primaryId: string | null): DoctorItem[] {
  return team.map(p => ({
    id: p.id, name: p.name, title: p.title, specialty: p.specialty, role: roleLabel(p.role), primary: p.id === primaryId,
  }))
}

export interface CareCard {
  recordId: string
  projectId: string
  recordNo: string
  title: string
  place: string
  careLine: CareLine
  careLineLabel: string
  /** Next step in this project, e.g. today's symptom check (oncology ePRO). */
  action: { label: string; path: string; tone: string; open: boolean } | null
  icon: string
  doctors: DoctorItem[]
  /** The next booked visit, if any. */
  next: VisitItem | null
  bookPath: string
}

export interface VisitItem { id: string; when: string; away: string; kind: string; who: string; place: string }

export interface TodoItem {
  key: string
  icon: string
  title: string
  sub: string
  path: string
  tone: "warn" | "bad" | "good" | "muted"
}

export interface PersonChip {
  id: string
  name: string
  initial: string
  relation: string
  active: boolean
  /** The member's own theme colours, so each family member looks like themselves. */
  bg: string
  fg: string
}

export interface HomeModel {
  greeting: string
  name: string
  needsProfile: boolean
  level: { label: string; tone: string }
  headline: string
  readings: { code: string; name: string; value: string; text: string; tone: string }[]
  care: CareCard[]
  pending: { id: string; title: string; place: string; since: string }[]
  persons: PersonChip[]
  isStaff: boolean
  themeStyle: string
  theme: Theme
  relation: string
  /** 小暖's face for the health status: happy, caring or calm. */
  face: "happy" | "care" | "calm"
  /** Today's to-do: due symptom checks first, then visits in the next days. */
  todo: TodoItem[]
}

const WEEK = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]

function visitWhen(startsAt: string): string {
  const [d = "", t = ""] = startsAt.split("T")
  const [y, m, day] = d.split("-").map(Number)
  if (!y || !m || !day) return startsAt
  const w = new Date(Date.UTC(y, m - 1, day)).getUTCDay()
  return `${m}月${day}日 ${WEEK[(w + 6) % 7]} ${t.slice(0, 5)}`
}

function visitAway(startsAt: string, today: string): string {
  if (!today) return ""
  const n = Math.round((Date.parse(`${startsAt.slice(0, 10)}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
  if (Number.isNaN(n)) return ""
  return n <= 0 ? "今天" : n === 1 ? "明天" : n === 2 ? "后天" : `${n} 天后`
}

export function visitItem(a: MyAppt, today: string): VisitItem {
  return {
    id: a.id, when: visitWhen(a.starts_at), away: visitAway(a.starts_at, today), kind: a.kind,
    who: a.practitioner_name ?? "", place: a.place,
  }
}

const FACE: Record<HealthLevel, "happy" | "care" | "calm"> = { good: "happy", watch: "care", unknown: "calm" }

export const RELATION_LABEL: Record<string, string> = { self: "本人", child: "孩子", parent: "父母", spouse: "配偶", other: "其他" }

/** `today` is the local date ("YYYY-MM-DD"), for "明天" / "3 天后". */
export function homeModel(home: HomeView, hour: number, today = ""): HomeModel {
  const lvl = LEVEL[home.status.level]
  const todo: TodoItem[] = []
  for (const c of home.care) {
    if (c.action && (c.action.status === "due" || c.action.status === "overdue")) {
      todo.push({
        key: `a-${c.record.id}`, icon: "📝", title: c.action.label, sub: c.project.name, path: c.action.path,
        tone: c.action.status === "overdue" ? "bad" : "warn",
      })
    }
  }
  for (const c of home.care) {
    const a = c.next_appointment
    if (!a) continue
    const v = visitItem(a, today)
    todo.push({
      key: `v-${a.id}`, icon: "📅", title: `${v.away ? `${v.away} · ` : ""}${a.kind}`,
      sub: [v.when, v.who, c.project.name].filter(Boolean).join(" · "),
      path: `/pages/booking/booking?record=${c.record.id}`, tone: v.away === "今天" || v.away === "明天" ? "warn" : "muted",
    })
  }
  return {
    greeting: greeting(hour),
    name: home.person.name || "你好",
    needsProfile: !home.profile_complete,
    level: { label: lvl.label, tone: lvl.tone },
    headline: home.status.headline,
    readings: home.status.readings.map(r => ({
      code: r.code, name: r.name, value: formatReading(r), text: READING_TONE[r.status].text, tone: READING_TONE[r.status].tone,
    })),
    care: home.care.map(c => ({
      recordId: c.record.id,
      projectId: c.project.id,
      recordNo: c.record.record_no,
      title: c.project.name,
      place: [c.project.org.name, c.project.department?.name].filter(Boolean).join(" · "),
      careLine: c.project.care_line,
      careLineLabel: CARE_LINE_LABEL[c.project.care_line],
      icon: CARE_LINE_ICON[c.project.care_line],
      doctors: doctorItems(c.care_team, c.record.primary_practitioner_id),
      action: c.action
        ? { label: c.action.label, path: c.action.path, tone: ACTION_TONE[c.action.status], open: c.action.status !== "waiting" }
        : null,
      next: c.next_appointment ? visitItem(c.next_appointment, today) : null,
      bookPath: `/pages/booking/booking?record=${c.record.id}`,
    })),
    pending: home.pending.map(r => ({
      id: r.id, title: r.project.name, place: r.project.org.name, since: r.created_at.slice(0, 10),
    })),
    persons: home.persons.map(p => {
      const name = p.name || RELATION_LABEL[p.relation] || ""
      const t = p.id === home.person.id ? tokens(home.theme) : tokens(p.theme || home.theme)
      return {
        id: p.id, name, initial: name.slice(0, 1) || "我", relation: RELATION_LABEL[p.relation] ?? "",
        active: p.id === home.person.id, bg: t.body, fg: t.ink,
      }
    }),
    isStaff: home.is_staff,
    themeStyle: themeStyle(home.theme),
    theme: home.theme,
    relation: home.person.relation,
    face: FACE[home.status.level],
    todo,
  }
}

export const REQUEST_STATUS_TEXT: Record<RequestView["status"], string> = {
  pending: "等待机构确认建档", approved: "已建档", rejected: "未通过", withdrawn: "已撤回",
}

export interface ReviewItem {
  id: string
  person: string
  detail: string
  project: string
  inviter: string
  intake: { label: string; value: string }[]
  since: string
}

/** Admin queue entry. Intake values are shown with their template labels. */
export function reviewItem(r: RequestView, fields: FieldDef[]): ReviewItem {
  const sex = r.person.sex === "female" ? "女" : r.person.sex === "male" ? "男" : ""
  return {
    id: r.id,
    person: r.person.name,
    detail: [sex, r.person.birth_date, r.person.phone_masked].filter(Boolean).join(" · "),
    project: `${r.project.org.name} · ${r.project.name}`,
    inviter: `${r.channel === "qr" ? "扫码" : "邀请卡"} · ${r.inviter_name}`,
    intake: fields
      .filter(f => r.intake[f.key])
      .map(f => {
        const raw = r.intake[f.key] ?? ""
        const opt = f.options?.find(o => o.value === raw)
        return { label: f.label.zh ?? f.key, value: opt?.label.zh ?? raw }
      }),
    since: r.created_at.slice(0, 16).replace("T", " "),
  }
}

// Kept here (not imported from epro.ts) so node:test can load view.ts without a bundler.
const ACTION_TONE: Record<CareAction["status"], string> = { due: "warn", overdue: "bad", upcoming: "muted", done: "good", missed: "muted", waiting: "muted" }

export function staffProjects(list: ManagedProject[]): { id: string; title: string; place: string; role: string; canInvite: boolean; canQr: boolean; isEpro: boolean; pending: number }[] {
  return list.map(m => ({
    id: m.project.id,
    title: m.project.name,
    place: [m.project.org.name, m.project.department?.name].filter(Boolean).join(" · "),
    role: roleLabel(m.my_role),
    canInvite: m.can_invite,
    canQr: m.can_invite_qr,
    isEpro: m.project.template_code === "oncology_epro",
    pending: m.pending_count,
  }))
}

// ---- scanning ------------------------------------------------------------------

export type ScanTarget = { kind: "login"; id: string } | { kind: "invite"; token: string }

/**
 * What a scanned code means. The web portal's sign-in QR carries
 * `careconnect:login:<20 hex>`; invitation posters carry a mini-program path with
 * `t=` or `scene=t%3D`.
 */
export function scanTarget(result: string, path = ""): ScanTarget | null {
  const login = /^careconnect:login:([0-9a-f]{20})$/.exec(result.trim())
  if (login?.[1]) return { kind: "login", id: login[1] }
  const m = /[?&](?:t|scene)=([^&]+)/.exec(path || result)
  if (!m) return null
  const token = decodeURIComponent(m[1] ?? "").replace(/^t=/, "")
  return TOKEN.test(token) ? { kind: "invite", token } : null
}

export const validPin = (s: string): boolean => /^\d{6}$/.test(s)

// ---- invitation entry ------------------------------------------------------

const TOKEN = /^[0-9a-f]{20}$/

/**
 * Token from page options. A shared card opens `pages/invite/invite?t=<token>`;
 * a QR code from wxacode.getUnlimited arrives as `scene=t%3D<token>`.
 */
export function inviteToken(options: Record<string, string | undefined>): string | null {
  const direct = options.t?.trim()
  if (direct && TOKEN.test(direct)) return direct
  if (options.scene) {
    let scene = options.scene
    try {
      scene = decodeURIComponent(scene)
    } catch {
      return null
    }
    for (const part of scene.split("&")) {
      const [k, v] = part.split("=")
      if (k === "t" && v && TOKEN.test(v)) return v
    }
  }
  return null
}

// ---- client-side form checks (the server re-checks everything) ----------

const PHONE = /^1\d{10}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/

export function profileError(p: { name: string; sex: string; birth_date: string; phone: string }, today: string): string | null {
  if (!p.name.trim()) return "请填写姓名"
  if (p.name.trim().length > 40) return "姓名最多 40 字"
  if (p.sex !== "female" && p.sex !== "male") return "请选择性别"
  if (!DATE.test(p.birth_date) || p.birth_date > today || p.birth_date < "1900-01-01") return "请填写有效的出生日期"
  if (!PHONE.test(p.phone)) return "请填写 11 位手机号"
  return null
}

export function intakeError(fields: FieldDef[], values: Record<string, string>): string | null {
  for (const f of fields) {
    const v = (values[f.key] ?? "").trim()
    const label = f.label.zh ?? f.key
    if (!v) {
      if (f.required) return f.kind === "bool" ? `请勾选「${label}」` : `请填写${label}`
      continue
    }
    if (f.kind === "select" && !f.options?.some(o => o.value === v)) return `请选择${label}`
    if (f.kind === "date" && !DATE.test(v)) return `${label}格式应为 年-月-日`
    if (f.kind === "phone" && !PHONE.test(v)) return `${label}须为 11 位手机号`
    if (f.kind === "bool" && f.required && v !== "true") return `请勾选「${label}」`
  }
  return null
}

/** Form rows for a WXML picker: option labels plus the selected index. */
export function fieldRows(fields: FieldDef[], values: Record<string, string>) {
  return fields.map(f => {
    const labels = (f.options ?? []).map(o => o.label.zh ?? o.value)
    const index = (f.options ?? []).findIndex(o => o.value === values[f.key])
    return {
      key: f.key,
      label: f.label.zh ?? f.key,
      kind: f.kind,
      required: f.required,
      labels,
      index,
      value: values[f.key] ?? "",
      display: index >= 0 ? labels[index] : values[f.key] ?? "",
    }
  })
}
