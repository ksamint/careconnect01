// Patient self-booking: pick a service, optionally a doctor, then a free time. Free times come
// from the department's opening hours, closures, chairs/rooms/devices and the doctor's own
// hours (api/src/schedule.rs); the server checks everything again when booking.

import { ApiFailure, booking, ensureLogin, reminders, server, toast, wxCode } from "../../lib/api"
import { partsOfDay, reminderLine } from "../../lib/booking"
import type { BookingView, MyAppt, SlotsView } from "../../lib/booking"
import { mascotUri } from "../../lib/mascot"
import { mascotColors, themeStyle, visitItem } from "../../lib/view"
import type { Theme } from "../../lib/types"

const STATUS_TEXT: Record<MyAppt["status"], string> = { booked: "待就诊", arrived: "已到诊", done: "已完成", no_show: "未到", cancelled: "已取消" }

const localToday = (): string => {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

interface DayChip { day: string; weekday: string; date: string; free: number; closed: string }

Page({
  data: {
    record: "",
    loading: true,
    error: "",
    style: themeStyle("peach"),
    theme: "peach" as Theme,
    mascot: "",
    mascotCare: "",
    mascotWow: "",
    view: null as BookingView | null,
    place: "",
    upcoming: [] as { id: string; when: string; away: string; kind: string; who: string; resource: string; canCancel: boolean }[],
    past: [] as { id: string; when: string; kind: string; statusText: string }[],
    service: "",
    doctor: "",
    slots: null as SlotsView | null,
    slotsLoading: false,
    days: [] as DayChip[],
    dayIndex: 0,
    parts: [] as { label: string; slots: string[] }[],
    dayNote: "",
    time: "",
    note: "",
    confirmText: "",
    busy: false,
    leadHours: 2,
    cancelHours: 2,
    done: null as { when: string; kind: string; who: string; place: string; reminder: string } | null,
    /** WeChat subscription-message template for reminders, when the server has one. */
    templateId: "",
    reminderText: "",
  },

  onLoad(q: Record<string, string | undefined>) {
    const theme = (wx.getStorageSync("careconnect:theme") || "peach") as Theme
    const c = mascotColors(theme)
    this.setData({
      record: q.record ?? "",
      theme,
      style: themeStyle(theme),
      mascot: mascotUri(c, "happy"),
      mascotCare: mascotUri(c, "care"),
      mascotWow: mascotUri(c, "wow", "heart"),
    })
    this.load()
  },

  async load(): Promise<void> {
    try {
      await ensureLogin()
      const [view, info] = await Promise.all([booking.view(this.data.record), server().catch(() => null)])
      const today = localToday()
      const templateId = info?.reminders.template_id ?? ""
      this.setData({
        loading: false,
        error: "",
        view,
        place: [view.project.org.name, view.project.department?.name, view.project.name].filter(Boolean).join(" · "),
        upcoming: view.upcoming.map(a => ({ ...visitItem(a, today), resource: a.resource, canCancel: a.can_cancel })),
        past: view.past.map(a => ({ id: a.id, when: visitItem(a, today).when, kind: a.kind, statusText: STATUS_TEXT[a.status] })),
        leadHours: Math.round(view.rules.lead_minutes / 60),
        cancelHours: Math.round(view.rules.cancel_minutes / 60),
        templateId,
        reminderText: reminderLine(view.reminder, Boolean(templateId)),
      })
      if (!this.data.service && view.services[0]) this.choose(view.services[0].id, this.data.doctor)
    } catch (e) {
      this.setData({ loading: false, error: e instanceof Error ? e.message : String(e) })
    }
  },

  pickService(e: WechatMiniprogram.BaseEvent) {
    this.choose(String(e.currentTarget.dataset.id ?? ""), this.data.doctor)
  },

  pickDoctor(e: WechatMiniprogram.BaseEvent) {
    this.choose(this.data.service, String(e.currentTarget.dataset.id ?? ""))
  },

  async choose(service: string, doctor: string): Promise<void> {
    this.setData({ service, doctor, time: "", slotsLoading: true })
    try {
      const slots = await booking.slots(this.data.record, service, { practitioner: doctor || undefined, days: this.data.view?.rules.horizon_days })
      const days: DayChip[] = slots.days.map(d => ({
        day: d.day, weekday: d.weekday_text, date: `${Number(d.day.slice(5, 7))}/${Number(d.day.slice(8, 10))}`,
        free: d.slots.length, closed: d.closed ?? "",
      }))
      const first = Math.max(0, days.findIndex(d => d.free > 0))
      this.setData({ slots, days, slotsLoading: false })
      this.showDay(first)
    } catch (e) {
      this.setData({ slotsLoading: false })
      toast(e)
    }
  },

  pickDay(e: WechatMiniprogram.BaseEvent) {
    this.showDay(Number(e.currentTarget.dataset.i ?? 0))
  },

  showDay(i: number) {
    const d = this.data.slots?.days[i]
    if (!d) return this.setData({ dayIndex: i, parts: [], dayNote: "这段时间没有空闲时间了" })
    const note = d.closed ? `这天${d.closed}，换一天看看？` : this.data.doctor ? "这位医生这天没有空，换一天或选“都可以”试试。" : "这天约满了，换一天看看？"
    this.setData({ dayIndex: i, parts: partsOfDay(d.slots), dayNote: note, time: "" })
  },

  pickTime(e: WechatMiniprogram.BaseEvent) {
    const time = String(e.currentTarget.dataset.t ?? "")
    const d = this.data.days[this.data.dayIndex]
    const service = this.data.view?.services.find(s => s.id === this.data.service)
    const doc = this.data.view?.care_team.find(p => p.id === this.data.doctor)
    this.setData({
      time,
      confirmText: `${d?.date ?? ""} ${d?.weekday ?? ""} ${time} · ${service?.name ?? ""}${doc ? ` · ${doc.name}` : ""}`,
    })
  },

  onNote(e: WechatMiniprogram.Input) {
    this.setData({ note: e.detail.value })
  },

  /** Ask for one reminder message. Must start inside the tap, before any await (WeChat's rule). */
  askReminder(): Promise<boolean> {
    const id = this.data.templateId
    const r = this.data.view?.reminder
    if (!id || !r || !r.consent || r.plan_text === "不发送就诊前提醒") return Promise.resolve(false)
    return new Promise(resolve => {
      wx.requestSubscribeMessage({
        tmplIds: [id],
        success: res => resolve((res as Record<string, string>)[id] === "accept"),
        fail: () => resolve(false),
      })
    })
  },

  async book(): Promise<void> {
    const d = this.data.days[this.data.dayIndex]
    if (!d || !this.data.time || this.data.busy) return
    const asked = this.askReminder()
    this.setData({ busy: true })
    try {
      const a = await booking.book(this.data.record, {
        service_id: this.data.service,
        starts_at: `${d.day}T${this.data.time}`,
        ...(this.data.doctor ? { practitioner_id: this.data.doctor } : {}),
        ...(this.data.note.trim() ? { note: this.data.note.trim() } : {}),
      })
      const v = visitItem(a, localToday())
      let reminder = this.data.reminderText
      if (await asked) {
        try {
          const sub = await reminders.subscribe(await wxCode())
          const r = this.data.view?.reminder
          if (r) reminder = reminderLine({ ...r, credits: sub.credits }, true)
        } catch {
          reminder = "提醒订阅没有成功，请记好就诊时间。"
        }
      }
      this.setData({ busy: false, note: "", done: { when: `${v.away} · ${v.when}`, kind: a.kind, who: v.who, place: a.place, reminder } })
      wx.vibrateShort?.({ type: "light" })
    } catch (e) {
      this.setData({ busy: false })
      toast(e)
      // Someone else took it: show what is still free.
      if (e instanceof ApiFailure && e.code === "slot_taken") this.choose(this.data.service, this.data.doctor)
    }
  },

  closeDone() {
    this.setData({ done: null, time: "" })
    this.load().then(() => this.choose(this.data.service, this.data.doctor))
  },

  cancel(e: WechatMiniprogram.BaseEvent) {
    const id = String(e.currentTarget.dataset.id ?? "")
    wx.showModal({
      title: "取消这次预约？",
      content: "取消后时间会让给其他人。",
      confirmText: "取消预约",
      cancelText: "再想想",
      success: async r => {
        if (!r.confirm) return
        try {
          await booking.cancel(id)
          wx.showToast({ title: "已取消", icon: "success" })
          await this.load()
          if (this.data.service) this.choose(this.data.service, this.data.doctor)
        } catch (err) {
          toast(err)
        }
      },
    })
  },
})
