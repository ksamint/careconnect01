// 症状记录 (oncology symptom self-report). Rewrite of the h5 study page
// `/patient/assessment` (SurveyRunner): overview of due and past visits, then one
// item per screen with 0–10 buttons, autosaved drafts, a review list and submit.
// Staff open it with `staff=1&cycle=&visit=` to enter a paper or phone form, with
// `action=revise&submission=` to correct answers (prefilled; reason and signature
// PIN), or `action=verify&submission=` for a second person's blind re-entry.

import { ApiFailure, api, ensureLogin, epro, instrument, toast } from "../../lib/api"
import { mascotColors, themeStyle } from "../../lib/view"
import { faceForScore, mascotUri, scoreLine } from "../../lib/mascot"
import type { Theme } from "../../lib/types"
import type { SubmitBody } from "../../lib/api"
import { ALERT_TEXT, answer, changeLines, diaryModel, emptyResponses, itemScreen, localAlert, mismatchLines, restoreDraft, reviewRows, visitTitle } from "../../lib/epro"
import { validPin } from "../../lib/view"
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
    style: themeStyle("peach"),
    mode: "overview" as Mode,
    record: "",
    staff: false,
    model: null as DiaryModel | null,
    screen: null as ItemScreen | null,
    theme: "peach" as Theme,
    /** 小暖 reacts to the score being chosen (patients only, not staff entering a form). */
    mascot: "",
    mascotLine: "",
    title: "",
    review: [] as ReturnType<typeof reviewRows>,
    missing: 0,
    busy: false,
    result: null as { alert: string; tone: string; safety: string; answered: string } | null,
    action: "" as "" | "revise" | "verify",
    submission: "",
    reason: "",
    pin: "",
    outcome: null as { title: string; tone: string; lines: string[] } | null,
  },

  onLoad(options: Record<string, string | undefined>) {
    const action = options.action === "revise" || options.action === "verify" ? options.action : ""
    this.setData({ record: options.record ?? "", staff: options.staff === "1", action, submission: options.submission ?? "" })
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
      const theme = ((wx.getStorageSync("careconnect:theme") as Theme) || me.account.theme) as Theme
      this.setData({ loading: false, error: "", model: diaryModel(diary, i), style: themeStyle(theme), theme })
      const verb = this.data.action === "revise" ? "修订" : this.data.action === "verify" ? "双人核对" : "代录"
      wx.setNavigationBarTitle({ title: this.data.staff ? `${verb} · ${diary.code}` : "症状记录" })
      const t = this.pendingStaffTarget
      if (t) {
        this.pendingStaffTarget = null
        const tt = { cycleNo: t.cycleNo, label: t.label, key: `${diary.record_id}:${t.cycleNo}:${t.label}`, title: visitTitle(t.cycleNo, t.label, i) }
        if (this.data.action) await this.beginStaffAction(tt)
        else await this.begin(tt)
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

  /** Revise starts on the review list with the current answers; verify starts blank. No drafts. */
  async beginStaffAction(t: Target) {
    if (!ins) return
    target = t
    if (this.data.action === "revise") {
      const d = await epro.detail(this.data.record)
      const s = d.submissions.find(x => x.id === this.data.submission)
      if (!s) {
        this.setData({ error: "找不到这次提交" })
        return
      }
      runner = { index: ins.items.length, responses: { ...s.responses }, startedAt: new Date().toISOString() }
    } else {
      runner = { index: 0, responses: emptyResponses(ins), startedAt: new Date().toISOString() }
    }
    this.show()
  },

  onField(e: WechatMiniprogram.Input) {
    this.setData({ [String(e.currentTarget.dataset.key)]: e.detail.value })
  },

  async submitStaffAction() {
    if (!ins || !runner || this.data.busy) return
    const id = this.data.submission
    if (this.data.action === "revise") {
      if (!this.data.reason.trim()) return toast("请填写修订原因")
      if (!validPin(this.data.pin)) return toast("请输入 6 位签名密码")
    }
    this.setData({ busy: true })
    try {
      let outcome: { title: string; tone: string; lines: string[] }
      if (this.data.action === "revise") {
        const r = await epro.revise(id, { responses: runner.responses, reason: this.data.reason.trim(), signature_pin: this.data.pin })
        outcome = { title: r.changes.length ? "修订已保存" : "没有改动", tone: "good", lines: changeLines(ins, r.changes) }
      } else {
        const r = await epro.verify(id, runner.responses)
        outcome = r.verified
          ? { title: "核对一致", tone: "good", lines: ["两次录入完全一致，已标记为已核对。"] }
          : { title: "核对不一致", tone: "bad", lines: [`以下 ${r.mismatches.length} 题与原录入不同，请对照纸质问卷后修订：`, ...mismatchLines(ins, r.mismatches)] }
      }
      runner = null
      this.setData({ busy: false, pin: "", mode: "done", outcome })
    } catch (e) {
      this.setData({ busy: false, pin: "" })
      toast(e)
    }
  },

  show() {
    if (!ins || !runner || !target) return
    const screen = itemScreen(ins, runner)
    if (screen) {
      const chosen = screen.buttons.find(b => b.selected)?.value ?? null
      this.setData({
        mode: "run", screen, title: target.title,
        mascot: mascotUri(mascotColors(this.data.theme), faceForScore(chosen)),
        mascotLine: scoreLine(chosen),
      })
      return
    }
    const review = reviewRows(ins, runner.responses)
    this.setData({ mode: "review", screen: null, title: target.title, review, missing: review.filter(r => r.missing).length })
  },

  save() {
    if (!runner || !target || this.data.action) return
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
    if (this.data.action) {
      wx.navigateBack()
      return
    }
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
        mascot: mascotUri(mascotColors(this.data.theme), res.submission.alert === "high" ? "worried" : res.submission.alert === "medium" ? "care" : "wow", res.submission.alert === "none" ? "heart" : ""),
        mascotLine: res.submission.alert === "high"
          ? "谢谢你告诉我们。护士已经收到提醒，会尽快联系你。"
          : res.submission.alert === "medium" ? "记下来了，医护复诊时会看到。" : "完成啦！坚持记录，医生能更好地照顾你。",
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
    this.setData({ mode: "overview", result: null, outcome: null })
    if (this.data.staff) wx.navigateBack()
    else this.load()
  },
})
