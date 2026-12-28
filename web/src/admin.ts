// Staff console: projects, 建档 queue, invitations, care team, and the oncology study.

import { ApiFailure, api, qrcodeUrl } from "./api.ts"
import { dialog, h, toast } from "./dom.ts"
import { validDay, validPin } from "./model.ts"
import { CARE_LINE_ICON, REQUEST_STATUS_TEXT, reviewItem, roleLabel, staffProjects } from "../../miniapp/miniprogram/lib/view.ts"
import { ALERT_TEXT, CHECKLIST_TEXT, MODE_TEXT, VISIT_STATUS_TEXT, cohortItems, preconditionText, visitTitle } from "../../miniapp/miniprogram/lib/epro.ts"
import type { ManagedProject, MeView, RequestView } from "../../miniapp/miniprogram/lib/types.ts"
import type { ConfigView, Instrument } from "../../miniapp/miniprogram/lib/epro.ts"

const fail = (e: unknown) => toast(e instanceof ApiFailure || e instanceof Error ? e.message : "操作失败")

function tabs(items: { href: string; label: string; on: boolean }[]): HTMLElement {
  return h("nav", { class: "tabs", role: "tablist" }, items.map(i => h("a", { href: i.href, class: `tab ${i.on ? "on" : ""}`, role: "tab" }, i.label)))
}

// ---- project list ----------------------------------------------------------

export function adminPage(me: MeView, projects: ManagedProject[]): HTMLElement {
  const list = staffProjects(projects)
  const byOrg = new Map<string, { org: string; items: { p: ManagedProject; v: (typeof list)[number] }[] }>()
  projects.forEach((p, i) => {
    const key = p.project.org.id
    const g = byOrg.get(key) ?? { org: p.project.org.name, items: [] }
    const v = list[i]
    if (v) g.items.push({ p, v })
    byOrg.set(key, g)
  })
  return h("main", { class: "page" },
    h("h1", null, "机构工作台"),
    h("p", { class: "muted" }, `${me.account.display_name || "你"} · ${me.roles.map(r => `${r.org_name}${r.project_name ? ` · ${r.project_name}` : ""}（${roleLabel(r.role)}）`).join("；")}`),
    projects.length === 0 ? h("p", { class: "card muted" }, "你还没有被分配到任何项目。") : null,
    [...byOrg.values()].map(g => h("section", null,
      h("h2", null, g.org),
      h("div", { class: "grid" }, g.items.map(({ p, v }) => h("article", { class: "card project" },
        h("p", { class: "muted small" }, `${CARE_LINE_ICON[p.project.care_line]} ${p.project.template_name}`),
        h("h3", null, v.title),
        h("p", { class: "muted" }, `${v.place} · ${v.role}`),
        h("div", { class: "row wrap" },
          p.can_approve || v.canInvite
            ? h("a", { class: "btn small", href: `#/admin/projects/${p.project.id}/queue` }, v.pending ? `建档审核（${v.pending}）` : "建档审核")
            : null,
          v.canInvite ? h("a", { class: "btn small ghost", href: `#/admin/projects/${p.project.id}/invite` }, "邀请") : null,
          p.my_role !== "researcher" ? h("a", { class: "btn small", href: `#/admin/clinic/${p.project.id}/today` }, "科室工作台") : null,
          h("a", { class: "btn small ghost", href: `#/admin/projects/${p.project.id}/team` }, "医护团队"),
          v.isEpro ? h("a", { class: "btn small ghost", href: `#/admin/epro/${p.project.id}/cohort` }, "随访名单") : null,
          v.isEpro ? h("a", { class: "btn small ghost", href: `#/admin/epro/${p.project.id}/settings` }, "研究设置") : null,
        ),
      ))),
    )),
  )
}

// ---- one project -------------------------------------------------------------

