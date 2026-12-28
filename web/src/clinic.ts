// 科室工作台: the invited department's workspace. Six tabs over /api/v1/clinic/*.
// Drafts (daily report, doctor content, recall text) come from the API's rule-based
// generator and say so; a person signs before anything is final or sent.

import { ApiFailure, api } from "./api.ts"
import { dialog, h, svg, toast } from "./dom.ts"
import { CLINIC_TABS, CLINIC_TAB_TEXT, routeHash } from "./model.ts"
import type { ClinicTab, Route } from "./model.ts"
import {
  APPT_SOURCE_TEXT, APPT_STATUS_TEXT, FUNNEL_STEPS, GENERATOR_TEXT, clock, nextStatuses, place, rate, shiftDay, shiftMonth, weekday,
} from "../../miniapp/miniprogram/lib/clinic.ts"
import type { ApptView, ClinicPatient, ContentView, DailyReport, DayView, GrowthView, RecallBoard } from "../../miniapp/miniprogram/lib/clinic.ts"
import type { ManagedProject, PractitionerView } from "../../miniapp/miniprogram/lib/types.ts"
import { roleLabel } from "../../miniapp/miniprogram/lib/view.ts"
import { schedulePanel } from "./schedule.ts"

type ClinicRoute = Extract<Route, { page: "clinic" }>

const fail = (e: unknown) => toast(e instanceof ApiFailure || e instanceof Error ? e.message : "操作失败")
const go = (r: Route) => { location.hash = routeHash(r) }
const SEX: Record<string, string> = { female: "女", male: "男", "": "" }
const isAdmin = (role: string) => role === "org_admin" || role === "project_admin"

function stat(label: string, value: string | number, note?: string): HTMLElement {
  return h("div", { class: "ws-stat" }, h("span", { class: "ws-label" }, label), h("strong", null, String(value)), note ? h("span", { class: "muted small" }, note) : null)
}

function aiNote(text: string): HTMLElement {
  return h("p", { class: "ws-ai" }, h("span", { class: "ws-ai-mark", "aria-hidden": "true" }, "AI"), text)
}

// ---- page -----------------------------------------------------------------------

export async function clinicPage(p: ManagedProject, route: ClinicRoute, reload: () => void): Promise<HTMLElement> {
  const link = (tab: ClinicTab) => routeHash({ page: "clinic", id: p.project.id, tab, day: null, month: null })
  const head = h("header", { class: "ws-head" },
    h("a", { href: "#/admin", class: "muted small" }, "← 机构工作台"),
    h("div", { class: "row between" },
      h("div", null,
        h("p", { class: "ws-eyebrow" }, "科室工作台 · 受邀科室"),
        h("h1", null, [p.project.department?.name, p.project.name].filter(Boolean).join(" · ")),
        h("p", { class: "muted" }, [p.project.org.name, p.project.template_name, roleLabel(p.my_role)].join(" · ")),
      ),
      h("div", { class: "row" },
        p.can_approve ? h("a", { class: "btn ghost small", href: `#/admin/projects/${p.project.id}/queue` }, p.pending_count ? `建档审核（${p.pending_count}）` : "建档审核") : null,
        p.can_invite ? h("a", { class: "btn ghost small", href: `#/admin/projects/${p.project.id}/invite` }, "邀请患者") : null,
      ),
    ),
    h("nav", { class: "tabs ws-tabs", role: "tablist" }, CLINIC_TABS.map(t => h("a", { href: link(t), class: `tab ${t === route.tab ? "on" : ""}`, role: "tab", ...(t === route.tab ? { "aria-current": "page" } : {}) }, CLINIC_TAB_TEXT[t]))),
  )
  let body: HTMLElement
  switch (route.tab) {
    case "today": body = todayPanel(p, await api.report(p.project.id, route.day), reload); break
    case "appointments": {
      const [day, list] = await Promise.all([api.clinicDay(p.project.id, route.day), api.clinicPatients(p.project.id)])
      body = appointmentsPanel(p, day, list.patients, reload)
      break
    }
    case "schedule": {
      const [sched, month, reminders, info] = await Promise.all([
        api.schedule(p.project.id), api.calendar(p.project.id, route.month), api.reminders(p.project.id), api.server(),
      ])
      body = schedulePanel(p, sched, month, reminders, info, reload)
      break
    }
    case "patients": body = patientsPanel((await api.clinicPatients(p.project.id)).patients); break
    case "content": body = contentPanel(p, await api.content(p.project.id), reload); break
    case "recall": body = recallPanel(p, await api.recall(p.project.id), reload); break
    case "growth": body = growthPanel(p, await api.growth(p.project.id, route.month), reload); break
  }
  return h("main", { class: "page ws" }, head, body)
}

