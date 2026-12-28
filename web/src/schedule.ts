// 日历与资源 (department admins) and 预约 (patients). Generic scheduling over
// /api/v1/clinic/projects/{id}/schedule|calendar|resources|services and /api/v1/booking/*.
// Every rule is enforced by the API (api/src/schedule.rs); the page only shows and edits.

import { ApiFailure, api } from "./api.ts"
import { dialog, h, toast } from "./dom.ts"
import { routeHash } from "./model.ts"
import type { Route } from "./model.ts"
import { WEEKDAYS, daysAway, hoursLines, load, parseWindows, partsOfDay, reminderLine, whenText } from "../../miniapp/miniprogram/lib/booking.ts"
import type { BookingView, ClosureRow, HoursRow, MonthView, ReminderBoard, ScheduleView, ServerInfo, SlotsView } from "../../miniapp/miniprogram/lib/booking.ts"
import { APPT_STATUS_TEXT, shiftMonth } from "../../miniapp/miniprogram/lib/clinic.ts"
import type { ManagedProject } from "../../miniapp/miniprogram/lib/types.ts"

const fail = (e: unknown) => toast(e instanceof ApiFailure || e instanceof Error ? e.message : "操作失败")
const go = (r: Route) => { location.hash = routeHash(r) }
const isAdmin = (role: string) => role === "org_admin" || role === "project_admin"
const KIND_TEXT: Record<string, string> = { chair: "椅位", room: "诊室", device: "设备", none: "不占用" }

async function run(task: () => Promise<unknown>, done: string, reload: () => void): Promise<void> {
  try {
    await task()
    toast(done, "good")
    reload()
  } catch (e) { fail(e) }
}

// ---- month calendar -------------------------------------------------------------

function monthCalendar(p: ManagedProject, m: MonthView): HTMLElement {
  const id = p.project.id
  const first = m.days[0]
  const lead = first ? first.weekday - 1 : 0
  const cells: (HTMLElement | null)[] = Array.from({ length: lead }, () => null)
  for (const d of m.days) {
    const pct = Math.round(load(d) * 100)
    const count = d.counts.booked + d.counts.arrived + d.counts.done
    cells.push(h("a", {
      class: `cal-day ${d.day === m.today ? "today" : ""} ${d.closed || d.capacity_minutes === 0 ? "closed" : ""}`,
      href: routeHash({ page: "clinic", id, tab: "appointments", day: d.day, month: null }),
      style: `--load:${pct}%`,
      "aria-label": `${d.day} ${d.closed ?? (d.capacity_minutes ? `已约 ${pct}%，${count} 人` : "不开诊")}`,
    },
      h("span", { class: "cal-n" }, String(Number(d.day.slice(8)))),
      d.closed
        ? h("span", { class: "cal-s" }, d.closed)
        : d.capacity_minutes === 0
          ? h("span", { class: "cal-s" }, "休息")
          : [h("span", { class: "cal-bar" }, h("span", null)), h("span", { class: "cal-s" }, count ? `${count} 人 · ${pct}%` : "空")],
    ))
  }
  return h("section", { class: "card ws-card" },
    h("div", { class: "row between" },
      h("h2", null, `${m.month.replace("-", " 年 ")} 月`),
      h("div", { class: "row" },
        h("button", { class: "btn ghost small", on: { click: () => go({ page: "clinic", id, tab: "schedule", day: null, month: shiftMonth(m.month, -1) }) } }, "← 上月"),
        h("button", { class: "btn ghost small", on: { click: () => go({ page: "clinic", id, tab: "schedule", day: null, month: shiftMonth(m.month, 1) }) } }, "下月 →"),
      ),
    ),
    h("div", { class: "cal" },
      WEEKDAYS.map(w => h("span", { class: "cal-h" }, w)),
      cells.map(c => c ?? h("span", { class: "cal-day blank", "aria-hidden": "true" })),
    ),
    h("p", { class: "muted small" }, "百分比 = 已预约时长 ÷（开诊时长 × 可用资源数）。点一天查看当天排班。"),
  )
}

