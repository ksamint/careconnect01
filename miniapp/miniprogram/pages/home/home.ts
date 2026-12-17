// Home: always opens on the signed-in person's own health status, then the
// care teams (one or more service doctors) of every project they are recorded in.

import { ApiFailure, api, ensureLogin, toast } from "../../lib/api"
import { homeModel, scanTarget, themeStyle } from "../../lib/view"
import type { HomeModel } from "../../lib/view"

const LOGGABLE = [
  { code: "bp_sys", name: "收缩压 (mmHg)" },
  { code: "bp_dia", name: "舒张压 (mmHg)" },
  { code: "heart_rate", name: "心率 (次/分)" },
  { code: "glucose", name: "血糖 (mmol/L)" },
  { code: "weight", name: "体重 (kg)" },
  { code: "sleep", name: "睡眠 (小时)" },
]

Page({
  data: {
    loading: true,
    error: "",
    personId: "",
    model: null as HomeModel | null,
    style: themeStyle("companion"),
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
      const model = homeModel(home, new Date().getHours())
      this.setData({ loading: false, error: "", model, style: model.themeStyle })
    } catch (e) {
      if (e instanceof ApiFailure && e.code === "not_found" && this.data.personId) {
        this.setData({ personId: "" })
        return this.load()
      }
      this.setData({ loading: false, error: e instanceof Error ? e.message : String(e) })
    }
  },

  pickPerson(e: WechatMiniprogram.BaseEvent) {
    this.setData({ personId: String(e.currentTarget.dataset.id ?? "") })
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

  openAction(e: WechatMiniprogram.BaseEvent) {
    const { path, open } = e.currentTarget.dataset as { path?: string; open?: boolean }
    if (path && open) wx.navigateTo({ url: path })
  },

  openProfile() {
    wx.navigateTo({ url: "/pages/profile/profile" })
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