// ---- 今日日报 -----------------------------------------------------------------------

function todayPanel(p: ManagedProject, r: DailyReport, reload: () => void): HTMLElement {
  const id = p.project.id
  const status = r.status === "signed" ? `已签发 · ${r.signed_by ?? ""} · ${(r.signed_at ?? "").slice(0, 16).replace("T", " ")}` : r.status === "draft" ? "草稿 · 待管理员签发" : "预览 · 尚未生成草稿"
  const max = Math.max(1, ...r.week.map(w => w.arrived))
  const W = 560, H = 140, bw = W / r.week.length
  const chart = svg("svg", { viewBox: `0 -22 ${W} ${H + 56}`, class: "ws-week", role: "img", "aria-label": `近 7 天到诊：${r.week.map(w => `${w.day.slice(5)} ${w.arrived} 人`).join("，")}` },
    ...r.week.flatMap((w, i) => {
      const bh = Math.max(2, (w.arrived / max) * H)
      const x = i * bw + bw * 0.22
      const today = i === r.week.length - 1
      const t1 = svg("text", { x: x + bw * 0.28, y: H - bh - 6, "text-anchor": "middle", class: "ws-week-n" })
      t1.textContent = String(w.arrived)
      const t2 = svg("text", { x: x + bw * 0.28, y: H + 22, "text-anchor": "middle", class: "ws-week-d" })
      t2.textContent = `${w.day.slice(5)} ${weekday(w.day)}`
      return [svg("rect", { x, y: H - bh, width: bw * 0.56, height: bh, class: today ? "ws-bar on" : "ws-bar" }), t1, t2]
    }),
  )
  const tabFor = (link: string): ClinicTab | null => (link === "appointments" || link === "recall" || link === "content" ? link : null)
  return h("div", { class: "stack" },
    h("section", { class: "ws-stats" },
      stat("今日预约", r.stats.booked),
      stat("已到诊", r.stats.arrived),
      stat("新建档", r.stats.new_records),
      stat("回访到期", r.stats.recall_due),
      stat("空档", `${(r.stats.gap_slots / 2).toFixed(1).replace(/\.0$/, "")} 小时`, "按 30 分钟一段计"),
    ),
    h("div", { class: "grid two" },
      h("section", { class: "card ws-card" },
        h("div", { class: "row between" }, h("h2", null, `${r.day} ${weekday(r.day)} · 日报`), h("span", { class: `pill ${r.status === "signed" ? "tone-good" : "tone-muted"}` }, status)),
        aiNote(`${GENERATOR_TEXT[r.generator] ?? r.generator}。签发后定稿，不能再改。`),
        h("ol", { class: "ws-items" }, r.items.map(i => {
          const tab = i.link === "queue" ? null : tabFor(i.link)
          return h("li", { class: `ws-item tone-${i.tone}` },
            h("span", null, i.text),
            tab ? h("a", { class: "small", href: routeHash({ page: "clinic", id, tab, day: null, month: null }) }, "去处理 →") : i.link === "queue" ? h("a", { class: "small", href: `#/admin/projects/${id}/queue` }, "去审核 →") : null,
          )
        })),
        h("div", { class: "row" },
          r.status !== "signed" ? h("button", { class: "btn ghost", on: { click: async () => { try { await api.generateReport(id, r.day); toast("已生成草稿", "good"); reload() } catch (e) { fail(e) } } } }, r.status === "draft" ? "重新生成草稿" : "生成草稿") : null,
          r.status === "draft" && isAdmin(p.my_role)
            ? h("button", { class: "btn", ...(r.can_sign ? {} : { disabled: true }), on: { click: async () => { try { await api.signReport(id, r.day); toast("日报已签发", "good"); reload() } catch (e) { fail(e) } } } }, "签发日报")
            : null,
          r.status === "draft" && !isAdmin(p.my_role) ? h("span", { class: "muted small" }, "由科室或机构管理员签发") : null,
        ),
      ),
      h("section", { class: "card ws-card" }, h("h2", null, "近 7 天到诊"), chart),
    ),
  )
}

// ---- 预约 --------------------------------------------------------------------------