// ---- hours, closures, resources, services, practitioner hours -------------------------

function hoursCard(p: ManagedProject, s: ScheduleView, reload: () => void): HTMLElement {
  const admin = isAdmin(p.my_role)
  const lines = hoursLines(s.hours)
  const inputs = lines.map(l => h("input", { value: l.text === "休息" ? "休息" : l.text.replaceAll(" · ", ", ").replaceAll("–", "-"), "aria-label": `${l.label}开诊时间`, ...(admin ? {} : { readonly: true }) }))
  const save = async () => {
    const rows: HoursRow[] = []
    for (const [i, el] of inputs.entries()) {
      const parsed = parseWindows(el.value, i + 1)
      if (!parsed) return toast(`${WEEKDAYS[i]}的格式不对，例如 09:00-12:00, 14:00-17:00，或写“休息”`)
      rows.push(...parsed)
    }
    await run(() => api.setHours(p.project.id, rows), "开诊时间已保存", reload)
  }
  return h("section", { class: "card ws-card" },
    h("h2", null, "每周开诊时间"),
    h("div", { class: "hours" }, lines.map((l, i) => h("label", { class: "hours-row" }, h("span", null, l.label), inputs[i]!))),
    admin
      ? h("div", { class: "row between" }, h("span", { class: "muted small" }, "每天最多 4 段；写“休息”表示不开诊。"), h("button", { class: "btn small", on: { click: () => void save() } }, "保存开诊时间"))
      : h("p", { class: "muted small" }, "由科室或机构管理员修改。"),
  )
}

function closuresCard(p: ManagedProject, s: ScheduleView, reload: () => void): HTMLElement {
  const admin = isAdmin(p.my_role)
  const put = (list: ClosureRow[]) => run(() => api.setClosures(p.project.id, list), "休息日已更新", reload)
  const add = async () => {
    const r = await dialog("添加休息日", [
      { name: "day", label: "日期", type: "date", required: true },
      { name: "reason", label: "原因（患者会看到）", value: "休息", hint: "如：设备检修、节假日、外出学习" },
    ], "添加")
    if (!r) return
    await put([...s.closures, { day: r.day ?? "", reason: r.reason ?? "" }])
  }
  return h("section", { class: "card ws-card" },
    h("div", { class: "row between" }, h("h2", null, "休息日"), admin ? h("button", { class: "btn ghost small", on: { click: () => void add() } }, "＋ 添加") : null),
    s.closures.length === 0 ? h("p", { class: "muted" }, "接下来没有安排休息日。") : null,
    h("ul", { class: "ws-list" }, s.closures.map(c => h("li", { class: "row between" },
      h("span", null, h("strong", null, c.day), " ", h("span", { class: "muted" }, c.reason || "休息")),
      admin ? h("button", { class: "chip", on: { click: () => void put(s.closures.filter(x => x.day !== c.day)) } }, "删除") : null,
    ))),
  )
}

function resourcesCard(p: ManagedProject, s: ScheduleView, reload: () => void): HTMLElement {
  const admin = isAdmin(p.my_role)
  const add = async () => {
    const r = await dialog("添加资源", [
      { name: "kind", label: "类型", value: "chair", options: s.resource_kinds },
      { name: "name", label: "名称", required: true, hint: "如：椅位 5、咨询室 2、CBCT 1" },
    ], "添加")
    if (!r) return
    await run(() => api.addResource(p.project.id, r.kind ?? "", r.name ?? ""), "已添加", reload)
  }
  const rename = async (id: string, name: string) => {
    const r = await dialog("改名", [{ name: "name", label: "名称", value: name, required: true }], "保存")
    if (r) await run(() => api.editResource(id, { name: r.name ?? "" }), "已改名", reload)
  }
  return h("section", { class: "card ws-card" },
    h("div", { class: "row between" }, h("h2", null, "椅位 · 诊室 · 设备"), admin ? h("button", { class: "btn ghost small", on: { click: () => void add() } }, "＋ 添加") : null),
    h("table", { class: "table" },
      h("thead", null, h("tr", null, ["名称", "类型", "状态", ""].map(t => h("th", null, t)))),
      h("tbody", null, s.resources.map(r => h("tr", { class: r.active ? "" : "muted" },
        h("td", null, r.name), h("td", null, r.kind_label),
        h("td", null, h("span", { class: `pill ${r.active ? "tone-good" : "tone-muted"}` }, r.active ? "可用" : "停用")),
        h("td", { class: "actions" }, admin ? [
          h("button", { class: "chip", on: { click: () => void rename(r.id, r.name) } }, "改名"),
          h("button", { class: "chip", on: { click: () => void run(() => api.editResource(r.id, { active: !r.active }), r.active ? "已停用" : "已启用", reload) } }, r.active ? "停用" : "启用"),
        ] : null),
      ))),
    ),
    h("p", { class: "muted small" }, "停用后不再排新预约；已有的预约保留。"),
  )
}

