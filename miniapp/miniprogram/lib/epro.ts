// Oncology ePRO (肿瘤症状记录): wire types of `api/src/epro.rs` and the pure view
// logic of the symptom diary, the one-item-per-screen runner and the staff cohort.
// Rewrite of h5 `pages/patient/Assessment.tsx` + `components/study/SurveyRunner.tsx`
// (branch admin-hide-patients) for the WeChat mini-program.

export type AlertLevel = "none" | "medium" | "high"
export type VisitStatus = "done" | "missed" | "due" | "overdue" | "upcoming"
export type Domain = "symptom" | "interference"
export type Responses = Record<string, number | null>

export interface Item { id: string; order: number; domain: Domain; label: Record<string, string> }
export interface VisitDef { label: string; target_day: number; window_from: number; window_to: number }

export interface Instrument {
  id: string
  version: string
  note: string
  timezone_offset_hours: number
  scale: { min: number; max: number }
  items: Item[]
  prompts: Record<Domain, Record<string, string>>
  anchors: Record<Domain, Record<string, string[]>>
  visits: VisitDef[]
  alert_rule: { version: string; high: number; medium: number; domain: Domain }
  max_contacts_before_missing: number
  checklist: string[]
  crf: { demographics: string[]; clinical: string[]; outcome: string[] }
}

export interface SubmissionBrief {
  id: string
  cycle_no: number
  visit_label: string
  completed_at: string
  mode: "electronic" | "paper" | "phone"
  filler: "self" | "proxy"
  alert: AlertLevel
  symptom_mean: number | null
  interference_mean: number | null
  display_mean: number | null
  answered: number
  day_offset: number
  in_window: boolean
  revised: boolean
  verified: boolean
}

export interface VisitView {
  label: string
  scheduled: string
  window_from: string
  window_to: string
  status: VisitStatus
  contacts: number
  submission: SubmissionBrief | null
}

export interface CycleView { cycle_no: number; infusion_date: string; visits: VisitView[] }

export interface DueVisit {
  cycle_no: number
  visit_label: string
  status: VisitStatus
  scheduled: string
  window_to: string
  draft_key: string
}

export interface Diary {
  record_id: string
  record_no: string
  project_id: string
  project_name: string
  person_name: string
  code: string
  synthetic: boolean
  status: "active" | "withdrawn"
  today: string
  instrument_version: string
  pending: DueVisit | null
  next: DueVisit | null
  cycles: CycleView[]
  notice: string
  can_submit: boolean
}

export interface ReviseResult { revision_id: string; changes: { item: string; from: number | null; to: number | null }[] }
export interface VerifyResult { verified: boolean; mismatches: string[] }
export interface SubmitResult { submission: SubmissionBrief; duplicate: boolean; safety: string | null }
export interface Draft { key: string; data: unknown; updated_at: string }

export interface CohortRow {
  record_id: string
  code: string
  synthetic: boolean
  status: "active" | "withdrawn"
  name: string | null
  alias: string | null
  record_no: string | null
  cycles: number
  submissions: number
  latest_alert: AlertLevel | null
  latest_completed_at: string | null
  open_alerts: number
  pending: DueVisit | null
  overdue: number
}

export interface Cohort {
  project_id: string
  project_name: string
  my_role: "org_admin" | "project_admin" | "staff" | "researcher"
  deidentified: boolean
  today: string
  real_enrollment_enabled: boolean
  rows: CohortRow[]
  hidden: { record_id: string; code: string; hidden_at: string; hidden_reason: string }[]
}

export interface ActionView { id: string; type: ActionType; notes: string; follow_up: boolean; at: string; by: string }
export interface SubmissionFull extends SubmissionBrief {
  responses: Responses
  original: Responses
  entered_by: string
  entered_at: string
  duration_sec: number | null
  instrument_version: string
  instrument_language: string
  alert_rule_version: string
  revisions: { id: string; responses: Responses; reason: string; edited_by: string; edited_at: string }[]
  verification: { by: string; at: string } | null
  actions: ActionView[]
}

export interface ContactView { id: string; cycle_no: number; visit_label: string; channel: Channel; reached: boolean; note: string; at: string; by: string }
export interface MissedView { id: string; cycle_no: number; visit_label: string; reason: string; at: string; by: string }