function apptBlock(a: ApptView, day: DayView, reload: () => void): HTMLElement {
  const b = place(day, a.starts_at, a.minutes)
  const moves = nextStatuses(a.status)
  return h("div", { class: `ws-appt st-${a.status} src-${a.source}`, style: `top:${(b.top * 100).toFixed(3)}%;height:${(b.height * 100).toFixed(3)}%`, tabindex: 0 },
    h("div", { class: "ws-appt-t" }, `${clock(a.starts_at)}–${clock(a.ends_at)}`, a.source === "ai_gap" ? h("span", { class: "ws-tag" }, "AI 补位") : null),
    h("strong", null, a.patient_name), h("span", null, ` ${a.kind}`),
    h("div", { class: "ws-appt-s" }, APPT_STATUS_TEXT[a.status], a.practitioner_name ? ` · ${a.practitioner_name}` : ""),
    moves.length ? h("div", { class: "ws-appt-act" }, moves.map(m => h("button", { class: "chip", on: { click: async () => { try { await api.apptStatus(a.id, m.to); reload() } catch (e) { fail(e) } } } }, m.label))) : null,
  )
}

async function bookDialog(projectId: string, patients: ClinicPatient[], team: PractitionerView[], preset: { record_id?: string; resource_id: string; starts_at: string; minutes?: number }, source: "staff" | "ai_gap", reload: () => void): Promise<void> {
  // Resources and services come from the department's own schedule (日历与资源).
  const sched = await api.schedule(projectId).catch(() => null)
  if (!sched) return fail(new Error("读取科室资源失败"))
  const resources = sched.resources.filter(x => x.active)
  const services = sched.services.filter(x => x.active)
  const r = await dialog("新建预约", [
    { name: "record_id", label: "患者", value: preset.record_id ?? "", options: patients.map(x => ({ value: x.record_id, label: `${x.name} · ${x.record_no}` })) },
    { name: "service_id", label: "服务项目", value: services[0]?.id ?? "", options: services.map(x => ({ value: x.id, label: `${x.name} · ${x.minutes} 分钟` })) },
    { name: "resource_id", label: "椅位 / 诊室 / 设备", value: preset.resource_id || resources[0]?.id || "", options: resources.map(x => ({ value: x.id, label: `${x.name}（${x.kind_label}）` })) },
    { name: "starts_at", label: "开始时间", type: "datetime-local", value: preset.starts_at, required: true },
    { name: "minutes", label: "时长（分钟，留空按项目时长）", type: "number", value: preset.minutes ? String(preset.minutes) : "" },
    { name: "practitioner_id", label: "医生", value: "", options: [{ value: "", label: "未指定" }, ...team.map(d => ({ value: d.id, label: `${d.name} · ${d.title}` }))] },
  ], "预约")
  if (!r) return
  try {
    await api.book(projectId, {
      record_id: r.record_id ?? "", resource_id: r.resource_id ?? "", starts_at: (r.starts_at ?? "").slice(0, 16),
      ...(r.service_id ? { service_id: r.service_id } : {}), ...(r.minutes ? { minutes: Number(r.minutes) } : {}),
      ...(r.practitioner_id ? { practitioner_id: r.practitioner_id } : {}), source,
    })
    toast("已预约", "good")
    reload()
  } catch (e) { fail(e) }
}

