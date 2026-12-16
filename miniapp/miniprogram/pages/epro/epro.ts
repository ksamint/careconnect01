// 症状记录 (oncology symptom self-report). Rewrite of the h5 study page
// `/patient/assessment` (SurveyRunner): overview of due and past visits, then one
// item per screen with 0–10 buttons, autosaved drafts, a review list and submit.
// Staff open it with `staff=1&cycle=&visit=` to enter a paper or phone form.

import { ApiFailure, api, ensureLogin, epro, instrument, toast } from "../../lib/api"
import { themeStyle } from "../../lib/view"
import type { SubmitBody } from "../../lib/api"
import { ALERT_TEXT, answer, diaryModel, emptyResponses, itemScreen, localAlert, restoreDraft, reviewRows, visitTitle } from "../../lib/epro"
import type { DiaryModel, Instrument, ItemScreen, RunnerState } from "../../lib/epro"

type Mode = "overview" | "run" | "review" | "done"

interface Target { cycleNo: number; label: string; key: string; title: string }

let ins: Instrument | null = null
let runner: RunnerState | null = null
let target: Target | null = null
let clientId = ""

const newClientId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

Page({
  data: {
    loading: true,
    error: "",
    style: themeStyle("companion"),
    mode: "overview" as Mode,
    record: "",
    staff: false,
    model: null as DiaryModel | null,
    screen: null as ItemScreen | null,
    title: "",
    review: [] as ReturnType<typeof reviewRows>,
    missing: 0,
    busy: false,
    result: null as { alert: string; tone: string; safety: string; answered: string } | null,
  },

  onLoad(options: Record<string, string | undefined>) {
    this.setData({ record: options.record ?? "", staff: options.staff === "1" })
    if (options.staff === "1" && options.cycle && options.visit) {
      this.pendingStaffTarget = { cycleNo: Number(options.cycle), label: options.visit }
    }
  },

  pendingStaffTarget: null as { cycleNo: number; label: string } | null,

  onShow() {
    if (this.data.mode === "overview") this.load()
  },

  async load(): Promise<void> {
    try {
      await ensureLogin()
      const [i, diary, me] = await Promise.all([instrument(), epro.diary(this.data.record), api.me()])
      ins = i
      this.setData({ loading: false, error: "", model: diaryModel(diary, i), style: themeStyle(me.account.theme) })
      wx.setNavigationBarTitle({ title: this.data.staff ? `代录 · ${diary.code}` : "症状记录" })
      const t = this.pendingStaffTarget
      if (t) {
        this.pendingStaffTarget = null
        await this.begin({ cycleNo: t.cycleNo, label: t.label, key: `${diary.record_id}:${t.cycleNo}:${t.label}`, title: visitTitle(t.cycleNo, t.label, i) })
      }
    } catch (e) {
      this.setData({ loading: false, error: e instanceof Error ? e.message : String(e) })
    }
  },

  async start() {
    const p = this.data.model?.pending
    if (!p || !ins) return
    await this.begin({ cycleNo: p.cycleNo, label: p.label, key: p.key, title: p.title })
  },

  async begin(t: Target) {
    if (!ins) return
    target = t
    clientId = newClientId()
    let restored: RunnerState | null = null
    try {
      const d = await epro.draft(t.key)
      restored = d ? restoreDraft(ins, d.data) : null
    } catch {
      restored = null
    }
    runner = restored ?? { index: 0, responses: emptyResponses(ins), startedAt: new Date().toISOString() }
    if (restored) wx.showToast({ title: "已恢复上次未完成的填写", icon: "none" })
    this.show()
  },

  show() {
    if (!ins || !runner || !target) return
    const screen = itemScreen(ins, runner)
    if (screen) {
      this.setData({ mode: "run", screen, title: target.title })
      return
    }
    const review = reviewRows(ins, runner.responses)
    this.setData({ mode: "review", screen: null, title: target.title, review, missing: review.filter(r => r.missing).length })
  },

  save() {
    if (!runner || !target) return
    epro.saveDraft(target.key, runner).catch(() => undefined)
  },

  pick(e: WechatMiniprogram.BaseEvent) {
    if (!ins || !runner) return
    runner = answer(runner, ins, Number(e.currentTarget.dataset.value))
    this.save()
    this.show()
  },

  skip() {
    if (!ins || !runner) return
    runner = answer(runner, ins, null)
    this.save()
    this.show()
  },

  back() {
    if (!runner) return
    if (runner.index === 0) return this.leave()
    runner = { ...runner, index: runner.index - 1 }
    this.show()
  },

  edit(e: WechatMiniprogram.BaseEvent) {
    if (!runner) return
    runner = { ...runner, index: Number(e.currentTarget.dataset.index) }
    this.show()
  },

  leave() {
    this.setData({ mode: "overview", screen: null })
    this.load()
  },

  async submit() {
    if (!ins || !runner || !target || this.data.busy) return
    let staffMode: Pick<SubmitBody, "mode" | "filler"> = {}
    if (this.data.staff) {
      const pick = await new Promise<number | null>(resolve =>
        wx.showActionSheet({ itemList: ["纸质问卷 · 患者本人填写", "纸质问卷 · 家属代填", "电话访问 · 患者本人回答", "电话访问 · 家属代答"], success: r => resolve(r.tapIndex), fail: () => resolve(null) }),
      )
      if (pick === null) return
      staffMode = { mode: pick < 2 ? "paper" : "phone", filler: pick % 2 === 0 ? "self" : "proxy" }
    }
    this.setData({ busy: true })
    const started = Date.parse(runner.startedAt)
    try {
      const res = await epro.submit(this.data.record, {
        cycle_no: target.cycleNo,
        visit_label: target.label,
        responses: runner.responses,
        completed_at: new Date().toISOString(),
        client_id: clientId,
        ...(Number.isFinite(started) && !this.data.staff ? { duration_sec: Math.round((Date.now() - started) / 1000) } : {}),
        ...staffMode,
      })
      const a = ALERT_TEXT[res.submission.alert]
      this.setData({
        mode: "done",
        busy: false,
        result: { alert: a.text, tone: a.tone, safety: res.safety ?? "", answered: `已答 ${res.submission.answered}/${ins.items.length} 项` },
      })
      runner = null
    } catch (e) {
      this.setData({ busy: false })
      if (e instanceof ApiFailure && e.code === "already_submitted") {
        wx.showModal({ title: "该时点已提交", content: "如需修改，请联系研究护士。", showCancel: false })
        return
      }
      // Network failures keep the draft and the same client id, so a retry cannot double-submit.
      toast(e)
      if (e instanceof ApiFailure && e.status === 0 && runner) {
        const level = localAlert(ins, runner.responses)
        if (level === "high") wx.showModal({ title: "提交未成功", content: "您有症状达到 7 分或以上，如症状严重请直接联系医生或去急诊。网络恢复后请再次提交。", showCancel: false })
      }
    }
  },

  finish() {
    this.setData({ mode: "overview", result: null })
    if (this.data.staff) wx.navigateBack()
    else this.load()
  },
})