export async function projectPage(p: ManagedProject, tab: "queue" | "invite" | "team", reload: () => void): Promise<HTMLElement> {
  const base = `#/admin/projects/${p.project.id}`
  const head = h("header", null,
    h("a", { href: "#/admin", class: "muted small" }, "← 工作台"),
    h("h1", null, p.project.name),
    h("p", { class: "muted" }, [p.project.org.name, p.project.department?.name, p.project.template_name, roleLabel(p.my_role)].filter(Boolean).join(" · ")),
    tabs([
      { href: `${base}/queue`, label: `建档审核${p.pending_count ? `（${p.pending_count}）` : ""}`, on: tab === "queue" },
      { href: `${base}/invite`, label: "邀请", on: tab === "invite" },
      { href: `${base}/team`, label: "医护团队", on: tab === "team" },
    ]),
  )
  let body: HTMLElement
  if (tab === "team") {
    body = h("ul", { class: "card doctors" }, p.care_team.map(d => h("li", null,
      h("span", { class: "avatar", "aria-hidden": "true" }, d.name.slice(0, 1)),
      h("span", null, h("strong", null, d.name), " ", h("span", { class: "muted" }, [d.title, d.specialty, d.department].filter(Boolean).join(" · "))),
      h("span", { class: "pill" }, roleLabel(d.role)),
    )))
  } else if (tab === "invite") {
    body = invitePanel(p)
  } else {
    body = await queuePanel(p, reload)
  }
  return h("main", { class: "page" }, head, body)
}

async function queuePanel(p: ManagedProject, reload: () => void): Promise<HTMLElement> {
  const [pending, approved, templates] = await Promise.all([api.queue("pending"), api.queue("approved"), api.templates()])
  const fields = templates.templates.find(t => t.code === p.project.template_code)?.intake ?? []
  const mine = (rs: RequestView[]) => rs.filter(r => r.project.id === p.project.id)
  const rows = mine(pending)
  const approve = async (r: RequestView) => {
    const choice = await dialog(`为 ${r.person.name} 建档`, [{
      name: "doctor", label: "责任医生",
      options: [{ value: "", label: `邀请人（${r.inviter_name}）` }, ...p.care_team.map(d => ({ value: d.id, label: `${d.name} · ${d.title}` }))],
    }], "确认建档")
    if (!choice) return
    try {
      const done = await api.approve(r.id, choice.doctor || undefined)
      toast(`已建档 ${done.record?.record_no ?? ""}`, "good")
      reload()
    } catch (e) { fail(e) }
  }
  const reject = async (r: RequestView) => {
    const v = await dialog(`不通过 ${r.person.name} 的申请`, [{ name: "reason", label: "原因（申请人可见）", required: true }], "不通过")
    if (!v) return
    try {
      await api.reject(r.id, v.reason ?? "")
      toast("已处理", "good")
      reload()
    } catch (e) { fail(e) }
  }
  return h("div", null,
    rows.length === 0 ? h("p", { class: "card muted" }, "没有待审核的申请。") : null,
    h("div", { class: "grid" }, rows.map(r => {
      const item = reviewItem(r, fields)
      return h("article", { class: "card" },
        h("h3", null, item.person), h("p", { class: "muted" }, item.detail),
        h("p", { class: "small" }, item.inviter, " · ", item.since),
        h("dl", { class: "intake" }, item.intake.flatMap(i => [h("dt", null, i.label), h("dd", null, i.value)])),
        p.can_approve
          ? h("div", { class: "row end" },
              h("button", { class: "btn ghost", on: { click: () => void reject(r) } }, "不通过"),
              h("button", { class: "btn", on: { click: () => void approve(r) } }, "确认建档"))
          : h("p", { class: "muted small" }, "由机构或项目管理员确认建档"),
      )
    })),
    mine(approved).length
      ? h("section", null, h("h2", null, "已建档"), h("table", { class: "table card" },
          h("thead", null, h("tr", null, ["姓名", "档案号", "邀请", "建档时间"].map(t => h("th", null, t)))),
          h("tbody", null, mine(approved).map(r => h("tr", null,
            h("td", null, r.person.name), h("td", { class: "mono" }, r.record?.record_no ?? ""),
            h("td", null, r.inviter_name), h("td", null, (r.decided_at ?? "").slice(0, 16).replace("T", " ")),
          )))))
      : null,
    h("p", { class: "muted small" }, `状态说明：${Object.values(REQUEST_STATUS_TEXT).join(" / ")}`),
  )
}