function appointmentsPanel(p: ManagedProject, day: DayView, patients: ClinicPatient[], reload: () => void): HTMLElement {
  const id = p.project.id
  const nav = (d: string) => go({ page: "clinic", id, tab: "appointments", day: d, month: null })
  const opens = day.hours.map(x => x[0] ?? "09:00")
  const open = opens.reduce((a, b) => (a < b ? a : b), "23:59")
  const close = day.hours.map(x => x[1] ?? "17:00").reduce((a, b) => (a > b ? a : b), "00:00")
  const ticks: string[] = []
  for (let m = Number(open.slice(0, 2)); m <= Number(close.slice(0, 2)); m++) ticks.push(`${String(m).padStart(2, "0")}:00`)
  const breaks = day.hours.slice(0, -1).map((x, i) => ({ from: x[1] ?? "12:00", to: day.hours[i + 1]?.[0] ?? "14:00" }))
  const column = (res: DayView["resources"][number]) => h("div", { class: "ws-col" },
    h("div", { class: "ws-col-h" }, res.name, res.name.includes(res.kind_label) ? null : h("span", { class: "muted small" }, ` ${res.kind_label}`)),
    h("div", { class: "ws-col-b" },
      breaks.map(br => {
        const b = place(day, `${day.day}T${br.from}`, Math.max(0, (Number(br.to.slice(0, 2)) * 60 + Number(br.to.slice(3))) - (Number(br.from.slice(0, 2)) * 60 + Number(br.from.slice(3)))))
        return h("div", { class: "ws-break", style: `top:${b.top * 100}%;height:${b.height * 100}%` }, "午休")
      }),
      day.gaps.filter(g => g.resource_id === res.id).map(g => {
        const b = place(day, g.starts_at, g.minutes)
        return h("button", { class: "ws-gap", style: `top:${b.top * 100}%;height:${b.height * 100}%`, title: `空档 ${clock(g.starts_at)}–${clock(g.ends_at)}`, on: { click: () => void bookDialog(id, patients, day.care_team, { resource_id: res.id, starts_at: g.starts_at }, "staff", reload) } }, `空档 ${clock(g.starts_at)}`)
      }),
      day.appointments.filter(a => a.resource_id === res.id && a.status !== "cancelled").map(a => apptBlock(a, day, reload)),
    ),
  )
  const isToday = day.day === day.today
  return h("div", { class: "stack" },
    h("div", { class: "row between wrap" },
      h("div", { class: "row" },
        h("button", { class: "btn ghost small", on: { click: () => nav(shiftDay(day.day, -1)) } }, "← 前一天"),
        h("strong", { class: "ws-day" }, `${day.day} ${weekday(day.day)}${isToday ? " · 今天" : ""}`),
        h("button", { class: "btn ghost small", on: { click: () => nav(shiftDay(day.day, 1)) } }, "后一天 →"),
        isToday ? null : h("button", { class: "btn ghost small", on: { click: () => nav(day.today) } }, "回到今天"),
      ),
      h("div", { class: "row" },
        h("span", { class: "muted small" }, `已预约 ${day.counts.booked} · 已到诊 ${day.counts.arrived} · 已完成 ${day.counts.done} · 爽约 ${day.counts.no_show}`),
        h("button", { class: "btn small", on: { click: () => void bookDialog(id, patients, day.care_team, { resource_id: day.gaps[0]?.resource_id ?? day.resources[0]?.id ?? "", starts_at: `${day.day}T${day.gaps[0] ? clock(day.gaps[0].starts_at) : "09:00"}` }, "staff", reload) } }, "新建预约"),
      ),
    ),
    day.closed ? h("p", { class: "notice warn" }, `这天不开诊：${day.closed}。可以在「日历与资源」里修改。`) : null,
    !day.closed && day.hours.length === 0 ? h("p", { class: "notice warn" }, "这天不在开诊时间内。可以在「日历与资源」里修改每周开诊时间。") : null,
    h("div", { class: "ws-sched-wrap" },
      h("section", { class: "card ws-sched", style: `--cols:${day.resources.length}` },
        h("div", { class: "ws-ticks" }, h("div", { class: "ws-col-h" }), h("div", { class: "ws-col-b" }, ticks.map(t => {
          const b = place(day, `${day.day}T${t}`, 0)
          return h("span", { style: `top:${b.top * 100}%` }, t)
        }))),
        day.resources.map(column),
      ),
      h("aside", { class: "card ws-card ws-suggest" },
        h("h2", null, "AI 补位建议"),
        aiNote("从空档里挑出能放下 60 分钟的时段，配给回访已到期、且本人同意接收回访的患者。预约前请先和患者确认。"),
        day.suggestions.length === 0 ? h("p", { class: "muted" }, isToday || day.day > day.today ? "今天没有可补位的空档或到期患者。" : "过去的日期不做补位建议。") : null,
        h("ul", { class: "ws-list" }, day.suggestions.map(s => h("li", null,
          h("div", null, h("strong", null, s.patient_name), h("span", { class: "muted small" }, ` · ${s.resource} ${clock(s.starts_at)} · ${s.kind}`)),
          h("p", { class: "muted small" }, s.reason),
          h("button", { class: "btn small", on: { click: async () => {
            try {
              await api.book(id, { record_id: s.record_id, resource_id: s.resource_id, starts_at: s.starts_at, minutes: s.minutes, kind: s.kind, source: "ai_gap" })
              toast(`已为 ${s.patient_name} 预约 ${clock(s.starts_at)}`, "good")
              reload()
            } catch (e) { fail(e) }
          } } }, "确认预约"),
        ))),
      ),
    ),
    day.appointments.some(a => a.status === "cancelled") ? h("p", { class: "muted small" }, `已取消：${day.appointments.filter(a => a.status === "cancelled").map(a => `${clock(a.starts_at)} ${a.patient_name}`).join("、")}`) : null,
  )
}

