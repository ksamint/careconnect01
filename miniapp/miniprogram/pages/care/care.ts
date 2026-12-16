// One project the person is recorded in: org, department (科室) and its care team.

import { api, ensureLogin, toast } from "../../lib/api"
import { homeModel, themeStyle } from "../../lib/view"
import type { CareCard } from "../../lib/view"

Page({
  data: { style: themeStyle("companion"), card: null as CareCard | null, missing: false },

  async onLoad(options: Record<string, string | undefined>) {
    try {
      await ensureLogin()
      const home = await api.home(options.person || undefined)
      const model = homeModel(home, new Date().getHours())
      const card = model.care.find(c => c.recordId === options.record) ?? null
      this.setData({ style: model.themeStyle, card, missing: !card })
      if (card) wx.setNavigationBarTitle({ title: card.title })
    } catch (e) {
      toast(e)
    }
  },
})
