// Approval queue for org and project admins. Approving creates the patient
// record (建档) and can assign the responsible doctor from the care team.

import { api, ensureLogin, templates, toast } from "../../lib/api"
import { reviewItem, themeStyle } from "../../lib/view"
import type { ReviewItem } from "../../lib/view"
import type { ManagedProject, RequestView } from "../../lib/types"

Page({
  data: { style: themeStyle("companion"), items: [] as ReviewItem[], loaded: false },

  requests: [] as RequestView[],
  managed: [] as ManagedProject[],

  onShow() {
    this.load()
  },

  async load() {
    try {
      await ensureLogin()
      const [reqs, tpl, managed, me] = await Promise.all([api.queue("pending"), templates(), api.staffProjects(), api.me()])
      this.requests = reqs
      this.managed = managed
      const fieldsFor = (code: string) => tpl.templates.find(t => t.code === code)?.intake ?? []
      this.setData({
        style: themeStyle(me.account.theme),
        loaded: true,
        items: reqs.map(r => reviewItem(r, fieldsFor(r.project.template_code))),
      })
    } catch (e) {
      toast(e)
    }
  },

  approve(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id)
    const req = this.requests.find(r => r.id === id)
    if (!req) return
    const team = this.managed.find(m => m.project.id === req.project.id)?.care_team.filter(p => p.role === "doctor") ?? []
    const run = async (practitionerId?: string) => {
      try {
        const done = await api.approve(id, practitionerId)
        wx.showModal({ title: "已建档", content: `档案号 ${done.record?.record_no ?? ""}`, showCancel: false })
        this.load()
      } catch (err) {
        toast(err)
      }
    }
    if (team.length < 2) return void run()
    wx.showActionSheet({
      itemList: team.map(p => `${p.name} ${p.title}`),
      success: ({ tapIndex }) => void run(team[tapIndex]?.id),
    })
  },

  reject(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id)
    wx.showModal({
      title: "不通过原因",
      editable: true,
      placeholderText: "会显示给申请人",
      success: async r => {
        if (!r.confirm) return
        try {
          await api.reject(id, (r.content ?? "").trim())
          this.load()
        } catch (err) {
          toast(err)
        }
      },
    })
  },
})