// ---- 患者档案 -----------------------------------------------------------------------

function patientsPanel(patients: ClinicPatient[]): HTMLElement {
  const body = h("tbody")
  const draw = (q: string) => {
    const rows = patients.filter(x => !q || x.name.includes(q) || x.record_no.toLowerCase().includes(q.toLowerCase()) || x.phone_masked.slice(-4).includes(q))
    body.replaceChildren(...rows.map(x => h("tr", null,
      h("td", { class: "mono" }, x.record_no),
      h("td", null, h("a", { href: `#/admin/patients/${x.record_id}` }, x.name)),
      h("td", null, [SEX[x.sex], x.age !== null ? `${x.age} 岁` : ""].filter(Boolean).join(" · ")),
      h("td", { class: "mono" }, x.phone_masked),
      h("td", null, x.channel_label),
      h("td", null, h("span", { class: `pill ${x.recall_consent ? "tone-good" : "tone-muted"}` }, x.recall_consent ? "同意回访" : "未授权")),
      h("td", null, x.last_visit ?? "—"),
      h("td", null, x.next_visit ? x.next_visit.replace("T", " ") : "—"),
    )))
    if (rows.length === 0) body.append(h("tr", null, h("td", { colspan: 8, class: "muted" }, "没有匹配的患者")))
  }
  draw("")
  return h("div", { class: "stack" },
    h("div", { class: "row between" },
      h("input", { type: "search", placeholder: "搜索姓名、档案号或手机尾号", "aria-label": "搜索患者", class: "ws-search", on: { input: e => draw((e.target as HTMLInputElement).value.trim()) } }),
      h("span", { class: "muted small" }, `共 ${patients.length} 份档案 · 手机号只显示前三后四位`),
    ),
    h("table", { class: "table card" },
      h("thead", null, h("tr", null, ["档案号", "姓名", "性别 · 年龄", "手机", "来源", "回访授权", "上次就诊", "下次预约"].map(t => h("th", null, t)))),
      body,
    ),
  )
}

export async function clinicRecordPage(recordId: string, reload: () => void): Promise<HTMLElement> {
  const r = await api.clinicRecord(recordId)
  const pid = r.project.id
  const x = r.patient
  const projects = await api.projects()
  const me = projects.find(p => p.project.id === pid)
  return h("main", { class: "page ws" },
    h("header", { class: "ws-head" },
      h("a", { href: routeHash({ page: "clinic", id: pid, tab: "patients", day: null, month: null }), class: "muted small" }, "← 患者档案"),
      h("p", { class: "ws-eyebrow" }, `${r.project.org.name} · ${r.project.department?.name ?? r.project.name}`),
      h("h1", null, x.name, h("span", { class: "muted ws-sub" }, ` ${x.record_no}`)),
      h("p", { class: "muted" }, [SEX[x.sex], x.age !== null ? `${x.age} 岁` : "", x.phone_masked, `来源：${x.channel_label}`, `建档 ${x.created_at}`, x.primary_practitioner ? `责任医生：${x.primary_practitioner}` : ""].filter(Boolean).join(" · ")),
    ),
    h("div", { class: "grid two" },
      h("section", { class: "card ws-card" },
        h("h2", null, "建档资料"),
        r.intake.length ? h("dl", { class: "intake" }, r.intake.flatMap(i => [h("dt", null, i.label), h("dd", null, i.value)])) : h("p", { class: "muted" }, "没有填写"),
        h("h2", null, "授权"),
        h("ul", { class: "ws-list" }, r.consents.map(c => h("li", { class: "row between" }, h("span", null, c.label), h("span", { class: `pill ${c.granted ? "tone-good" : "tone-muted"}` }, c.granted ? `已同意${c.at ? ` · ${c.at}` : ""}` : "未同意")))),
        h("p", { class: "muted small" }, "授权只能由患者本人（或代管家人）在小程序里修改。未同意回访的患者不会出现在补位和回访名单里。"),
      ),
      h("section", { class: "card ws-card" },
        h("h2", null, "回访计划"),
        r.recall.length === 0 ? h("p", { class: "muted" }, "本科室还没有设置回访规则。") : null,
        h("ul", { class: "ws-list" }, r.recall.map(c => h("li", null,
          h("div", { class: "row between" }, h("strong", null, c.name), h("span", { class: `pill ${c.due ? "tone-warn" : "tone-muted"}` }, c.due ? (c.contacted_at ? `已排队回访 ${c.contacted_at}` : "已到期") : c.due_at ? `到期 ${c.due_at}` : "无记录")),
          h("p", { class: "muted small" }, c.last_at ? `上次${c.kind} ${c.last_at} · 每 ${c.interval_days} 天` : `还没有${c.kind}记录`),
        ))),
        h("h2", null, "服务团队"),
        h("p", null, r.care_team.map(d => `${d.name}（${d.title}）`).join("、") || "—"),
      ),
    ),
    h("section", { class: "card ws-card" },
      h("div", { class: "row between" },
        h("h2", null, "就诊记录"),
        me ? h("button", { class: "btn small", on: { click: () => void bookDialog(pid, [x], r.care_team, { record_id: x.record_id, resource_id: "", starts_at: "" }, "staff", reload) } }, "为患者预约") : null,
      ),
      r.appointments.length === 0 ? h("p", { class: "muted" }, "还没有就诊记录") : h("table", { class: "table" },
        h("thead", null, h("tr", null, ["时间", "项目", "椅位 / 诊室", "医生", "状态", "来源"].map(t => h("th", null, t)))),
        h("tbody", null, r.appointments.map(a => h("tr", null,
          h("td", { class: "mono" }, a.starts_at.replace("T", " ")), h("td", null, a.kind), h("td", null, a.resource),
          h("td", null, a.practitioner_name ?? "—"), h("td", null, h("span", { class: `pill st-${a.status}` }, APPT_STATUS_TEXT[a.status])), h("td", { class: "muted" }, APPT_SOURCE_TEXT[a.source]),
        ))),
      ),
    ),
  )
}

