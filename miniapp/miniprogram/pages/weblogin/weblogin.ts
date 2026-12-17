// Confirm signing in to the CareConnect web portal after scanning its QR code.
// The phone shows which browser asked, so a code someone else put in front of
// the person (to sign *their* browser in as this person) is easy to refuse.

import { ApiFailure, api, ensureLogin, toast } from "../../lib/api"
import { themeStyle } from "../../lib/view"

Page({
  data: {
    style: themeStyle("companion"),
    id: "",
    loading: true,
    error: "",
    device: "",
    asked: "",
    name: "",
    state: "confirm" as "confirm" | "approved" | "denied",
    busy: false,
  },

  async onLoad(options: Record<string, string | undefined>) {
    const id = options.id ?? ""
    this.setData({ id })
    try {
      await ensureLogin()
      const [view, me] = await Promise.all([api.webScan(id), api.me()])
      this.setData({
        loading: false,
        style: themeStyle(me.account.theme),
        device: view.device,
        asked: view.created_at.slice(11, 16),
        name: me.self_person.name || "你",
      })
    } catch (e) {
      const msg = e instanceof ApiFailure && e.code === "ticket_expired" ? "二维码已过期，请在电脑上刷新后重新扫描" : e instanceof Error ? e.message : String(e)
      this.setData({ loading: false, error: msg })
    }
  },

  async approve() {
    if (this.data.busy) return
    this.setData({ busy: true })
    try {
      await api.webApprove(this.data.id)
      this.setData({ state: "approved", busy: false })
    } catch (e) {
      this.setData({ busy: false })
      toast(e)
    }
  },

  async deny() {
    try {
      await api.webDeny(this.data.id)
    } catch {
      /* already gone: nothing to cancel */
    }
    this.setData({ state: "denied" })
  },

  close() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: "/pages/home/home" }) })
  },
})