const SOURCES: [string, string][] = [
  ["", "医生邀请卡（默认）"], ["referral", "老客转介"], ["wechat_channels", "视频号"], ["xiaohongshu", "小红书"],
  ["dianping", "大众点评"], ["douyin", "抖音"], ["official", "公众号"],
]

function invitePanel(p: ManagedProject): HTMLElement {
  const out = h("div", { class: "invite-out" })
  const card = h("form", { class: "card stack" },
    h("h3", null, "邀请卡（单人，7 天有效）"),
    h("p", { class: "muted small" }, "生成后在小程序里转发给对方。网页上只能生成和撤回。"),
    h("label", { class: "field" }, h("span", null, "对方称呼"), h("input", { name: "name", maxlength: 40, required: true })),
    h("label", { class: "field" }, h("span", null, "邀请医生"),
      h("select", { name: "doctor" }, h("option", { value: "" }, "我自己"), p.care_team.map(d => h("option", { value: d.id }, `${d.name} · ${d.title}`)))),
    h("label", { class: "field" }, h("span", null, "对方从哪里来（用于增长统计）"),
      h("select", { name: "source" }, SOURCES.map(([v, l]) => h("option", { value: v }, l)))),
    h("button", { class: "btn", type: "submit" }, "生成邀请卡"),
  )
  card.addEventListener("submit", async e => {
    e.preventDefault()
    const f = new FormData(card)
    try {
      const inv = await api.invite(p.project.id, { channel: "card", invitee_name: String(f.get("name")), ...(f.get("doctor") ? { practitioner_id: String(f.get("doctor")) } : {}) })
      const source = String(f.get("source") ?? "")
      if (source) await api.tagInvitation(inv.id, source).catch(fail)
      out.replaceChildren(h("div", { class: "card" },
        h("h3", null, inv.share.title), h("p", { class: "muted" }, inv.share.subtitle),
        h("p", { class: "small" }, "小程序页面：", h("code", null, inv.share.path)),
        h("p", { class: "muted small" }, `有效期至 ${inv.expires_at.slice(0, 16).replace("T", " ")}`),
        h("button", { class: "btn ghost small", on: { click: async () => { try { await api.revoke(inv.id); toast("已撤回", "good"); out.replaceChildren() } catch (err) { fail(err) } } } }, "撤回"),
      ))
    } catch (err) { fail(err) }
  })
  const poster = p.can_invite_qr
    ? h("div", { class: "card stack" },
        h("h3", null, "二维码海报（多人，90 天有效）"),
        h("p", { class: "muted small" }, "打印张贴在诊室或候诊区。扫码的人提交资料后，仍需管理员确认建档。"),
        h("button", { class: "btn", on: { click: async () => {
          try {
            const inv = await api.invite(p.project.id, { channel: "qr" })
            const img = h("img", { class: "poster-qr", alt: "小程序码" })
            out.replaceChildren(h("div", { class: "card poster" }, h("h3", null, p.project.org.name), h("p", null, p.project.name), img, h("p", { class: "muted small" }, "微信扫码 · 申请建档")))
            try { img.src = await qrcodeUrl(inv.token) } catch (err) { img.replaceWith(h("p", { class: "notice warn" }, err instanceof Error ? err.message : "小程序码生成失败")) }
          } catch (err) { fail(err) }
        } } }, "生成海报"),
      )
    : null
  return h("div", null, h("div", { class: "grid" }, card, poster), out)
}

// ---- oncology study ------------------------------------------------------------