// ---- 医生 IP · 内容 -------------------------------------------------------------------

function contentCard(c: ContentView, channels: { value: string; label: string }[], reload: () => void): HTMLElement {
  const draft = c.status === "draft"
  const text = h("textarea", { class: "ws-body", rows: Math.min(16, Math.max(5, c.body.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 34)), 1))), "aria-label": "正文", ...(draft ? {} : { readonly: true }) }, c.body)
  const picks = channels.map(ch => h("label", { class: "chip ws-check" }, h("input", { type: "checkbox", value: ch.value, ...(c.channels.includes(ch.value) ? { checked: true } : {}) }), ch.label))
  const date = h("input", { type: "date", value: c.scheduled_for, "aria-label": "计划发布日期" })
  const save = async () => {
    try {
      await api.editContent(c.id, {
        ...(draft ? { body: text.value } : {}),
        channels: picks.map(p => p.querySelector("input")!).filter(i => i.checked).map(i => i.value),
        scheduled_for: date.value,
      })
      toast("已保存，合规检查已重新运行", "good")
      reload()
    } catch (e) { fail(e) }
  }
  const failing = c.checks.filter(k => !k.passed)
  return h("article", { class: "card ws-card ws-content" },
    h("div", { class: "row between" },
      h("div", null, h("span", { class: "ws-label" }, `${c.format_label} · ${c.practitioner_name}`), h("h3", null, c.topic)),
      h("span", { class: `pill ${draft ? "tone-muted" : "tone-good"}` }, draft ? "草稿" : `已签发 ${c.signed_at ?? ""}`),
    ),
    aiNote(`${GENERATOR_TEXT[c.generator] ?? c.generator} · 医生补全专业内容并本人签发后才能发布。`),
    text,
    h("ul", { class: "ws-checks" }, c.checks.map(k => h("li", { class: k.passed ? "ok" : "bad" }, h("span", { "aria-hidden": "true" }, k.passed ? "✓" : "✕"), ` ${k.label}`, k.hits.length ? h("span", { class: "muted small" }, `：${k.hits.join("、")}`) : null))),
    h("div", { class: "row wrap" }, h("span", { class: "muted small" }, "发布到"), picks, date),
    h("div", { class: "row between wrap" },
      h("span", { class: "muted small" }, `带来建档申请 ${c.inquiries} 份 · 更新于 ${c.updated_at}`),
      h("div", { class: "row" },
        h("button", { class: "btn ghost small", on: { click: () => void save() } }, "保存"),
        draft ? h("button", { class: "btn small", ...(c.can_sign ? {} : { disabled: true, title: failing.length ? `未通过：${failing.map(f => f.label).join("、")}` : "只能由署名医生本人签发" }), on: { click: async () => { try { await api.signContent(c.id); toast("已签发", "good"); reload() } catch (e) { fail(e) } } } }, "医生签发") : null,
      ),
    ),
    draft && !c.can_sign ? h("p", { class: "muted small" }, failing.length ? `还有 ${failing.length} 项检查未通过。` : `只能由 ${c.practitioner_name} 本人签发。`) : null,
  )
}

