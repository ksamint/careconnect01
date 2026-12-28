// Data protection (design B): what each department (project unit) can and cannot see, and the
// person's own consents for recall messages and research use, per record.

import { api, ensureLogin, toast } from "../../lib/api"
import type { ConsentView } from "../../lib/clinic"
import { mascotUri } from "../../lib/mascot"
import { homeModel, mascotColors, themeStyle } from "../../lib/view"
import type { Theme } from "../../lib/types"

const HINT: Record<ConsentView["kind"], string> = {
  recall: "到期复查、补位等提醒；关掉后科室不会主动联系你做回访",
  research: "去掉姓名、电话后用于科室的研究；默认关闭，随时可以关掉",
  reminder: "就诊前一天和就诊当天提醒你别忘了；关掉后这个科室的预约不再提醒",
}

interface Unit {
  recordId: string
  recordNo: string
  title: string
  place: string
  icon: string
  team: string
  consents: { kind: ConsentView["kind"]; label: string; granted: boolean; hint: string; at: string }[]
}

Page({
  data: {
    style: themeStyle("peach"),
    mascot: "",
    okColor: "#2F7A5F",
    loading: true,
    person: "",
    units: [] as Unit[],
    promises: [
      { i: "🔒", t: "只用于你的诊疗", d: "不卖给任何人，也不用于广告" },
      { i: "🏥", t: "按科室分开", d: "一个科室看不到你在其他科室的资料" },
      { i: "🙈", t: "敏感信息遮挡", d: "手机号在医护列表中只显示部分数字" },
      { i: "📝", t: "每次修改都有记录", d: "谁在什么时候改了什么，都会留痕" },
    ],
  },

  onLoad(q: Record<string, string | undefined>) {
    const theme = (wx.getStorageSync("careconnect:theme") || "peach") as Theme
    this.setData({ person: q.person ?? "", style: themeStyle(theme), mascot: mascotUri(mascotColors(theme), "calm", "shield") })
    this.load()
  },

  async load(): Promise<void> {
    try {
      await ensureLogin()
      const home = await api.home(this.data.person || undefined)
      const model = homeModel(home, new Date().getHours())
      const units: Unit[] = []
      for (const c of model.care) {
        const consents = await api.consents(c.recordId)
        units.push({
          recordId: c.recordId, recordNo: c.recordNo, title: c.title, place: c.place, icon: c.icon,
          team: c.doctors.map(d => d.name).join("、") || "暂无",
          consents: consents.map(x => ({ kind: x.kind, label: x.label, granted: x.granted, hint: HINT[x.kind], at: x.at ? `${x.at.slice(0, 10)} 更新` : "" })),
        })
      }
      this.setData({ loading: false, units, style: model.themeStyle })
    } catch (e) {
      this.setData({ loading: false })
      toast(e)
    }
  },

  async toggle(e: WechatMiniprogram.SwitchChange) {
    const { record, kind } = e.currentTarget.dataset as { record: string; kind: ConsentView["kind"] }
    try {
      await api.setConsent(record, kind, e.detail.value)
      wx.showToast({ title: e.detail.value ? "已授权" : "已关闭", icon: "success" })
      this.load()
    } catch (err) {
      toast(err)
      this.load()
    }
  },
})