function servicesCard(p: ManagedProject, s: ScheduleView, reload: () => void): HTMLElement {
  const admin = isAdmin(p.my_role)
  const kinds = [...s.resource_kinds, { value: "none", label: "不占用" }]
  const form = async (title: string, v: { name: string; minutes: number; resource_kind: string; patient_bookable: boolean }) => dialog(title, [
    { name: "name", label: "名称", value: v.name, required: true },
    { name: "minutes", label: "时长（分钟，5 的倍数）", type: "number", value: String(v.minutes), required: true },
    { name: "resource_kind", label: "占用", value: v.resource_kind, options: kinds },
    { name: "patient_bookable", label: "患者可以自己预约", value: v.patient_bookable ? "1" : "0", options: [{ value: "1", label: "可以" }, { value: "0", label: "不可以，由科室安排" }] },
  ], "保存")
  const add = async () => {
    const r = await form("添加服务项目", { name: "", minutes: 30, resource_kind: s.resources[0]?.kind ?? "room", patient_bookable: true })
    if (r) await run(() => api.addService(p.project.id, { name: r.name ?? "", minutes: Number(r.minutes), resource_kind: r.resource_kind ?? "room", patient_bookable: r.patient_bookable === "1" }), "已添加", reload)
  }
  return h("section", { class: "card ws-card" },
    h("div", { class: "row between" }, h("h2", null, "服务项目"), admin ? h("button", { class: "btn ghost small", on: { click: () => void add() } }, "＋ 添加") : null),
    h("table", { class: "table" },
      h("thead", null, h("tr", null, ["项目", "时长", "占用", "患者自约", ""].map(t => h("th", null, t)))),
      h("tbody", null, s.services.map(v => h("tr", { class: v.active ? "" : "muted" },
        h("td", null, v.name, v.active ? null : h("span", { class: "muted small" }, "（停用）")), h("td", null, `${v.minutes} 分钟`), h("td", null, KIND_TEXT[v.resource_kind] ?? v.resource_kind),
        h("td", null, h("span", { class: `pill ${v.patient_bookable ? "tone-good" : "tone-muted"}` }, v.patient_bookable ? "开放" : "科室安排")),
        h("td", { class: "actions" }, admin ? [
          h("button", { class: "chip", on: { click: async () => {
            const r = await form(`编辑 ${v.name}`, v)
            if (r) await run(() => api.editService(v.id, { name: r.name ?? "", minutes: Number(r.minutes), resource_kind: r.resource_kind ?? v.resource_kind, patient_bookable: r.patient_bookable === "1" }), "已保存", reload)
          } } }, "编辑"),
          h("button", { class: "chip", on: { click: () => void run(() => api.editService(v.id, { active: !v.active }), v.active ? "已停用" : "已启用", reload) } }, v.active ? "停用" : "启用"),
        ] : null),
      ))),
    ),
  )
}

