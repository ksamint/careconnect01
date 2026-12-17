// Self profile, family members and theme.

import { api, ensureLogin, logout, toast } from "../../lib/api"
import { RELATION_LABEL, THEMES, THEME_ORDER, profileError, themeStyle, validPin } from "../../lib/view"
import { epro } from "../../lib/api"
import type { Theme } from "../../lib/types"

const today = () => new Date().toISOString().slice(0, 10)
const SEXES = [{ value: "female", label: "女" }, { value: "male", label: "男" }]
const RELATIONS = ["child", "parent", "spouse", "other"]

Page({
  data: {
    style: themeStyle("companion"),
    theme: "companion" as Theme,
    themes: THEME_ORDER.map(t => ({ id: t, label: THEMES[t].label, color: THEMES[t].accent })),
    sexLabels: SEXES.map(s => s.label),
    relationLabels: RELATIONS.map(r => RELATION_LABEL[r]),
    profile: { name: "", sex: "", birth_date: "", phone: "" },
    family: [] as { id: string; name: string; relation: string }[],
    adding: false,
    draft: { relation: "child", name: "", sex: "", birth_date: "" },
    roles: [] as { label: string }[],
    canSign: false,
    pin: { current: "", next: "", again: "" },
  },

  onLoad(options: Record<string, string | undefined>) {
    if (options.add) this.setData({ adding: true })
    this.load()
  },

  async load() {
    try {
      await ensureLogin()
      const me = await api.me()
      const p = me.self_person
      this.setData({
        style: themeStyle(me.account.theme),
        theme: me.account.theme,
        profile: { name: p.name, sex: p.sex, birth_date: p.birth_date, phone: p.phone },
        family: me.persons.filter(x => x.relation !== "self").map(x => ({ id: x.id, name: x.name, relation: RELATION_LABEL[x.relation] ?? "" })),
        canSign: me.roles.some(r => r.role !== "researcher"),
        roles: me.roles.map(r => ({ label: `${r.org_name}${r.project_name ? ` · ${r.project_name}` : ""}（${r.role === "org_admin" ? "机构管理员" : r.role === "project_admin" ? "项目管理员" : "医护"}）` })),
      })
    } catch (e) {
      toast(e)
    }
  },

  onProfile(e: WechatMiniprogram.Input | WechatMiniprogram.PickerChange) {
    const key = String(e.currentTarget.dataset.key)
    let value = String(e.detail.value)
    if (key === "sex") value = SEXES[Number(value)]?.value ?? ""
    this.setData({ [`profile.${key}`]: value })
  },

  async saveProfile() {
    const err = profileError(this.data.profile, today())
    if (err) return toast(err)
    try {
      await api.updateProfile(this.data.profile)
      wx.showToast({ title: "已保存", icon: "success" })
    } catch (e) {
      toast(e)
    }
  },

  async pickTheme(e: WechatMiniprogram.BaseEvent) {
    const theme = String(e.currentTarget.dataset.id) as Theme
    try {
      await api.setTheme(theme)
      this.setData({ theme, style: themeStyle(theme) })
    } catch (err) {
      toast(err)
    }
  },

  onPin(e: WechatMiniprogram.Input) {
    this.setData({ [`pin.${String(e.currentTarget.dataset.key)}`]: e.detail.value })
  },

  /** Signature PIN: re-entered for revisions, study settings and real enrolment. */
  async savePin() {
    const { current, next, again } = this.data.pin
    if (!validPin(next)) return toast("签名密码须为 6 位数字")
    if (next !== again) return toast("两次输入的新密码不一致")
    try {
      await epro.setPin(current, next)
      this.setData({ pin: { current: "", next: "", again: "" } })
      wx.showToast({ title: "签名密码已保存", icon: "success" })
    } catch (e) {
      toast(e)
    }
  },

  toggleAdd() {
    this.setData({ adding: !this.data.adding })
  },

  onDraft(e: WechatMiniprogram.Input | WechatMiniprogram.PickerChange) {
    const key = String(e.currentTarget.dataset.key)
    let value = String(e.detail.value)
    if (key === "sex") value = SEXES[Number(value)]?.value ?? ""
    if (key === "relation") value = RELATIONS[Number(value)] ?? "other"
    this.setData({ [`draft.${key}`]: value })
  },

  async addPerson() {
    const d = this.data.draft
    const err = profileError({ ...d, phone: "13800000000" }, today())
    if (err) return toast(err)
    try {
      await api.addPerson(d)
      this.setData({ adding: false, draft: { relation: "child", name: "", sex: "", birth_date: "" } })
      this.load()
      if (getCurrentPages().length > 1) wx.navigateBack()
    } catch (e) {
      toast(e)
    }
  },

  async signOut() {
    await logout()
    wx.reLaunch({ url: "/pages/home/home" })
  },
})
