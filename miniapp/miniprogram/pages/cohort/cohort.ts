// 随访名单: an oncology project's participants, open alerts and overdue visits
// first. Researchers see study codes only (de-identified) and cannot open records.

import { api, ensureLogin, epro, instrument } from "../../lib/api"
import { cohortItems } from "../../lib/epro"
import type { CohortItem } from "../../lib/epro"
import { roleLabel, themeStyle } from "../../lib/view"

Page({
  data: {
    loading: true,
    error: "",
    style: themeStyle("companion"),
    project: "",
    title: "",
    role: "",
    deidentified: false,
    realEnrollment: false,
    items: [] as CohortItem[],
    hidden: [] as { record_id: string; code: string; hidden_at: string; hidden_reason: string }[],
  },

  onLoad(options: Record<string, string | undefined>) {
    this.setData({ project: options.project ?? "" })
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
      const [ins, cohort, me] = await Promise.all([instrument(), epro.cohort(this.data.project), api.me()])
      wx.setNavigationBarTitle({ title: cohort.project_name })
      this.setData({
        loading: false,
        error: "",
        style: themeStyle(me.account.theme),
        title: cohort.project_name,
        role: roleLabel(cohort.my_role),
        deidentified: cohort.deidentified,
        realEnrollment: cohort.real_enrollment_enabled,
        items: cohortItems(cohort, ins),
        hidden: cohort.hidden,
      })
    } catch (e) {
      this.setData({ loading: false, error: e instanceof Error ? e.message : String(e) })
    }
  },

  open(e: WechatMiniprogram.BaseEvent) {
    if (this.data.deidentified) return
    wx.navigateTo({ url: `/pages/participant/participant?record=${String(e.currentTarget.dataset.id ?? "")}` })
  },
})
