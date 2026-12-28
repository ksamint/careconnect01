// Home (design B): 小暖 greets the person and shows their own health status first, then a
// mood check-in, today's to-dos, and the care teams of every project they are recorded in.
// Each family member can have their own theme; switching member switches the whole look.

import { ApiFailure, api, ensureLogin, toast } from "../../lib/api"
import { MOODS, accessoryFor, mascotUri } from "../../lib/mascot"
import type { MoodKey } from "../../lib/mascot"
import { homeModel, mascotColors, scanTarget, themeStyle } from "../../lib/view"
import type { HomeModel } from "../../lib/view"

const LOGGABLE = [
  { code: "bp_sys", name: "收缩压 (mmHg)" },
  { code: "bp_dia", name: "舒张压 (mmHg)" },
  { code: "heart_rate", name: "心率 (次/分)" },
  { code: "glucose", name: "血糖 (mmol/L)" },
  { code: "weight", name: "体重 (kg)" },
  { code: "sleep", name: "睡眠 (小时)" },
]

const today = (): string => {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
const moodKey = (personId: string) => `careconnect:mood:${personId}:${today()}`

Page({
  data: {
    loading: true,
    error: "",
    personId: "",
    model: null as HomeModel | null,
    style: themeStyle("peach"),
    mascot: mascotUri(mascotColors("peach"), "happy"),
    mascotCalm: mascotUri(mascotColors("peach"), "calm"),
    mascotShield: mascotUri(mascotColors("peach"), "calm", "shield"),
    moods: MOODS,
    mood: "" as MoodKey | "",
    reply: "",
    reach: false,
    eproPath: "",
  },

  onShow() {
    this.load()
  },

  onPullDownRefresh() {
    this.load().finally(() => wx.stopPullDownRefresh())
  },

  async load(): Promise<void> {
    try {
      await ensureLogin()
      const home = await api.home(this.data.personId || undefined)
      const model = homeModel(home, new Date().getHours(), today())
      const saved = (wx.getStorageSync(moodKey(home.person.id)) || "") as MoodKey | ""
      const eproPath = model.care.find(c => c.action?.open && c.careLine === "oncology_epro")?.action?.path ?? ""
      wx.setStorageSync("careconnect:theme", model.theme)
      this.setData({ loading: false, error: "", model, style: model.themeStyle, eproPath })
      this.paint(saved)
    } catch (e) {
      if (e instanceof ApiFailure && e.code === "not_found" && this.data.personId) {
        this.setData({ personId: "" })
        return this.load()
      }
      this.setData({ loading: false, error: e instanceof Error ? e.message : String(e) })
    }
  },

  /** 小暖's face and words follow the mood when one is picked, else the health status. */
  paint(key: MoodKey | "") {
    const model = this.data.model
    if (!model) return
    const colors = mascotColors(model.theme)
    const acc = accessoryFor(model.relation, model.care.map(c => c.careLine))
    const mood = MOODS.find(m => m.key === key)
    this.setData({
      mood: key,
      reply: mood?.reply ?? "",
      reach: mood?.reach ?? false,
      mascot: mascotUri(colors, mood?.face ?? model.face, acc),
      mascotCalm: mascotUri(colors, "calm", acc),
      mascotShield: mascotUri(colors, "calm", "shield"),
    })
  },

  pickMood(e: WechatMiniprogram.BaseEvent) {
    const key = String(e.currentTarget.dataset.key ?? "") as MoodKey
    const model = this.data.model
    if (!model) return
    const person = model.persons.find(p => p.active)?.id ?? ""
    if (person) wx.setStorageSync(moodKey(person), key)
    this.paint(key)
  },

  contactTeam() {
    const first = this.data.model?.care[0]
    if (!first) return toast("还没有建档的科室。紧急情况请拨打 120。")
    wx.navigateTo({ url: `/pages/care/care?record=${first.recordId}&person=${this.data.personId}` })
  },

  openEpro() {
    if (this.data.eproPath) wx.navigateTo({ url: this.data.eproPath })
  },

  pickPerson(e: WechatMiniprogram.BaseEvent) {
    this.setData({ personId: String(e.currentTarget.dataset.id ?? ""), mood: "", reply: "", reach: false })
    this.load()
  },

  logVital() {
    const model = this.data.model
    if (!model) return
    const personId = model.persons.find(p => p.active)?.id ?? ""
    wx.showActionSheet({
      itemList: LOGGABLE.map(v => v.name),
      success: ({ tapIndex }) => {
        const v = LOGGABLE[tapIndex]
        if (!v) return
        wx.showModal({
          title: `记录${v.name}`,
          editable: true,
          placeholderText: "输入数值",
          success: async r => {
            if (!r.confirm) return
            const value = Number((r.content ?? "").trim())
            if (!Number.isFinite(value)) return toast("请输入数字")
            try {
              await api.addObservation(personId, v.code, value)
              wx.showToast({ title: "已记录", icon: "success" })
              this.load()
            } catch (err) {
              toast(err)
            }
          },
        })
      },
    })
  },

  openCare(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id ?? "")
    wx.navigateTo({ url: `/pages/care/care?record=${id}&person=${this.data.personId}` })
  },

  openPath(e: WechatMiniprogram.BaseEvent) {
    const path = String(e.currentTarget.dataset.path ?? "")
    if (path) wx.navigateTo({ url: path })
  },

  openAction(e: WechatMiniprogram.BaseEvent) {
    const { path, open } = e.currentTarget.dataset as { path?: string; open?: boolean }
    if (path && open) wx.navigateTo({ url: path })
  },

  openProfile() {
    wx.navigateTo({ url: "/pages/profile/profile" })
  },

  openPrivacy() {
    wx.navigateTo({ url: `/pages/privacy/privacy?person=${this.data.personId}` })
  },

  openStaff() {
    wx.navigateTo({ url: "/pages/staff/staff" })
  },

  scanInvite() {
    wx.scanCode({
      onlyFromCamera: false,
      success: r => {
        // A web sign-in code, or an invitation poster (mini-program page or token link).
        const target = scanTarget(r.result || "", r.path || "")
        if (!target) return toast("这不是 CareConnect 的二维码")
        if (target.kind === "login") wx.navigateTo({ url: `/pages/weblogin/weblogin?id=${target.id}` })
        else wx.navigateTo({ url: `/pages/invite/invite?t=${target.token}` })
      },
    })
  },
})
