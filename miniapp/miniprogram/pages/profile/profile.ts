// Self profile, family members and theme.

import { api, ensureLogin, logout, toast } from "../../lib/api"
import { RELATION_LABEL, THEMES, THEME_ORDER, WARM_THEMES, mascotColors, profileError, themeStyle, validPin } from "../../lib/view"
import { accessoryFor, mascotUri } from "../../lib/mascot"
import { epro } from "../../lib/api"
import type { Theme } from "../../lib/types"

const today = () => new Date().toISOString().slice(0, 10)
const SEXES = [{ value: "female", label: "女" }, { value: "male", label: "男" }]
const RELATIONS = ["child", "parent", "spouse", "other"]

Page({
  data: {
    style: themeStyle("peach"),
    theme: "peach" as Theme,
    classic: THEME_ORDER.filter(t => !WARM_THEMES.includes(t)).map(t => ({ id: t, label: THEMES[t].label, accent: THEMES[t].accent })),
    warm: [] as { id: Theme; label: string; hint: string; bg: string; ink: string; sub: string; accent: string; mascot: string }[],
    members: [] as { id: string; name: string; relation: string; theme: Theme | "" }[],
    selfId: "",
    target: "",
    /** The chosen member's own theme ("" = follows the account's). */
    current: "" as Theme | "",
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
      const members = [
        { id: p.id, name: "我", relation: "self", theme: me.account.theme as Theme | "" },
        ...me.persons.filter(x => x.relation !== "self").map(x => ({ id: x.id, name: x.name || RELATION_LABEL[x.relation] || "", relation: x.relation as string, theme: x.theme })),
      ]
      const target = members.some(m => m.id === this.data.target) ? this.data.target : p.id
      this.setData({ members, selfId: p.id, target })
      this.paintThemes()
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

  /** Theme cards wear the chosen member's 小暖 (glasses for parents, a cap for children). */
  paintThemes() {
    const m = this.data.members.find(x => x.id === this.data.target)
    const acc = accessoryFor(m?.relation ?? "self")
    this.setData({
      current: m?.theme ?? "",
      warm: WARM_THEMES.map(t => ({
        id: t, label: THEMES[t].label, hint: THEMES[t].hint, bg: THEMES[t].bodySoft, ink: THEMES[t].ink, sub: THEMES[t].sub,
        accent: THEMES[t].accent, mascot: mascotUri(mascotColors(t), "happy", acc),
      })),
    })
  },

  pickTarget(e: WechatMiniprogram.BaseEvent) {
    this.setData({ target: String(e.currentTarget.dataset.id ?? "") })
    this.paintThemes()
  },

  async pickTheme(e: WechatMiniprogram.BaseEvent) {
    const theme = String(e.currentTarget.dataset.id ?? "") as Theme | ""
    const self = this.data.target === this.data.selfId
    try {
      // My theme is the account's: it also applies to family members without their own.
      if (self && theme) await api.setTheme(theme)
      else await api.setPersonTheme(this.data.target, theme)
      const members = this.data.members.map(m => (m.id === this.data.target ? { ...m, theme } : m))
      this.setData({ members })
      if (self && theme) {
        this.setData({ theme, style: themeStyle(theme) })
        wx.setStorageSync("careconnect:theme", theme)
      }
      this.paintThemes()
      wx.showToast({ title: "已换好", icon: "success" })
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