export interface ParticipantDetail {
  diary: Diary
  my_role: "admin" | "staff"
  alias: string
  consent_version: string
  consent_at: string
  withdrawn_at: string | null
  withdraw_reason: string
  demographics: Record<string, string>
  clinical: Record<string, string>
  sus_score: string
  completeness: { demographics: number; clinical: number }
  cycles: { cycle_no: number; infusion_date: string; outcome: Record<string, string>; rdi: number | null }[]
  submissions: SubmissionFull[]
  contacts: ContactView[]
  missed: MissedView[]
}

export interface CareAction { kind: "epro"; label: string; status: VisitStatus | "waiting"; path: string }

export type Channel = "push_am" | "push_pm" | "phone"
export type ActionType = "teleConsult" | "pathwayUpdate" | "medicationAdjust" | "adviceOnly"

// ---- labels -------------------------------------------------------------------

export const VISIT_STATUS_TEXT: Record<VisitStatus | "waiting", { text: string; tone: "good" | "warn" | "bad" | "muted" }> = {
  done: { text: "已完成", tone: "good" },
  missed: { text: "已缺失", tone: "muted" },
  due: { text: "今天可填", tone: "warn" },
  overdue: { text: "已超时", tone: "bad" },
  upcoming: { text: "未到时间", tone: "muted" },
  waiting: { text: "待安排", tone: "muted" },
}

export const ALERT_TEXT: Record<AlertLevel, { text: string; tone: "good" | "warn" | "bad" }> = {
  none: { text: "无预警", tone: "good" },
  medium: { text: "中度预警", tone: "warn" },
  high: { text: "重度预警", tone: "bad" },
}

export const ACTION_TEXT: Record<ActionType, string> = {
  teleConsult: "电话/在线问诊",
  pathwayUpdate: "调整随访路径",
  medicationAdjust: "调整用药",
  adviceOnly: "仅给予建议",
}

export const CHANNEL_TEXT: Record<Channel, string> = { push_am: "上午推送", push_pm: "下午推送", phone: "电话" }
export const MODE_TEXT: Record<SubmissionBrief["mode"], string> = { electronic: "本人小程序", paper: "纸质代录", phone: "电话代录" }

/** "第 1 周期 · T1（输注后第 3 天）" */
export function visitTitle(cycleNo: number, label: string, ins: Instrument): string {
  const def = ins.visits.find(v => v.label === label)
  const when = !def ? "" : def.target_day < 0 ? `输注前 ${-def.target_day} 天` : def.target_day === 0 ? "输注当天" : `输注后第 ${def.target_day} 天`
  return `第 ${cycleNo} 周期 · ${label}${when ? `（${when}）` : ""}`
}

// ---- runner: one item per screen -------------------------------------------------

export interface RunnerState { index: number; responses: Responses; startedAt: string }

export function emptyResponses(ins: Instrument): Responses {
  return Object.fromEntries(ins.items.map(i => [i.id, null]))
}

/** Restore a saved draft only if it still fits the instrument. */
export function restoreDraft(ins: Instrument, data: unknown): RunnerState | null {
  if (typeof data !== "object" || data === null) return null
  const d = data as Partial<RunnerState>
  if (typeof d.index !== "number" || typeof d.startedAt !== "string" || typeof d.responses !== "object" || d.responses === null) return null
  const responses = emptyResponses(ins)
  for (const [k, v] of Object.entries(d.responses)) {
    if (!(k in responses)) return null
    if (v !== null && !(Number.isInteger(v) && v >= ins.scale.min && v <= ins.scale.max)) return null
    responses[k] = v
  }
  return { index: Math.max(0, Math.min(d.index, ins.items.length)), responses, startedAt: d.startedAt }
}

export interface ItemScreen {
  id: string
  position: string
  domainText: string
  label: string
  prompt: string
  anchors: string[]
  value: number | null
  buttons: { value: number; selected: boolean }[]
  background: string
}

/** A calm background that warms with the chosen score; never alarming red. */
export function scoreBackground(value: number | null): string {
  if (value === null) return "#f6f2ea"
  const steps = ["#eef6f0", "#eef6f0", "#f1f5ea", "#f4f3e6", "#f7f0e2", "#f8ecdf", "#f8e8dc", "#f7e4d9", "#f5e0d6", "#f3dcd4", "#f0d8d2"]
  return steps[Math.max(0, Math.min(10, value))] ?? "#f6f2ea"
}