function contentPanel(p: ManagedProject, board: Awaited<ReturnType<typeof api.content>>, reload: () => void): HTMLElement {
  const form = h("form", { class: "card ws-card ws-draft" },
    h("h2", null, "生成内容草稿"),
    aiNote("按医生的职称与专长生成结构，专业内容留给医生补充。不写疗效承诺、不用患者照片。"),
    h("div", { class: "row wrap" },
      h("label", { class: "field" }, h("span", null, "署名医生"), h("select", { name: "doc" }, board.practitioners.map(d => h("option", { value: d.id }, `${d.name} · ${d.title}`)))),
      h("label", { class: "field" }, h("span", null, "形式"), h("select", { name: "format" }, board.formats.map(f => h("option", { value: f.value }, f.label)))),
      h("label", { class: "field grow" }, h("span", null, "主题"), h("input", { name: "topic", required: true, maxlength: 60, placeholder: "例如：洗牙会不会伤牙？" })),
      h("button", { class: "btn", type: "submit" }, "生成草稿"),
    ),
  )
  form.addEventListener("submit", async e => {
    e.preventDefault()
    const f = new FormData(form)
    try {
      await api.draftContent(p.project.id, { practitioner_id: String(f.get("doc")), format: String(f.get("format")), topic: String(f.get("topic")) })
      toast("草稿已生成", "good")
      reload()
    } catch (err) { fail(err) }
  })
  const drafts = board.items.filter(c => c.status === "draft")
  const signed = board.items.filter(c => c.status === "signed")
  return h("div", { class: "stack" },
    h("section", { class: "ws-stats" },
      stat("草稿", drafts.length), stat("已签发", signed.length),
      stat("内容带来的建档申请", board.items.reduce((a, c) => a + c.inquiries, 0), "邀请卡标记了来源内容时计入"),
    ),
    form,
    board.items.length === 0 ? h("p", { class: "card muted" }, "还没有内容。") : null,
    h("div", { class: "grid two" }, board.items.map(c => contentCard(c, board.channels, reload))),
  )
}

// ---- 私域复购 ------------------------------------------------------------------------

function recallPanel(p: ManagedProject, b: RecallBoard, reload: () => void): HTMLElement {
  const send = async (rule: string, name: string, n: number) => {
    const r = await dialog(`发起「${name}」回访`, [
      { name: "channel", label: "发送方式", value: b.channels[0]?.value ?? "wecom", options: b.channels },
    ], `排队 ${n} 人`)
    if (!r) return
    try {
      const out = await api.sendRecall(p.project.id, rule, r.channel ?? "")
      toast(`已排队 ${out.queued} 人${out.skipped_unauthorized ? `，${out.skipped_unauthorized} 人未授权已跳过` : ""}${out.skipped_contacted ? `，${out.skipped_contacted} 人已联系过` : ""}`, "good")
      if (out.preview) await dialog("消息预览（第一位）", [{ name: "x", label: out.preview, type: "hidden", hint: out.delivery }], "知道了")
      reload()
    } catch (e) { fail(e) }
  }
  return h("div", { class: "stack" },
    h("p", { class: "notice" }, b.delivery),
    h("section", { class: "grid" }, b.rules.map(r => {
      const pending = b.due.filter(d => d.rule_id === r.id && d.authorized && !d.contacted_at).length
      return h("article", { class: "card ws-card" },
        h("span", { class: "ws-label" }, `每 ${r.interval_days} 天 · ${r.kind}`),
        h("h3", null, r.name),
        h("div", { class: "ws-mini" }, stat("到期", r.due), stat("同意回访", r.authorized), stat("已排队", r.contacted), stat("回访后预约", r.booked)),
        h("button", { class: "btn small", ...(pending ? {} : { disabled: true }), on: { click: () => void send(r.id, r.name, pending) } }, pending ? `发起回访（${pending} 人）` : "没有待回访的人"),
      )
    })),
    h("table", { class: "table card" },
      h("thead", null, h("tr", null, ["患者", "回访", "上次", "到期", "超期", "授权", "状态"].map(t => h("th", null, t)))),
      h("tbody", null, b.due.length === 0 ? h("tr", null, h("td", { colspan: 7, class: "muted" }, "没有到期的患者")) : b.due.map(d => h("tr", null,
        h("td", null, h("a", { href: `#/admin/patients/${d.record_id}` }, d.patient_name), h("span", { class: "muted small" }, ` ${d.record_no}`)),
        h("td", null, d.rule_name), h("td", null, d.last_at), h("td", null, d.due_at), h("td", null, `${d.overdue_days} 天`),
        h("td", null, h("span", { class: `pill ${d.authorized ? "tone-good" : "tone-muted"}` }, d.authorized ? "同意" : "未授权")),
        h("td", { class: "muted" }, d.contacted_at ? `已排队 ${d.contacted_at}` : d.authorized ? "待回访" : "不联系"),
      ))),
    ),
  )
}

