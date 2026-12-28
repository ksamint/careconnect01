// Invitation landing: reached from a QR poster (scene) or a shared card (?t=).
// Shows who invites to which project, collects missing profile fields and the
// template's intake, then submits the request for the org/project admin to confirm.

import { api, ensureLogin, toast } from "../../lib/api"
import { REQUEST_STATUS_TEXT, fieldRows, intakeError, inviteToken, profileError, roleLabel, themeStyle, mascotColors } from "../../lib/view"
import { mascotUri } from "../../lib/mascot"
import type { FieldDef, InvitationPreview, MeView } from "../../lib/types"

type Rows = ReturnType<typeof fieldRows>
const today = () => new Date().toISOString().slice(0, 10)

Page({
  data: {
    style: themeStyle("peach"),
    mascot: mascotUri(mascotColors("peach"), "happy", "heart"),
    loading: true,
    error: "",
    token: "",
    preview: null as InvitationPreview | null,
    doctorRole: "",
    persons: [] as { id: string; name: string }[],
    personIndex: 0,
    status: "" as string,
    statusText: "",
    recordNo: "",
    needProfile: false,
    profile: { name: "", sex: "", birth_date: "", phone: "" } as Record<string, string>,
    profileRows: [] as Rows,
    intake: {} as Record<string, string>,
    intakeRows: [] as Rows,
    submitting: false,
  },

  me: null as MeView | null,
  intakeFields: [] as FieldDef[],
  profileFields: [] as FieldDef[],

  onLoad(options: Record<string, string | undefined>) {
    const token = inviteToken(options)
    if (!token) {
      this.setData({ loading: false, error: "邀请链接无效，请让医护重新分享" })
      return
    }
    this.setData({ token })
    this.load()
  },

  async load() {
    try {
      await ensureLogin()
      const [preview, me] = await Promise.all([api.preview(this.data.token), api.me()])
      this.me = me
      this.intakeFields = preview.intake
      this.profileFields = preview.profile_fields
      wx.setNavigationBarTitle({ title: preview.project.org.name })
      const persons = me.persons.map(p => ({ id: p.id, name: p.relation === "self" ? `本人${p.name ? `（${p.name}）` : ""}` : p.name }))
      const profile = { name: me.self_person.name, sex: me.self_person.sex, birth_date: me.self_person.birth_date, phone: me.self_person.phone }
      this.setData({
        loading: false,
        preview,
        style: themeStyle(me.account.theme),
        mascot: mascotUri(mascotColors(me.account.theme), "happy", "heart"),
        doctorRole: preview.practitioner ? roleLabel(preview.practitioner.role) : "",
        persons,
        profile,
        profileRows: fieldRows(preview.profile_fields, profile),
        intakeRows: fieldRows(preview.intake, this.data.intake),
      })
      this.refreshPerson()
    } catch (e) {
      this.setData({ loading: false, error: e instanceof Error ? e.message : String(e) })
    }
  },

  /** Status of the chosen person in this project: recorded, pending, or free to apply. */
  refreshPerson() {
    const preview = this.data.preview
    const me = this.me
    if (!preview || !me) return
    const person = me.persons[this.data.personIndex]
    const mine = preview.mine?.find(m => m.person_id === person?.id)
    const status = mine?.record ? "approved" : mine?.request?.status === "pending" ? "pending" : ""
    this.setData({
      status,
      statusText: status ? REQUEST_STATUS_TEXT[status] : "",
      recordNo: mine?.record?.record_no ?? "",
      needProfile: person?.relation === "self" && !me.profile_complete,
    })
  },

  pickPerson(e: WechatMiniprogram.PickerChange) {
    this.setData({ personIndex: Number(e.detail.value) })
    this.refreshPerson()
  },

  onSwitch(e: WechatMiniprogram.SwitchChange) {
    const { group, key } = e.currentTarget.dataset as { group: "profile" | "intake"; key: string }
    this.setField(group, key, e.detail.value ? "true" : "false")
  },

  setField(group: "profile" | "intake", key: string, value: string) {
    const values = { ...this.data[group], [key]: value }
    const fields = group === "profile" ? this.profileFields : this.intakeFields
    this.setData({ [group]: values, [`${group}Rows`]: fieldRows(fields, values) })
  },

  onInput(e: WechatMiniprogram.Input) {
    const { group, key } = e.currentTarget.dataset as { group: "profile" | "intake"; key: string }
    this.setField(group, key, e.detail.value)
  },

  onPick(e: WechatMiniprogram.PickerChange) {
    const { group, key } = e.currentTarget.dataset as { group: "profile" | "intake"; key: string }
    const fields = group === "profile" ? this.profileFields : this.intakeFields
    const field = fields.find(f => f.key === key)
    const value = field?.kind === "select" ? (field.options?.[Number(e.detail.value)]?.value ?? "") : String(e.detail.value)
    this.setField(group, key, value)
  },

  async submit() {
    const me = this.me
    if (!me || this.data.submitting) return
    if (this.data.needProfile) {
      const err = profileError(this.data.profile as { name: string; sex: string; birth_date: string; phone: string }, today())
      if (err) return toast(err)
    }
    const err = intakeError(this.intakeFields, this.data.intake)
    if (err) return toast(err)
    const person = me.persons[this.data.personIndex]
    this.setData({ submitting: true })
    try {
      if (this.data.needProfile) {
        const p = this.data.profile
        this.me = await api.updateProfile({ name: p.name ?? "", sex: p.sex ?? "", birth_date: p.birth_date ?? "", phone: p.phone ?? "" })
      }
      const req = await api.accept(this.data.token, { ...(person ? { person_id: person.id } : {}), intake: this.data.intake })
      this.setData({ status: req.status, statusText: REQUEST_STATUS_TEXT[req.status], needProfile: false })
      wx.showToast({ title: "已提交", icon: "success" })
    } catch (e) {
      toast(e)
    } finally {
      this.setData({ submitting: false })
    }
  },

  goHome() {
    wx.reLaunch({ url: "/pages/home/home" })
  },

  addFamily() {
    wx.navigateTo({ url: "/pages/profile/profile?add=1" })
  },

  onShow() {
    // Back from adding a family member: reload the person list.
    if (this.me) this.load()
  },
})
