// 受试者详情 (staff): visits by cycle, answers with revisions and verification,
// alerts to act on, contacts and missed visits. Actions here: schedule the next
// cycle, enter a paper/phone form, log a contact, mark a visit missed, record
// what was done about an alert, withdraw; revise answers (signature PIN), a second
// person's blind re-entry of paper and phone forms, and (admins) hide from the list.
// Study settings live in the web console.

import { ensureLogin, epro, api, instrument, toast } from "../../lib/api"
import { ACTION_TEXT, ALERT_TEXT, CHANNEL_TEXT, MODE_TEXT, VISIT_STATUS_TEXT, visitTitle } from "../../lib/epro"
import type { ActionType, Channel, Instrument, ParticipantDetail } from "../../lib/epro"
import { themeStyle } from "../../lib/view"

const ACTIONS: ActionType[] = ["teleConsult", "pathwayUpdate", "medicationAdjust", "adviceOnly"]
const CHANNELS: Channel[] = ["push_am", "push_pm", "phone"]

let detail: ParticipantDetail | null = null
let ins: Instrument | null = null

function ask(title: string, placeholder: string): Promise<string | null> {
  return new Promise(resolve =>
    wx.showModal({ title, editable: true, placeholderText: placeholder, success: r => resolve(r.confirm ? (r.content ?? "").trim() : null), fail: () => resolve(null) }),
  )
}

function sheet(items: string[]): Promise<number | null> {
  return new Promise(resolve => wx.showActionSheet({ itemList: items, success: r => resolve(r.tapIndex), fail: () => resolve(null) }))
}

function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number)
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days)).toISOString().slice(0, 10)
}