export async function eproPage(projectId: string, tab: "cohort" | "settings", reload: () => void): Promise<HTMLElement> {
  const base = `#/admin/epro/${projectId}`
  const [ins, cohort] = await Promise.all([api.instrument(), api.cohort(projectId)])
  const head = h("header", null,
    h("a", { href: "#/admin", class: "muted small" }, "← 工作台"),
    h("h1", null, cohort.project_name),
    h("p", { class: "muted" }, `症状记录（MDASI-C） · ${roleLabel(cohort.my_role)} · ${cohort.real_enrollment_enabled ? "正式入组已开启" : "演示阶段（未开启正式入组）"}`),
    tabs([
      { href: `${base}/cohort`, label: "随访名单", on: tab === "cohort" },
      { href: `${base}/settings`, label: "研究设置", on: tab === "settings" },
    ]),
  )
  if (tab === "settings") return h("main", { class: "page" }, head, settingsPanel(await api.config(projectId), reload))
  const items = cohortItems(cohort, ins)
  return h("main", { class: "page" }, head,
    cohort.deidentified ? h("p", { class: "notice" }, "研究人员视图：只显示研究编号，不显示姓名和档案号。") : null,
    items.length === 0 ? h("p", { class: "card muted" }, "还没有入组的患者。患者在本项目建档后会自动入组。") : null,
    h("table", { class: "table card" },
      h("thead", null, h("tr", null, ["患者", "提醒", "待填", "最近"].map(t => h("th", null, t)))),
      h("tbody", null, items.map(i => h("tr", null,
        h("td", null, cohort.deidentified ? i.who : h("a", { href: `#/admin/records/${i.id}` }, i.who)),
        h("td", null, i.badges.map(b => h("span", { class: `pill tone-${b.tone}` }, b.text))),
        h("td", null, i.status),
        h("td", { class: "muted" }, i.line),
      ))),
    ),
    cohort.hidden.length
      ? h("details", { class: "card" }, h("summary", null, `已隐藏 ${cohort.hidden.length} 人`),
          h("ul", null, cohort.hidden.map(x => h("li", null, `${x.code} · ${x.hidden_at.slice(0, 10)} · ${x.hidden_reason} `,
            cohort.my_role === "org_admin" || cohort.my_role === "project_admin"
              ? h("button", { class: "btn small ghost", on: { click: async () => {
                  const r = await dialog(`恢复显示 ${x.code}`, [{ name: "reason", label: "原因（记入审计）", required: true }], "恢复")
                  if (!r) return
                  try { await api.restore(x.record_id, r.reason ?? ""); toast("已恢复", "good"); reload() } catch (e) { fail(e) }
                } } }, "恢复")
              : null))))
      : null,
  )
}