export function itemScreen(ins: Instrument, s: RunnerState): ItemScreen | null {
  const item = ins.items[s.index]
  if (!item) return null
  const label = item.label.zh ?? item.id
  const value = s.responses[item.id] ?? null
  return {
    id: item.id,
    position: `${s.index + 1} / ${ins.items.length}`,
    domainText: item.domain === "symptom" ? "症状程度" : "对生活的影响",
    label,
    prompt: (ins.prompts[item.domain]?.zh ?? "{label}").replace("{label}", label),
    anchors: ins.anchors[item.domain]?.zh ?? [],
    value,
    buttons: Array.from({ length: ins.scale.max - ins.scale.min + 1 }, (_, n) => ({ value: n + ins.scale.min, selected: value === n + ins.scale.min })),
    background: scoreBackground(value),
  }
}

/** Answer and move on; skipping leaves null (not 0). */
export function answer(s: RunnerState, ins: Instrument, value: number | null): RunnerState {
  const item = ins.items[s.index]
  if (!item) return s
  return { ...s, responses: { ...s.responses, [item.id]: value }, index: s.index + 1 }
}

export function reviewRows(ins: Instrument, r: Responses): { id: string; index: number; label: string; text: string; missing: boolean }[] {
  return ins.items.map((i, index) => {
    const v = r[i.id] ?? null
    return { id: i.id, index, label: i.label.zh ?? i.id, text: v === null ? "未作答" : `${v} 分`, missing: v === null }
  })
}

/** Same rule as the server (alert-rule-v1), shown on the done screen before the reply arrives. */
export function localAlert(ins: Instrument, r: Responses): AlertLevel {
  const vals = ins.items.filter(i => i.domain === ins.alert_rule.domain).map(i => r[i.id]).filter((v): v is number => typeof v === "number")
  if (vals.some(v => v >= ins.alert_rule.high)) return "high"
  if (vals.some(v => v >= ins.alert_rule.medium)) return "medium"
  return "none"
}

// ---- diary (patient overview) ------------------------------------------------------

export interface DiaryModel {
  title: string
  code: string
  demo: boolean
  notice: string
  withdrawn: boolean
  pending: { title: string; status: string; tone: string; until: string; cycleNo: number; label: string; key: string } | null
  next: { title: string; date: string } | null
  waiting: boolean
  history: { key: string; title: string; status: string; tone: string; detail: string; alert: string; alertTone: string }[]
}

export function diaryModel(d: Diary, ins: Instrument): DiaryModel {
  const history = d.cycles
    .flatMap(c => c.visits.map(v => ({ c, v })))
    .filter(({ v }) => v.status === "done" || v.status === "missed" || v.status === "overdue")
    .reverse()
    .map(({ c, v }) => {
      const s = v.submission
      const st = VISIT_STATUS_TEXT[v.status]
      return {
        key: `${c.cycle_no}:${v.label}`,
        title: visitTitle(c.cycle_no, v.label, ins),
        status: st.text,
        tone: st.tone,
        detail: s ? `${s.completed_at.slice(0, 10)} · 已答 ${s.answered}/${ins.items.length} 项${s.display_mean !== null ? ` · 症状平均 ${s.display_mean}` : ""}` : `应在 ${v.window_from} 至 ${v.window_to} 填写`,
        alert: s ? ALERT_TEXT[s.alert].text : "",
        alertTone: s ? ALERT_TEXT[s.alert].tone : "muted",
      }
    })
  const p = d.pending
  return {
    title: d.project_name,
    code: d.code,
    demo: d.synthetic,
    notice: d.notice,
    withdrawn: d.status === "withdrawn",
    pending: p && d.can_submit
      ? {
          title: visitTitle(p.cycle_no, p.visit_label, ins),
          status: VISIT_STATUS_TEXT[p.status].text,
          tone: VISIT_STATUS_TEXT[p.status].tone,
          until: p.status === "overdue" ? `原定 ${p.window_to} 前完成，现在补填也有用` : `请在 ${p.window_to} 前完成`,
          cycleNo: p.cycle_no,
          label: p.visit_label,
          key: p.draft_key,
        }
      : null,
    next: d.next ? { title: visitTitle(d.next.cycle_no, d.next.visit_label, ins), date: d.next.scheduled } : null,
    waiting: d.cycles.length === 0,
    history,
  }
}