function practitionersCard(p: ManagedProject, s: ScheduleView, reload: () => void): HTMLElement {
  const admin = isAdmin(p.my_role)
  const edit = async (pid: string, name: string, rows: HoursRow[]) => {
    const lines = hoursLines(rows)
    const r = await dialog(`${name} 的出诊时间`, lines.map((l, i) => ({
      name: `w${i + 1}`, label: l.label, value: rows.length ? (l.text === "休息" ? "休息" : l.text.replaceAll(" · ", ", ").replaceAll("–", "-")) : "",
      ...(i === 0 ? { hint: "全部留空 = 跟随科室开诊时间；写“休息”表示这天不出诊" } : {}),
    })), "保存")
    if (!r) return
    const all = Object.values(r).every(v => v.trim() === "")
    const out: HoursRow[] = []
    if (!all) {
      for (let w = 1; w <= 7; w++) {
        const parsed = parseWindows(r[`w${w}`] || "休息", w)
        if (!parsed) return toast(`${WEEKDAYS[w - 1]}的格式不对，例如 13:30-18:00`)
        out.push(...parsed)
      }
    }
    await run(() => api.setPractitionerHours(p.project.id, pid, out), "出诊时间已保存", reload)
  }
  return h("section", { class: "card ws-card" },
    h("h2", null, "医生出诊时间"),
    h("ul", { class: "ws-list" }, s.practitioners.map(d => h("li", { class: "row between" },
      h("span", null, h("strong", null, d.name), " ", h("span", { class: "muted small" }, d.title), h("br"),
        h("span", { class: "muted small" }, d.follows_project ? "跟随科室开诊时间" : hoursLines(d.hours).filter(l => l.text !== "休息").map(l => `${l.label} ${l.text}`).join("；") || "本周不出诊")),
      admin ? h("button", { class: "chip", on: { click: () => void edit(d.practitioner_id, d.name, d.hours) } }, "设置") : null,
    ))),
    h("p", { class: "muted small" }, "患者选了医生时，只能约到这位医生出诊、且没有其他预约的时间（跨科室也算）。"),
  )
}

const STATUS_TONE: Record<string, string> = { queued: "", sent: "tone-good", skipped: "tone-warn", failed: "tone-bad", cancelled: "tone-muted" }

function remindersCard(p: ManagedProject, b: ReminderBoard, info: ServerInfo, reload: () => void): HTMLElement {
  const admin = isAdmin(p.my_role)
  const s = b.settings
  const edit = async () => {
    const r = await dialog("就诊前提醒", [
      { name: "enabled", label: "是否提醒", value: s.enabled ? "1" : "0", options: [{ value: "1", label: "提醒" }, { value: "0", label: "不提醒" }] },
      { name: "day_before_at", label: "就诊前一天几点提醒（留空 = 不提醒）", value: s.day_before_at ?? "", hint: "如 18:00" },
      { name: "hours_before", label: "就诊当天提前几小时（1–24，留空 = 不提醒）", type: "number", value: s.hours_before === null ? "" : String(s.hours_before) },
    ], "保存")
    if (!r) return
    await run(() => api.setReminders(p.project.id, {
      enabled: r.enabled === "1",
      day_before_at: r.day_before_at?.trim() ? r.day_before_at.trim() : null,
      hours_before: r.hours_before?.trim() ? Number(r.hours_before) : null,
    }), "提醒设置已保存", reload)
  }
  const c = b.counts
  return h("section", { class: "card ws-card" },
    h("div", { class: "row between" },
      h("h2", null, "就诊前提醒"),
      admin ? h("button", { class: "btn ghost small", on: { click: () => void edit() } }, "设置") : null),
    h("p", null, h("strong", null, b.plan_text), h("span", { class: "muted small" }, info.reminders.wechat ? " · 通过微信订阅消息发送" : " · 微信订阅消息还没配置，到点会记为“未发送”")),
    h("p", { class: "muted small" }, `前后 7 天：待发送 ${c.queued} · 已发送 ${c.sent} · 未发送 ${c.skipped} · 失败 ${c.failed} · 已取消 ${c.cancelled}`),
    b.rows.length === 0 ? h("p", { class: "muted" }, "前后 7 天没有需要提醒的预约。") : h("table", { class: "table" },
      h("thead", null, h("tr", null, ["提醒时间", "患者", "就诊", "类型", "状态"].map(t => h("th", null, t)))),
      h("tbody", null, b.rows.slice(0, 40).map(x => h("tr", null,
        h("td", null, whenText(x.due_at)), h("td", null, x.patient_name), h("td", null, `${whenText(x.starts_at)} · ${x.visit_kind}`), h("td", null, x.kind_text),
        h("td", null, h("span", { class: `pill ${STATUS_TONE[x.status] ?? ""}`, title: x.reason_text }, x.status_text), x.reason_text ? h("div", { class: "muted small" }, x.reason_text) : null),
      ))),
    ),
    h("p", { class: "muted small" }, "患者在小程序预约时点「允许」，每次允许可发一条微信提醒；患者可以在「隐私与授权」里关闭提醒。"),
  )
}