function settingsPanel(v: ConfigView, reload: () => void): HTMLElement {
  const c = v.config
  const askPin = async (title: string): Promise<string | null> => {
    const r = await dialog(title, [{ name: "pin", label: "签名密码（6 位数字）", type: "password", required: true }], "确认")
    if (!r) return null
    if (!validPin(r.pin ?? "")) { toast("签名密码须为 6 位数字"); return null }
    return r.pin ?? null
  }
  const editFields = async () => {
    const r = await dialog("修改研究信息", [
      { name: "ethics_approval_no", label: "伦理批件号", value: c.ethics_approval_no },
      { name: "ethics_approval_date", label: "伦理批准日期", value: c.ethics_approval_date, hint: "YYYY-MM-DD" },
      { name: "consent_version", label: "知情同意书版本", value: c.consent_version },
      { name: "instrument_version", label: "量表版本", value: c.instrument_version },
      { name: "instrument_licensed", label: "量表授权", value: c.instrument_licensed ? "true" : "false", options: [{ value: "false", label: "未取得" }, { value: "true", label: "已取得" }] },
      { name: "signature_pin", label: "签名密码（6 位数字）", type: "password", required: true },
    ], "保存")
    if (!r) return
    if (r.ethics_approval_date && !validDay(r.ethics_approval_date)) { toast("日期格式不正确"); return }
    try {
      await api.updateConfig(v.project_id, {
        ethics_approval_no: r.ethics_approval_no ?? "", ethics_approval_date: r.ethics_approval_date ?? "",
        consent_version: r.consent_version ?? "", instrument_version: r.instrument_version ?? "",
        instrument_licensed: r.instrument_licensed === "true", signature_pin: r.signature_pin ?? "",
      })
      toast("已保存", "good")
      reload()
    } catch (e) { fail(e) }
  }
  const toggleReal = async () => {
    const pin = await askPin(c.real_enrollment_enabled ? "关闭正式入组" : "开启正式入组")
    if (!pin) return
    try {
      await api.realEnrollment(v.project_id, !c.real_enrollment_enabled, pin)
      toast("已更新", "good")
      reload()
    } catch (e) { fail(e) }
  }
  const setPin = async () => {
    const r = await dialog("设置签名密码", [
      { name: "current", label: "当前签名密码（首次设置留空）", type: "password" },
      { name: "next", label: "新签名密码（6 位数字）", type: "password", required: true },
    ], "保存")
    if (!r) return
    if (!validPin(r.next ?? "")) { toast("签名密码须为 6 位数字"); return }
    try { await api.setPin(r.current ?? "", r.next ?? ""); toast("签名密码已保存", "good") } catch (e) { fail(e) }
  }
  const row = (k: string, val: string) => [h("dt", null, k), h("dd", null, val || "—")]
  return h("div", { class: "grid two" },
    h("section", { class: "card" },
      h("h3", null, "研究信息"),
      h("dl", { class: "intake" },
        row("研究编号", c.study_code), row("量表", `${c.instrument_version}（${c.instrument_licensed ? "已授权" : "未授权"}）`),
        row("预警规则", c.alert_rule_version), row("知情同意书", c.consent_version),
        row("伦理批件", [c.ethics_approval_no, c.ethics_approval_date].filter(Boolean).join(" · ")),
      ),
      v.can_edit ? h("div", { class: "row" }, h("button", { class: "btn small", on: { click: () => void editFields() } }, "修改"), h("button", { class: "btn small ghost", on: { click: () => void setPin() } }, "设置签名密码")) : null,
      h("h3", null, "正式入组"),
      h("p", null, c.real_enrollment_enabled
        ? `已开启（${c.real_enrollment_changed_by} · ${c.real_enrollment_changed_at.slice(0, 10)}）。新建档患者使用正式编号。`
        : "未开启。新建档患者使用演示编号（DEMO-）。"),
      v.missing_preconditions.length
        ? h("div", { class: "notice warn" }, h("p", null, "开启前还差："), h("ul", null,
            v.missing_preconditions.filter(k => !k.startsWith("checklist.")).map(k => h("li", null, preconditionText(k))),
            v.missing_preconditions.some(k => k.startsWith("checklist."))
              ? h("li", null, `上线清单还有 ${v.missing_preconditions.filter(k => k.startsWith("checklist.")).length} 项未勾选（见右侧）`)
              : null))
        : null,
      v.can_edit
        ? h("button", { class: `btn ${c.real_enrollment_enabled ? "ghost" : ""}`, ...(v.missing_preconditions.length && !c.real_enrollment_enabled ? { disabled: true } : {}), on: { click: () => void toggleReal() } },
            c.real_enrollment_enabled ? "关闭正式入组" : "开启正式入组")
        : null,
    ),
    h("section", { class: "card" },
      h("h3", null, "上线清单"),
      h("ul", { class: "checklist" }, v.checklist_keys.map(k => {
        const tick = c.checklist[k]
        const box = h("input", { type: "checkbox", ...(tick ? { checked: true } : {}), ...(v.can_edit ? {} : { disabled: true }) })
        box.addEventListener("change", async () => {
          try { await api.tick(v.project_id, k, box.checked); reload() } catch (e) { box.checked = !box.checked; fail(e) }
        })
        return h("li", null, h("label", null, box, " ", CHECKLIST_TEXT[k] ?? k), tick ? h("small", { class: "muted" }, ` ${tick.by} · ${tick.at.slice(0, 10)}`) : null)
      })),
    ),
  )
}

