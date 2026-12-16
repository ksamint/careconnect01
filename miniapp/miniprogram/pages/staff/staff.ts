// Staff workbench. A colleague opens the mini-program, picks a project and
// shares an invitation card into a WeChat chat; admins can also create the
// long-lived QR poster for a project and open the approval queue.

import { api, ensureLogin, qrcodeImage, toast } from "../../lib/api"
import { staffProjects, themeStyle } from "../../lib/view"
import type { InvitationCreated } from "../../lib/types"

type StaffProject = ReturnType<typeof staffProjects>[number]

Page({
  data: {
    style: themeStyle("companion"),
    projects: [] as StaffProject[],
    pendingTotal: 0,
    canApprove: false,
    projectIndex: 0,
    inviteeName: "",
    card: null as InvitationCreated | null,
    qr: null as InvitationCreated | null,
    busy: false,
  },

  onShow() {
    this.load()
  },

  async load() {
    try {
      await ensureLogin()
      const [list, me] = await Promise.all([api.staffProjects(), api.me()])
      const projects = staffProjects(list)
      this.setData({
        style: themeStyle(me.account.theme),
        projects,
        pendingTotal: projects.reduce((n, p) => n + p.pending, 0),
        canApprove: list.some(m => m.can_approve),
      })
      if (!projects.length) toast("你还没有被加入任何项目")
    } catch (e) {
      toast(e)
    }
  },

  pickProject(e: WechatMiniprogram.PickerChange) {
    this.setData({ projectIndex: Number(e.detail.value), card: null, qr: null })
  },

  onName(e: WechatMiniprogram.Input) {
    this.setData({ inviteeName: e.detail.value })
  },

  async makeCard() {
    const p = this.data.projects[this.data.projectIndex]
    if (!p || this.data.busy) return
    this.setData({ busy: true })
    try {
      const card = await api.invite(p.id, { channel: "card", invitee_name: this.data.inviteeName.trim() })
      this.setData({ card })
    } catch (e) {
      toast(e)
    } finally {
      this.setData({ busy: false })
    }
  },

  async makeQr() {
    const p = this.data.projects[this.data.projectIndex]
    if (!p || this.data.busy) return
    this.setData({ busy: true })
    try {
      this.setData({ qr: await api.invite(p.id, { channel: "qr" }) })
    } catch (e) {
      toast(e)
    } finally {
      this.setData({ busy: false })
    }
  },

  async showQrImage() {
    const qr = this.data.qr
    if (!qr) return
    try {
      const file = await qrcodeImage(qr.token)
      wx.previewImage({ urls: [file] })
    } catch (e) {
      toast(e)
    }
  },

  copyQrScene() {
    const qr = this.data.qr
    if (qr) wx.setClipboardData({ data: `scene=${qr.share.scene} page=pages/invite/invite` })
  },

  async revokeCard() {
    const card = this.data.card
    if (!card) return
    try {
      await api.revoke(card.id)
      this.setData({ card: null })
      wx.showToast({ title: "已撤回", icon: "success" })
    } catch (e) {
      toast(e)
    }
  },

  openCohort() {
    const p = this.data.projects[this.data.projectIndex]
    if (p) wx.navigateTo({ url: `/pages/cohort/cohort?project=${p.id}` })
  },

  openReview() {
    wx.navigateTo({ url: "/pages/review/review" })
  },

  /** The share button sends the current card; it opens pages/invite/invite?t=… for the recipient. */
  onShareAppMessage() {
    const card = this.data.card
    if (!card) return { title: "CareConnect 健康", path: "/pages/home/home" }
    return { title: card.share.title, path: card.share.path }
  },
})