// ---- 增长管理 ------------------------------------------------------------------------

function growthPanel(p: ManagedProject, g: GrowthView, reload: () => void): HTMLElement {
  const id = p.project.id
  const nav = (m: string) => go({ page: "clinic", id, tab: "growth", day: null, month: m })
  const top = Math.max(1, g.funnel.impressions)
  const edit = async (channel: string, label: string, impressions: number, inquiries: number) => {
    const r = await dialog(`${g.month} · ${label}`, [
      { name: "impressions", label: "曝光（平台后台数据）", type: "number", value: String(impressions), required: true },
      { name: "inquiries", label: "咨询（私信、留资等）", type: "number", value: String(inquiries), required: true },
    ], "保存")
    if (!r) return
    try {
      await api.setChannelStats(id, { month: g.month, channel, impressions: Number(r.impressions), inquiries: Number(r.inquiries) })
      toast("已保存", "good")
      reload()
    } catch (e) { fail(e) }
  }
  return h("div", { class: "stack" },
    h("div", { class: "row between" },
      h("div", { class: "row" },
        h("button", { class: "btn ghost small", on: { click: () => nav(shiftMonth(g.month, -1)) } }, "← 上月"),
        h("strong", { class: "ws-day" }, g.month),
        h("button", { class: "btn ghost small", on: { click: () => nav(shiftMonth(g.month, 1)) } }, "下月 →"),
      ),
      h("span", { class: "muted small" }, "曝光、咨询由管理员按平台后台手填；没有手填时，咨询按带来源的建档申请计。预约、到诊、复购按本科室的预约记录计。"),
    ),
    h("section", { class: "card ws-card" },
      h("h2", null, "转化漏斗"),
      h("ol", { class: "ws-funnel" }, FUNNEL_STEPS.map((s, i) => {
        const v = g.funnel[s.key]
        const prev = i > 0 ? g.funnel[FUNNEL_STEPS[i - 1]!.key] : null
        return h("li", null,
          h("span", { class: "ws-label" }, s.label),
          h("div", { class: "ws-fbar" }, h("i", { style: `width:${Math.max(0.6, i === 0 ? 100 : Math.min(100, Math.sqrt(v / top) * 100))}%` })),
          h("strong", null, v.toLocaleString("zh-CN")),
          h("span", { class: "muted small" }, prev !== null ? `转化 ${rate(v, prev)}` : ""),
        )
      })),
      h("p", { class: "muted small" }, "条形长度按平方根缩放，便于同时看清曝光和到诊。"),
    ),
    h("table", { class: "table card" },
      h("thead", null, h("tr", null, ["渠道", "曝光", "咨询", "预约", "到诊", "复购到诊", "咨询→到诊", ""].map((t, i) => h("th", i > 0 && i < 7 ? { class: "num" } : null, t)))),
      h("tbody", null, g.channels.map(c => h("tr", null,
        h("td", null, c.label),
        h("td", { class: "num" }, c.impressions ? c.impressions.toLocaleString("zh-CN") : "—"),
        h("td", { class: "num" }, String(c.inquiries), c.inquiries_counted ? h("span", { class: "muted small" }, " 自动") : null),
        h("td", { class: "num" }, String(c.bookings)), h("td", { class: "num" }, String(c.arrivals)), h("td", { class: "num" }, String(c.repeat)),
        h("td", { class: "num" }, rate(c.arrivals, c.inquiries)),
        h("td", null, g.can_edit ? h("button", { class: "chip", on: { click: () => void edit(c.channel, c.label, c.impressions, c.inquiries) } }, "填数") : null),
      ))),
    ),
  )
}