// ---- staff cohort --------------------------------------------------------------------

export interface CohortItem {
  id: string
  code: string
  who: string
  demo: boolean
  status: string
  badges: { text: string; tone: string }[]
  line: string
}

export function cohortItems(c: Cohort, ins: Instrument): CohortItem[] {
  return c.rows.map(r => {
    const badges: { text: string; tone: string }[] = []
    if (r.open_alerts) badges.push({ text: `${r.open_alerts} 条预警待处理`, tone: "bad" })
    if (r.overdue) badges.push({ text: `${r.overdue} 次超时`, tone: "warn" })
    if (r.pending && r.pending.status === "due") badges.push({ text: "今天可填", tone: "warn" })
    if (r.status === "withdrawn") badges.push({ text: "已退出", tone: "muted" })
    if (r.synthetic) badges.push({ text: "演示", tone: "muted" })
    const who = c.deidentified ? r.code : [r.name, r.alias ? `（${r.alias}）` : ""].join("")
    const line = r.latest_completed_at
      ? `最近 ${r.latest_completed_at.slice(0, 10)} · ${ALERT_TEXT[r.latest_alert ?? "none"].text} · 共 ${r.submissions} 次`
      : r.cycles
        ? "尚未提交"
        : "未安排化疗周期"
    return {
      id: r.record_id,
      code: r.code,
      who: who || r.code,
      demo: r.synthetic,
      status: r.pending ? visitTitle(r.pending.cycle_no, r.pending.visit_label, ins) : "",
      badges,
      line,
    }
  })
}

// ---- staff revisions and double entry ------------------------------------------

/** "疼痛 7 → 5" lines for a saved revision. */
export function changeLines(ins: Instrument, changes: ReviseResult["changes"]): string[] {
  const label = (id: string) => ins.items.find(i => i.id === id)?.label.zh ?? id
  const v = (x: number | null) => (x === null ? "未答" : String(x))
  return changes.map(c => `${label(c.item)}：${v(c.from)} → ${v(c.to)}`)
}

/** Items where the second person's entry differs from the stored answers. */
export function mismatchLines(ins: Instrument, ids: string[]): string[] {
  return ids.map(id => ins.items.find(i => i.id === id)?.label.zh ?? id)
}

// ---- study settings (shared by the mini-program and the web console) ------------

export interface ChecklistTick { by: string; at: string }
export interface EproConfig {
  study_code: string
  instrument_version: string
  instrument_language: string
  instrument_licensed: boolean
  alert_rule_version: string
  consent_version: string
  ethics_approval_no: string
  ethics_approval_date: string
  checklist: Record<string, ChecklistTick>
  real_enrollment_enabled: boolean
  real_enrollment_changed_by: string
  real_enrollment_changed_at: string
}
export interface ConfigView { project_id: string; config: EproConfig; checklist_keys: string[]; missing_preconditions: string[]; can_edit: boolean }

export const CHECKLIST_TEXT: Record<string, string> = {
  license: "已取得 MDASI-C 使用授权",
  itemText: "题目文字已换成授权版本并核对",
  ethics: "伦理委员会已批准",
  protocolV11: "研究方案 v1.1 已定稿",
  consentForm: "知情同意书已定稿",
  alertSop: "预警处理 SOP 已培训到位",
  notDiagnostic: "已告知患者：本记录不用于诊断",
  linkSecurity: "随访链接安全已评估",
  serverSecurity: "服务器安全已评估",
  withdrawalRule: "退出研究规则已确认",
  piSignoff: "主要研究者（PI）已签字",
}

const CONFIG_FIELD_TEXT: Record<string, string> = {
  instrument_licensed: "量表授权",
  instrument_version: "量表版本（不能是占位版本）",
  consent_version: "知情同意书版本",
  ethics_approval_no: "伦理批件号",
  ethics_approval_date: "伦理批准日期",
}

/** What still blocks real enrolment, in words. */
export function preconditionText(key: string): string {
  if (key.startsWith("checklist.")) return `清单：${CHECKLIST_TEXT[key.slice(10)] ?? key.slice(10)}`
  return CONFIG_FIELD_TEXT[key] ?? key
}