export function schedulePanel(p: ManagedProject, s: ScheduleView, m: MonthView, reminders: ReminderBoard, info: ServerInfo, reload: () => void): HTMLElement {
  const r = s.rules
  return h("div", { class: "stack" },
    h("div", { class: "grid two" }, monthCalendar(p, m), h("div", { class: "stack" }, hoursCard(p, s, reload), closuresCard(p, s, reload))),
    h("div", { class: "grid two" }, resourcesCard(p, s, reload), servicesCard(p, s, reload)),
    remindersCard(p, reminders, info, reload),
    practitionersCard(p, s, reload),
    h("p", { class: "muted small" }, `患者自助预约规则：提前 ${r.lead_minutes / 60} 小时以上、${r.horizon_days} 天以内，同时最多 ${r.max_upcoming} 个待就诊；就诊前 ${r.cancel_minutes / 60} 小时以上可在线取消。时间按 ${r.slot_minutes} 分钟一格。`),
  )
}

// ---- patient booking ------------------------------------------------------------

const localToday = () => {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function bookPage(v: BookingView, wechat: boolean, reload: () => void): HTMLElement {
  const today = localToday()
  let service = v.services[0]?.id ?? ""
  let doctor = ""
  const slotsBox = h("div", { class: "stack" })
  let days = 7
  const serviceRow = h("div", { class: "row wrap", role: "radiogroup", "aria-label": "服务项目" })
  const doctorRow = h("div", { class: "row wrap", role: "radiogroup", "aria-label": "医生" })

  const paintChoices = () => {
    serviceRow.replaceChildren(...v.services.map(s => h("button", {
      class: `chip big ${s.id === service ? "on" : ""}`, role: "radio", "aria-checked": s.id === service ? "true" : "false",
      on: { click: () => { service = s.id; paintChoices(); void paintSlots() } },
    }, `${s.name} · ${s.minutes} 分钟`)))
    doctorRow.replaceChildren(
      h("button", { class: `chip big ${doctor === "" ? "on" : ""}`, on: { click: () => { doctor = ""; paintChoices(); void paintSlots() } } }, "都可以"),
      ...v.care_team.map(d => h("button", {
        class: `chip big ${d.id === doctor ? "on" : ""}`, on: { click: () => { doctor = d.id; paintChoices(); void paintSlots() } },
      }, d.name, d.id === v.primary_practitioner_id ? "（责任医生）" : "")),
    )
  }

  const confirm = async (day: string, time: string) => {
    const s = v.services.find(x => x.id === service)
    const d = v.care_team.find(x => x.id === doctor)
    const r = await dialog(`预约 ${whenText(`${day}T${time}`)}`, [
      { name: "note", label: `${s?.name ?? ""}${d ? ` · ${d.name}` : ""} · 想告诉医生的（选填）` },
    ], "确认预约")
    if (!r) return
    try {
      const a = await api.bookSelf(v.record_id, { service_id: service, starts_at: `${day}T${time}`, ...(doctor ? { practitioner_id: doctor } : {}), ...(r.note?.trim() ? { note: r.note.trim() } : {}) })
      toast(`约好了：${whenText(a.starts_at)} ${a.kind}`, "good")
      reload()
    } catch (e) {
      fail(e)
      void paintSlots()
    }
  }

  const paintSlots = async () => {
    if (!service) return
    slotsBox.replaceChildren(h("p", { class: "muted" }, "正在查找空闲时间…"))
    let slots: SlotsView
    try { slots = await api.slots(v.record_id, service, doctor || null, days) } catch (e) { fail(e); return }
    const open = slots.days.filter(d => d.slots.length)
    slotsBox.replaceChildren(
      ...(open.length === 0 ? [h("p", { class: "card muted" }, doctor ? "这位医生近期没有空闲时间，试试“都可以”。" : "近期都约满了，请联系科室。")] : []),
      ...slots.days.map(d => h("section", { class: `card slot-day ${d.slots.length ? "" : "muted"}` },
        h("div", { class: "row between" }, h("strong", null, `${Number(d.day.slice(5, 7))}月${Number(d.day.slice(8))}日 ${d.weekday_text}`), h("span", { class: "muted small" }, d.closed ?? (d.slots.length ? `${d.slots.length} 个时间` : "约满或不开诊"))),
        partsOfDay(d.slots).map(part => h("div", { class: "slot-part" },
          h("span", { class: "muted small" }, part.label),
          h("div", { class: "row wrap" }, part.slots.map(t => h("button", { class: "chip slot", on: { click: () => void confirm(d.day, t) } }, t))),
        )),
      )),
      ...(days < v.rules.horizon_days
        ? [h("button", { class: "btn ghost", on: { click: () => { days = v.rules.horizon_days; void paintSlots() } } }, `再看后 ${v.rules.horizon_days - days} 天`)]
        : []),
    )
  }

  paintChoices()
  void paintSlots()
  return h("main", { class: "page narrow book" },
    h("a", { href: "#/home", class: "muted small" }, "← 我的健康"),
    h("h1", null, `为 ${v.person_name} 预约`),
    h("p", { class: "muted" }, [v.project.org.name, v.project.department?.name, v.project.name].filter(Boolean).join(" · "), ` · 档案号 ${v.record_no}`),
    v.upcoming.length ? h("section", { class: "card" },
      h("h2", null, "待就诊"),
      h("ul", { class: "ws-list" }, v.upcoming.map(a => h("li", { class: "row between" },
        h("span", null, h("strong", null, `${daysAway(a.starts_at, today)} · ${whenText(a.starts_at)}`), h("br"), h("span", { class: "muted small" }, [a.kind, a.practitioner_name, a.resource].filter(Boolean).join(" · "))),
        a.can_cancel
          ? h("button", { class: "btn ghost small", on: { click: async () => { if (window.confirm("取消这次预约？时间会让给其他人。")) await run(() => api.cancelSelf(a.id), "已取消", reload) } } }, "取消")
          : h("span", { class: "muted small" }, `就诊前 ${v.rules.cancel_minutes / 60} 小时内请电话联系科室`),
      ))),
    ) : null,
    h("p", { class: "remind" }, `⏰ ${reminderLine(v.reminder, wechat)}${wechat && v.reminder.consent && v.reminder.credits === 0 ? "（订阅请在小程序里预约）" : ""}`),
    v.services.length === 0
      ? h("p", { class: "card muted" }, "这个科室暂时不开放在线预约，请联系医护为你安排。")
      : [h("h2", null, "1. 选择项目"), serviceRow, h("h2", null, "2. 医生（可不选）"), doctorRow, h("h2", null, "3. 选一个时间"), slotsBox],
    h("p", { class: "muted small" }, `至少提前 ${v.rules.lead_minutes / 60} 小时、${v.rules.horizon_days} 天以内；同时最多 ${v.rules.max_upcoming} 个待就诊。`),
    v.past.length ? h("section", { class: "card" }, h("h2", null, "最近就诊"),
      h("ul", { class: "ws-list" }, v.past.map(a => h("li", { class: "row between" }, h("span", null, `${whenText(a.starts_at)} · ${a.kind}`), h("span", { class: "pill" }, APPT_STATUS_TEXT[a.status]))))) : null,
  )
}