export async function participantPage(recordId: string, reload: () => void): Promise<HTMLElement> {
  const [d, ins] = await Promise.all([api.detail(recordId), api.instrument()])
  const insT: Instrument = ins
  const hideToggle = async (hidden: boolean) => {
    const r = await dialog(hidden ? "恢复显示" : "从名单中隐藏", [{ name: "reason", label: "原因（记入审计）", required: true }], "确认")
    if (!r) return
    try {
      await (hidden ? api.restore(recordId, r.reason ?? "") : api.hide(recordId, r.reason ?? ""))
      toast("已更新", "good")
      reload()
    } catch (e) { fail(e) }
  }
  return h("main", { class: "page" },
    h("a", { href: `#/admin/epro/${d.diary.project_id}/cohort`, class: "muted small" }, "← 随访名单"),
    h("h1", null, `${d.diary.person_name}${d.alias ? `（${d.alias}）` : ""}`),
    h("p", { class: "muted" }, `${d.diary.code} · ${d.diary.record_no} · 知情同意 ${d.consent_version || "（版本未填）"} · ${d.consent_at.slice(0, 10)}${d.withdrawn_at ? ` · 已退出：${d.withdraw_reason}` : ""}`),
    h("section", { class: "card" },
      h("h3", null, "化疗周期与评估"),
      d.diary.cycles.length === 0 ? h("p", { class: "muted" }, "尚未安排化疗周期（在小程序患者详情中录入）。") : null,
      h("table", { class: "table" },
        h("thead", null, h("tr", null, ["评估", "时间窗", "状态", "结果"].map(t => h("th", null, t)))),
        h("tbody", null, d.diary.cycles.flatMap(cy => cy.visits.map(v => h("tr", null,
          h("td", null, visitTitle(cy.cycle_no, v.label, insT)),
          h("td", { class: "muted" }, `${v.window_from} – ${v.window_to}`),
          h("td", null, h("span", { class: `pill tone-${VISIT_STATUS_TEXT[v.status].tone}` }, VISIT_STATUS_TEXT[v.status].text)),
          h("td", null, v.submission ? h("span", { class: `pill tone-${ALERT_TEXT[v.submission.alert].tone}` }, ALERT_TEXT[v.submission.alert].text) : ""),
        )))),
      ),
    ),
    h("section", { class: "card" },
      h("h3", null, "提交记录"),
      d.submissions.length === 0 ? h("p", { class: "muted" }, "还没有提交。") : null,
      h("table", { class: "table" },
        h("thead", null, h("tr", null, ["评估", "方式", "症状均分", "预警", "核对"].map(t => h("th", null, t)))),
        h("tbody", null, d.submissions.map(s => h("tr", null,
          h("td", null, visitTitle(s.cycle_no, s.visit_label, insT)),
          h("td", null, MODE_TEXT[s.mode]),
          h("td", null, s.display_mean === null ? "—" : s.display_mean.toFixed(1)),
          h("td", null, h("span", { class: `pill tone-${ALERT_TEXT[s.alert].tone}` }, ALERT_TEXT[s.alert].text), s.actions.length ? ` · 已处理 ${s.actions.length}` : ""),
          h("td", { class: "muted" }, [s.revised ? "已修订" : "", s.verification ? "已双人核对" : ""].filter(Boolean).join(" · ") || "—"),
        ))),
      ),
      h("p", { class: "muted small" }, "修订、双人核对和预警处理请在小程序中完成（需签名密码）。"),
    ),
    d.my_role === "admin"
      ? h("div", { class: "row end" }, h("button", { class: "btn ghost", on: { click: () => void hideToggle(false) } }, "从名单中隐藏"))
      : null,
  )
}