Page({
  data: {
    loading: true,
    error: "",
    style: themeStyle("companion"),
    record: "",
    head: null as null | { name: string; code: string; recordNo: string; demo: boolean; status: string; consent: string; completeness: string },
    cycles: [] as { no: number; date: string; rdi: string; visits: { key: string; label: string; status: string; tone: string; when: string; sub: string; alert: string; alertTone: string; subId: string; canEnter: boolean; canVerify: boolean; contacts: number }[] }[],
    isAdmin: false,
    alerts: [] as { id: string; title: string; alert: string; tone: string; top: string }[],
    log: [] as { key: string; text: string; sub: string }[],
    withdrawn: false,
  },

  onLoad(options: Record<string, string | undefined>) {
    this.setData({ record: options.record ?? "" })
  },

  onShow() {
    this.load()
  },

  async load(): Promise<void> {
    try {
      await ensureLogin()
      const [i, d, me] = await Promise.all([instrument(), epro.detail(this.data.record), api.me()])
      ins = i
      detail = d
      this.render(d, i)
      this.setData({ loading: false, error: "", style: themeStyle(me.account.theme) })
    } catch (e) {
      this.setData({ loading: false, error: e instanceof Error ? e.message : String(e) })
    }
  },

  render(d: ParticipantDetail, i: Instrument) {
    const label = (id: string) => i.items.find(x => x.id === id)?.label.zh ?? id
    const cycles = d.diary.cycles.map(c => {
      const crf = d.cycles.find(x => x.cycle_no === c.cycle_no)
      return {
        no: c.cycle_no,
        date: c.infusion_date,
        rdi: crf?.rdi != null ? `RDI ${crf.rdi}` : "",
        visits: c.visits.map(v => {
          const s = v.submission
          const st = VISIT_STATUS_TEXT[v.status]
          return {
            key: `${c.cycle_no}:${v.label}`,
            label: v.label,
            status: st.text,
            tone: st.tone,
            when: `${v.window_from}～${v.window_to}`,
            sub: s
              ? `${s.completed_at.slice(0, 16).replace("T", " ")} · ${MODE_TEXT[s.mode]}${s.filler === "proxy" ? "（代填）" : ""} · 已答 ${s.answered}${s.revised ? " · 已修订" : ""}${s.verified ? " · 已核对" : ""}${s.in_window ? "" : " · 窗口外"}`
              : v.contacts ? `已联系 ${v.contacts} 次` : "",
            alert: s && s.alert !== "none" ? ALERT_TEXT[s.alert].text : "",
            alertTone: s ? ALERT_TEXT[s.alert].tone : "muted",
            subId: s?.id ?? "",
            canEnter: !s && v.status !== "upcoming" && d.diary.can_submit,
            canVerify: !!s && s.mode !== "electronic" && !s.verified,
            contacts: v.contacts,
          }
        }),
      }
    })
    const alerts = d.submissions
      .filter(s => s.alert !== "none" && s.actions.length === 0)
      .map(s => {
        const top = Object.entries(s.responses)
          .filter(([k, v]) => k.startsWith("s") && typeof v === "number" && v >= i.alert_rule.medium)
          .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
          .map(([k, v]) => `${label(k)} ${v}`)
          .join("、")
        return { id: s.id, title: visitTitle(s.cycle_no, s.visit_label, i), alert: ALERT_TEXT[s.alert].text, tone: ALERT_TEXT[s.alert].tone, top }
      })
    const log = [
      ...d.submissions.flatMap(s => s.actions.map(a => ({ key: a.id, at: a.at, text: `预警处理：${ACTION_TEXT[a.type]}${a.follow_up ? "（需随访）" : ""}`, sub: `${a.by} · ${a.notes}` }))),
      ...d.submissions.flatMap(s => s.revisions.map(r => ({ key: r.id, at: r.edited_at, text: `修订 第 ${s.cycle_no} 周期 ${s.visit_label}`, sub: `${r.edited_by} · ${r.reason}` }))),
      ...d.contacts.map(c => ({ key: c.id, at: c.at, text: `联系 第 ${c.cycle_no} 周期 ${c.visit_label} · ${CHANNEL_TEXT[c.channel]} · ${c.reached ? "已联系上" : "未联系上"}`, sub: `${c.by}${c.note ? " · " + c.note : ""}` })),
      ...d.missed.map(m => ({ key: m.id, at: m.at, text: `标记缺失 第 ${m.cycle_no} 周期 ${m.visit_label}`, sub: `${m.by} · ${m.reason}` })),
    ]
      .sort((a, b) => b.at.localeCompare(a.at))
      .map(({ key, at, text, sub }) => ({ key, text, sub: `${at.slice(0, 16).replace("T", " ")} · ${sub}` }))
    this.setData({
      head: {
        name: d.diary.person_name + (d.alias ? `（${d.alias}）` : ""),
        code: d.diary.code,
        recordNo: d.diary.record_no,
        demo: d.diary.synthetic,
        status: d.diary.status === "withdrawn" ? `已退出：${d.withdraw_reason}` : "随访中",
        consent: `知情同意 ${d.consent_version || "（版本未登记）"} · ${d.consent_at.slice(0, 10)}`,
        completeness: `CRF 完整度：人口学 ${d.completeness.demographics}% · 临床 ${d.completeness.clinical}%`,
      },
      cycles,
      alerts,
      log,
      withdrawn: d.diary.status === "withdrawn",
      isAdmin: d.my_role === "admin",
    })
  },

  /** Revise (prefilled, reason + PIN) or verify (blind re-entry) one submission. */
  subAction(e: WechatMiniprogram.BaseEvent) {
    const { id, key, action } = e.currentTarget.dataset as { id: string; key: string; action: "revise" | "verify" }
    const [cycle, visit] = key.split(":")
    wx.navigateTo({ url: `/pages/epro/epro?record=${this.data.record}&staff=1&action=${action}&submission=${id}&cycle=${cycle}&visit=${visit}` })
  },

  async hide() {
    const reason = await ask("从随访名单中隐藏", "原因（记入审计，可在网页工作台恢复）")
    if (!reason) return
    try {
      await epro.hide(this.data.record, reason)
      wx.showToast({ title: "已隐藏", icon: "success" })
      wx.navigateBack()
    } catch (e) {
      toast(e)
    }
  },

  async addCycle() {
    if (!detail) return
    const last = detail.cycles[detail.cycles.length - 1]
    const suggestion = last ? addDays(last.infusion_date, 21) : detail.diary.today
    const date = await ask(`安排第 ${(last?.cycle_no ?? 0) + 1} 周期输注日期`, `年-月-日，如 ${suggestion}`)
    if (date === null) return
    const day = date || suggestion
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return toast("日期格式应为 年-月-日")
    try {
      const cycles = [...detail.cycles.map(c => ({ cycle_no: c.cycle_no, infusion_date: c.infusion_date, outcome: c.outcome })), { cycle_no: (last?.cycle_no ?? 0) + 1, infusion_date: day }]
      const d = await epro.scheduleCycles(this.data.record, cycles)
      detail = d
      if (ins) this.render(d, ins)
      wx.showToast({ title: "已安排", icon: "success" })
    } catch (e) {
      toast(e)
    }
  },

  enter(e: WechatMiniprogram.BaseEvent) {
    const [cycle, visit] = String(e.currentTarget.dataset.key ?? "").split(":")
    wx.navigateTo({ url: `/pages/epro/epro?record=${this.data.record}&staff=1&cycle=${cycle}&visit=${visit}` })
  },

  async visitMenu(e: WechatMiniprogram.BaseEvent) {
    const [cycle, visit] = String(e.currentTarget.dataset.key ?? "").split(":")
    const cycleNo = Number(cycle)
    if (!visit) return
    const pick = await sheet(["记录一次联系", "标记为缺失"])
    try {
      if (pick === 0) {
        const ch = await sheet(CHANNELS.map(c => CHANNEL_TEXT[c]))
        if (ch === null) return
        const reached = await sheet(["已联系上", "未联系上"])
        if (reached === null) return
        const channel = CHANNELS[ch] ?? "phone"
        await epro.contact(this.data.record, { cycle_no: cycleNo, visit_label: visit, channel, reached: reached === 0 })
      } else if (pick === 1) {
        const reason = await ask("缺失原因", "如：住院，无法填写")
        if (!reason) return
        await epro.missed(this.data.record, { cycle_no: cycleNo, visit_label: visit, reason })
      } else return
      wx.showToast({ title: "已记录", icon: "success" })
      this.load()
    } catch (err) {
      toast(err)
    }
  },

  async handle(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id ?? "")
    const pick = await sheet(ACTIONS.map(a => ACTION_TEXT[a]))
    if (pick === null) return
    const notes = await ask("处理说明", "如：电话随访，建议按时服用止痛药")
    if (notes === null) return
    const follow = await sheet(["需要后续随访", "不需要"])
    if (follow === null) return
    try {
      await epro.action(id, { type: ACTIONS[pick] ?? "adviceOnly", notes, follow_up: follow === 0 })
      wx.showToast({ title: "已记录", icon: "success" })
      this.load()
    } catch (err) {
      toast(err)
    }
  },

  async withdraw() {
    const reason = await ask("退出研究", "退出原因（必填）")
    if (!reason) return
    try {
      const d = await epro.withdraw(this.data.record, reason)
      detail = d
      if (ins) this.render(d, ins)
    } catch (e) {
      toast(e)
    }
  },
})
