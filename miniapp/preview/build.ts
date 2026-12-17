// Static review page: the mini-program's screens rendered in a browser from the
// real API responses in api/tests/golden/flow.json and epro.json, through the same
// view-models the pages use (miniprogram/lib/view.ts and lib/epro.ts). Writes dist-preview/index.html.
// The HTML approximates the WXML; the WeChat developer tools remain the reference.

import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import {
  THEMES, THEME_ORDER, fieldRows, homeModel, reviewItem, staffProjects, themeStyle,
} from "../miniprogram/lib/view.ts"
import type { HomeModel } from "../miniprogram/lib/view.ts"
import {
  ALERT_TEXT, VISIT_STATUS_TEXT, answer, cohortItems, diaryModel, emptyResponses, itemScreen, mismatchLines, reviewRows,
} from "../miniprogram/lib/epro.ts"
import type { Cohort, Diary, Instrument, ParticipantDetail, RunnerState, SubmitResult } from "../miniprogram/lib/epro.ts"
import type {
  HomeView, InvitationCreated, InvitationPreview, ManagedProject, RequestView, Templates, Theme,
} from "../miniprogram/lib/types.ts"

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8")
const calls = (JSON.parse(read("../../api/tests/golden/flow.json")) as { calls: { name: string; response: { data: unknown } }[] }).calls
const data = <T>(name: string): T => {
  const c = calls.find(x => x.name === name)
  if (!c) throw new Error(`golden call missing: ${name}`)
  return c.response.data as T
}
const eproCalls = (JSON.parse(read("../../api/tests/golden/epro.json")) as { calls: { name: string; response: { data: unknown } }[] }).calls
const eproData = <T>(name: string): T => {
  const c = eproCalls.find(x => x.name === name)
  if (!c) throw new Error(`epro golden call missing: ${name}`)
  return c.response.data as T
}
const templates = JSON.parse(read("../../ontology/templates.json")) as Templates

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

function phone(title: string, theme: Theme, body: string, caption: string): string {
  // Each frame carries its own theme variables, as the mini-program page root does.
  return `<figure class="shot"><div class="phone" style="${themeStyle(theme)}">
<div class="bar"><span>9:41</span><b>${esc(title)}</b><span>···</span></div>
<div class="scr">${body}</div></div><figcaption>${caption}</figcaption></figure>`
}

const chip = (text: string, tone = "") => `<span class="chip ${tone ? `tone-${tone}` : ""}">${esc(text)}</span>`
const doc = (d: { name: string; title: string; role?: string; specialty: string; primary?: boolean }) =>
  `<div class="doc"><span class="av">${esc(d.name[0])}</span><span class="grow"><span>${esc(d.name)} <small>${esc(d.title)}${d.role ? ` · ${esc(d.role)}` : ""}</small></span><small class="d">${esc(d.specialty)}</small></span>${d.primary ? chip("责任医生", "good") : ""}</div>`

function homeBody(m: HomeModel): string {
  return `<div class="row sp"><div><small>${esc(m.greeting)}</small><div class="h1">${esc(m.name)}</div></div><span class="av">我</span></div>
${m.persons.length > 1 ? `<div class="row wrap">${m.persons.map(p => chip(p.name, p.active ? "good" : "")).join("")}</div>` : ""}
${m.needsProfile ? `<div class="banner">完善个人资料后，才能接受医院或机构的建档邀请 ›</div>` : ""}
<div class="card"><div class="row sp"><b class="h2">健康状态</b>${chip(m.level.label, m.level.tone)}</div>
<p>${esc(m.headline)}</p><div class="row wrap">${m.readings.map(r => chip(`${r.name} ${r.value} · ${r.text}`, r.tone)).join("")}</div>
<span class="btn sm">记一笔</span></div>
<div class="h2 row sp">我的医护团队 <small>扫码加入 ›</small></div>
${!m.care.length && !m.pending.length ? `<div class="card empty">还没有建档。请扫描医院或机构的二维码，或打开医护分享给你的邀请卡。</div>` : ""}
${m.care.map(c => `<div class="card"><div class="row sp"><span class="grow"><b>${esc(c.title)}</b><small class="d">${esc(c.place)}</small></span>${chip(c.careLineLabel)}</div>
${c.doctors.map(doc).join("")}<small class="d">档案号 ${esc(c.recordNo)}</small>
${c.action ? `<div class="banner tone-${c.action.tone}">${esc(c.action.label)}${c.action.open ? " ›" : ""}</div>` : ""}</div>`).join("")}
${m.pending.map(p => `<div class="card"><b>${esc(p.title)}</b><small class="d">${esc(p.place)} · ${esc(p.since)} 提交 · 等待机构确认建档</small></div>`).join("")}
${m.isStaff ? `<span class="btn ghost">医护工作台：邀请与审核</span>` : ""}`
}

function fields(rows: ReturnType<typeof fieldRows>): string {
  return rows.map(r => `<div class="field"><small>${esc(r.label)}${r.required ? `<i>*</i>` : ""}</small><div>${esc(r.display || (r.kind === "select" ? "请选择" : r.kind === "date" ? "请选择日期" : "")) || "<span class=ph>请输入</span>"}</div></div>`).join("")
}

// ---- screens --------------------------------------------------------------

const staff = staffProjects(data<ManagedProject[]>("staff projects (doctor)"))[0]!
const card = data<InvitationCreated>("doctor shares a card")
const s1 = phone("医护工作台", "companion", `
<div class="card"><div class="field"><small>项目</small><div>${esc(staff.title)}</div><small class="d">${esc(staff.place)} · 我的身份：${esc(staff.role)}</small></div>
<div class="h2">邀请卡（一人一卡，7 天有效）</div><div class="field"><small>受邀人称呼（可选）</small><div>王女士</div></div>
<div class="banner"><b>${esc(card.share.title)}</b><small class="d">${esc(card.share.subtitle)} · 有效至 ${esc(card.expires_at.slice(0, 10))}</small>
<span class="btn">发送给患者</span><span class="btn ghost sm">撤回这张卡</span></div></div>`,
  "<b>1 · Colleague shares a card.</b> 林知远 is <i>staff</i> on 冠美口腔 口腔健康管理. The card is single-use, valid 7 days, and names 林知远 as the inviting doctor.")

const s2 = phone("微信", "bloom", `
<div class="chat"><div class="msg"><span class="av">林</span><div class="mp"><small>CareConnect 健康</small><b>${esc(card.share.title)}</b><div class="mpimg">${esc(card.share.subtitle)}</div><small>小程序</small></div></div></div>`,
  `<b>2 · The card arrives in WeChat.</b> Tapping it opens <code>${esc(card.share.path.replace(/t=.*/, "t=…"))}</code>. A QR poster opens the same page with <code>scene=t=…</code>.`)

const pv = data<InvitationPreview>("preview (anonymous)")
const profile = { name: "王丽", sex: "female", birth_date: "1978-05-02", phone: "13812345678" }
const s3 = phone(pv.project.org.name, "companion", `
<div class="card"><small class="d">${esc(pv.project.org.name)} · ${esc(pv.project.department?.name)}</small><div class="h1">${esc(pv.project.name)}</div>
<small class="d">${esc(pv.inviter_name)} 邀请${esc(pv.invitee_name || "您")}建立健康档案</small>${pv.practitioner ? doc({ ...pv.practitioner, role: "医生" }) : ""}</div>
<div class="card"><div class="field"><small>为谁建档</small><div>本人</div></div><small class="d">为家人建档？先添加家庭成员 ›</small></div>
<div class="card"><b class="h2">个人资料</b>${fields(fieldRows(pv.profile_fields, profile))}</div>
<div class="card"><b class="h2">${esc(pv.project.template_name)} · 建档信息</b>${fields(fieldRows(pv.intake, { chief_concern: "pain", allergies: "青霉素" }))}</div>
<span class="btn">提交建档申请</span>`,
  "<b>3 · The invited person completes profile and intake.</b> Profile fields are shared by all templates; the intake comes from the project's template (here: dental).")

const queue = data<RequestView[]>("admin queue")
const dental = templates.templates.find(t => t.code === "dental")!.intake
const s4 = phone("建档审核", "atelier", queue.map(r => {
  const it = reviewItem(r, dental)
  return `<div class="card"><div class="row sp"><b>${esc(it.person)}</b><small>${esc(it.since)}</small></div><small class="d">${esc(it.detail)}</small><small class="d">${esc(it.project)}</small><small class="d">${esc(it.inviter)}</small>
${it.intake.map(f => `<div class="field row sp"><small>${esc(f.label)}</small><span>${esc(f.value)}</span></div>`).join("")}
<div class="row"><span class="btn sm">确认建档</span><span class="btn ghost sm">不通过</span></div></div>`
}).join(""), "<b>4 · Project admin confirms.</b> Only an org or project admin can approve. Approval creates the record <code>GM-KQ-2026-0001</code> and sets the inviting doctor as 责任医生.")

const home = data<HomeView>("home after 建档")
const homeShots = THEME_ORDER.map(t =>
  phone("我的健康", t, homeBody(homeModel({ ...home, theme: t }, 9)), `<b>${esc(THEMES[t].label)}</b> · <code>${t}</code>`),
)
const before = phone("我的健康", "companion", homeBody(homeModel(data<HomeView>("home while pending"), 9)),
  "<b>Before confirmation.</b> Home already opens on the person; the request waits under the care section.")
const child = phone("我的健康", "companion", homeBody(homeModel({ ...data<HomeView>("child home"), theme: "companion" }, 18)),
  "<b>Family.</b> A child enrolled through the GP project's QR poster; the switcher changes whose health opens first.")

// ---- oncology ePRO (症状记录) ------------------------------------------------

const ins = eproData<Instrument>("instrument")
const eproHome = phone("我的健康", "almanac", homeBody(homeModel(eproData<HomeView>("home with T1 due"), 18)),
  "<b>Home.</b> The oncology care card carries today's task, straight from <code>/home</code>. Senior theme.")
const dm = diaryModel(eproData<Diary>("diary with T1 due"), ins)
const diaryShot = phone("症状记录", "almanac", `
<div class="h1">${esc(dm.title)}</div><small class="d">研究编号 ${esc(dm.code)}</small>
<div class="banner tone-warn">${esc(dm.notice)}</div>
${dm.pending ? `<div class="card"><div class="row sp"><b class="h2">今天要做</b>${chip(dm.pending.status, dm.pending.tone)}</div>
<b>${esc(dm.pending.title)}</b><small class="d">回想过去 24 小时，19 个问题，每题 0–10 分，约 3 分钟。${esc(dm.pending.until)}</small><span class="btn">开始填写</span></div>` : ""}
<div class="h2">记录</div>${dm.history.map(h => `<div class="card"><div class="row sp"><b>${esc(h.title)}</b>${chip(h.status, h.tone)}</div><small class="d">${esc(h.detail)}</small></div>`).join("")}`,
  "<b>1 · Diary.</b> T1 of cycle 1 is due today; T0 is overdue (it stays fillable, and staff can enter it from paper). DEMO: real enrolment is not open yet.")
let run: RunnerState = { index: 0, responses: emptyResponses(ins), startedAt: "" }
run = answer(run, ins, 6)
run = { ...run, index: 0 }
const scr = itemScreen(ins, run)!
const runnerShot = phone("症状记录", "almanac", `<div class="runner" style="background:${scr.background}">
<div class="row sp"><small>第 1 周期 · T1</small><small>${esc(scr.position)}</small></div>${chip(scr.domainText)}
<div class="h1">${esc(scr.label)}</div><p>${esc(scr.prompt)}</p>
<div class="scale">${scr.buttons.map(b => `<span class="score${b.selected ? " on" : ""}">${b.value}</span>`).join("")}</div>
<div class="row sp"><small>${esc(scr.anchors[0])}</small><small>${esc(scr.anchors[1])}</small></div>
<div class="row sp"><span class="btn ghost sm">上一题</span><span class="btn ghost sm">跳过此题</span></div><small class="d">答案会自动保存，中途退出下次可以接着填。</small></div>`,
  "<b>2 · One item per screen.</b> Large 0–10 buttons; the background warms gently with the score. Skipping leaves the item unanswered, which is not the same as 0.")
for (let i = 0; i < 19; i++) run = answer(run, ins, i === 0 ? 8 : i === 2 ? 4 : i === 14 ? null : 0)
const rv = reviewRows(ins, run.responses)
const reviewShot = phone("症状记录", "almanac", `<div class="h1">请核对</div><small class="d">${rv.filter(r => r.missing).length} 题未作答，点一下可以补答</small>
<div class="card">${rv.slice(0, 9).map(r => `<div class="field row sp"><span>${esc(r.label)}</span><span${r.missing ? ' class="req"' : ""}>${esc(r.text)} ›</span></div>`).join("")}<small class="d">… 共 19 项</small></div><span class="btn">提交</span>`,
  "<b>3 · Review.</b> Unanswered items are marked and can be answered before submitting.")
const res = eproData<SubmitResult>("patient submits T1")
const doneShot = phone("症状记录", "almanac", `<div class="card"><div class="h1">已提交，谢谢</div><small class="d">已答 ${res.submission.answered}/19 项</small>
${chip(ALERT_TEXT[res.submission.alert].text, ALERT_TEXT[res.submission.alert].tone)}<div class="banner tone-bad">${esc(res.safety)}</div></div><span class="btn">完成</span>`,
  "<b>4 · Done.</b> Pain at 8 triggers a high alert (rule v1: any symptom ≥7). The patient gets a safety message, and the nurse's list shows the alert.")
const cohort = eproData<Cohort>("cohort (nurse)")
const cohortShot = phone("随访名单", "companion", `<div class="h1">${esc(cohort.project_name)}</div><small class="d">我的身份：医护</small>
<div class="banner tone-warn">正式入组尚未开放：现在确认建档的患者均为演示受试者（DEMO 编号），数据不用于分析。</div>
${cohortItems(cohort, ins).map(it => `<div class="card"><b>${esc(it.who)}</b><small class="d">${esc(it.code)}${it.status ? " · 待填 " + esc(it.status) : ""}</small>
<div class="row wrap">${it.badges.map(b => chip(b.text, b.tone)).join("")}</div><small class="d">${esc(it.line)}</small></div>`).join("")}`,
  "<b>5 · Nurse's list.</b> Open alerts first, then overdue visits. A researcher sees the same list with study codes only.")
const det = eproData<ParticipantDetail>("participant detail")
const detailShot = phone("受试者详情", "companion", `<div class="h1">${esc(det.diary.person_name)}（${esc(det.alias)}）</div>
<small class="d">${esc(det.diary.code)} · 档案号 ${esc(det.diary.record_no)} · 随访中</small><small class="d">CRF 完整度：人口学 ${det.completeness.demographics}% · 临床 ${det.completeness.clinical}%</small>
<div class="h2 row sp">化疗周期 <small>安排下一周期 ›</small></div>
${det.diary.cycles.map(c => `<div class="card"><div class="row sp"><b>第 ${c.cycle_no} 周期 · 输注 ${esc(c.infusion_date)}</b><small>${det.cycles.find(x => x.cycle_no === c.cycle_no)?.rdi != null ? "RDI " + det.cycles.find(x => x.cycle_no === c.cycle_no)!.rdi : ""}</small></div>
${c.visits.map(v => `<div class="field"><div class="row sp"><span><b>${v.label}</b> <small>${esc(v.window_from.slice(5))}～${esc(v.window_to.slice(5))}</small></span>${chip(VISIT_STATUS_TEXT[v.status].text, VISIT_STATUS_TEXT[v.status].tone)}</div>
${v.submission ? `<small class="d">${v.submission.mode === "electronic" ? "本人小程序" : "纸质代录"}${v.submission.revised ? " · 已修订" : ""}${v.submission.verified ? " · 已核对" : ""}</small>` : ""}</div>`).join("")}</div>`).join("")}`,
  "<b>6 · Participant.</b> Visits by cycle with how each was entered, revised or verified; staff can schedule cycles, enter paper forms, log contacts, mark visits missed and record alert actions.")

// ---- this round: web sign-in, signature PIN, revise and double entry -------------

const ticketView = (JSON.parse(read("../../api/tests/golden/webauth.json")) as { calls: { name: string; response: { data: unknown } }[] }).calls
  .find(c => c.name === "app scans")!.response.data as { device: string; created_at: string }
const webLoginShot = phone("网页登录", "companion", `<div class="card" style="text-align:center"><div style="font-size:44px">💻</div>
<div class="h1">在电脑上登录 CareConnect？</div><small class="d">${esc(ticketView.device)} · ${esc(ticketView.created_at.slice(11, 16))} 发起</small>
<div class="banner tone-warn" style="text-align:left">请确认是你本人刚刚在电脑上打开的登录页。如果是别人发来的二维码，请点「不是我」。</div>
<div class="btn">确认登录（赵晴）</div><div class="btn ghost">不是我，取消</div></div>`,
  "<b>Web sign-in.</b> The browser shows a QR code; scanning it here opens this page. The phone shows which browser asked, so a code someone else sends is easy to refuse. The browser gets a 12-hour session once.")
const pinShot = phone("我的", "atelier", `<div class="h2">签名密码</div><div class="card"><small class="d">修订患者答案、修改研究设置、开启正式入组时需要再次输入。6 位数字，连续输错 5 次锁定 15 分钟。</small>
<div class="field">当前签名密码（首次设置留空）<br><span class="ph">······</span></div><div class="field">新签名密码<br><span class="ph">······</span></div><div class="field">再输一次<br><span class="ph">······</span></div><div class="btn sm">保存签名密码</div></div>`,
  "<b>Signature PIN</b> on 我的, for staff only.")
const reviseRows = reviewRows(ins, { ...emptyResponses(ins), s1: 5, s2: 2, s3: 7 })
const reviseShot = phone("修订 · DEMO-001", "companion", `<div class="h1">请核对</div><small class="d">第 1 周期 · T1 · 点一题修改</small>
<div class="card">${reviseRows.slice(0, 6).map(r => `<div class="row sp field"><span>${esc(r.label)}</span><span>${esc(r.text)} ›</span></div>`).join("")}<small class="d">…</small></div>
<div class="card"><div class="field">修订原因（记入审计）<br><span class="ph">对照纸质问卷，第 3 题录入错误</span></div><div class="field">签名密码<br><span class="ph">······</span></div></div><div class="btn">保存修订</div>`,
  "<b>Revise.</b> Opens on the current answers; a reason and the signature PIN are required. The original is kept; each revision is a new row.")
const verifyShot = phone("双人核对 · DEMO-001", "companion", `<div class="card"><div class="h1">核对不一致</div>
<div class="banner tone-warn">以下 2 题与原录入不同，请对照纸质问卷后修订：</div><small class="d">${esc(mismatchLines(ins, ["s3", "s7"]).join("、"))}</small></div><div class="btn">完成</div>`,
  "<b>Double entry.</b> A second person re-enters a paper or phone form blind; the person who entered or last revised it cannot verify it.")

// Web portal screenshots, embedded when SCREENS_DIR points at web/scripts/screens.ts output.
const screensDir = process.env.SCREENS_DIR
const WEB_SHOTS: [string, string][] = [
  ["01-login-scan", "Patient sign-in: scan with the mini-program. The code lives 2 minutes."],
  ["03-patient-home", "Self first: own readings, then each project with its care team (朝阳医院本院 IVF and 冠美口腔 dental for the same person)."],
  ["06-login-staff", "Staff sign-in: username and password set by an operator, or scan."],
  ["07-console-gm", "冠美口腔 console: projects by org, with pending 建档 counts."],
  ["08-queue", "建档 queue with the template's intake labels; approve with a responsible doctor."],
  ["13-cohort", "朝阳医院常营院区 化疗随访: cohort, alerts first."],
  ["14-participant", "Participant: visits per cycle, submissions and alerts."],
  ["15-study-settings", "Study settings: what still blocks real enrolment, the go-live checklist, PIN-signed changes."],
  ["16-console-cy", "朝阳医院本院 console: the IVF project."],
  ["04-patient-home-phone", "The same home on a phone-width browser."],
]
const webShots = screensDir
  ? WEB_SHOTS.filter(([n]) => existsSync(`${screensDir}/${n}.png`)).map(([n, cap]) =>
      `<figure class="shot"><img alt="${esc(cap)}" src="data:image/png;base64,${readFileSync(`${screensDir}/${n}.png`).toString("base64")}"><figcaption>${esc(cap)}</figcaption></figure>`).join("")
  : ""

// ---- page -----------------------------------------------------------------

const diagram = `<figure class="fig"><svg viewBox="0 0 1060 330" role="img" aria-label="Org enables templates; a department runs a project from a template with a care team; invitations lead to requests that an admin approves into patient records.">
<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="currentColor"/></marker></defs>
<g fill="none" stroke="currentColor" stroke-width="1.5"><rect x="20" y="30" width="180" height="64" rx="8"/><rect x="20" y="133" width="180" height="64" rx="8"/><rect x="300" y="30" width="180" height="64" rx="8"/><rect x="300" y="133" width="180" height="64" rx="8" class="hot"/><rect x="300" y="236" width="180" height="64" rx="8"/><rect x="580" y="133" width="180" height="64" rx="8"/><rect x="580" y="236" width="180" height="64" rx="8"/><rect x="860" y="133" width="180" height="64" rx="8"/><rect x="860" y="236" width="180" height="64" rx="8" class="hot"/><path d="M200 62H298" marker-end="url(#a)"/><path d="M200 165H298" marker-end="url(#a)"/><path d="M480 165H578" marker-end="url(#a)"/><path d="M760 165H858" marker-end="url(#a)"/><path d="M760 268H858" marker-end="url(#a)"/><path d="M110 94V131" marker-end="url(#a)"/><path d="M390 94V131" marker-end="url(#a)"/><path d="M390 236V199" marker-end="url(#a)"/><path d="M670 197V234" marker-end="url(#a)"/></g><g fill="currentColor" font-size="13" text-anchor="middle"><text x="110" y="58" font-weight="700">Org</text><text x="110" y="77">医院 · 诊所 · 学校 · 企业</text><text x="110" y="161" font-weight="700">Department 科室</text><text x="110" y="180">综合口腔 · 生殖医学中心 · 肿瘤内科</text><text x="390" y="58" font-weight="700">Template</text><text x="390" y="77">dental · IVF · ePRO …</text><text x="390" y="161" font-weight="700">Project</text><text x="390" y="180">+ care team (1..n doctors)</text><text x="390" y="264" font-weight="700">Membership</text><text x="390" y="283">admins · staff</text><text x="670" y="161" font-weight="700">Invitation</text><text x="670" y="180">QR poster · chat card</text><text x="670" y="264" font-weight="700">Request</text><text x="670" y="283">profile + intake, pending</text><text x="950" y="161" font-weight="700">Person</text><text x="950" y="180">self or family member</text><text x="950" y="264" font-weight="700">Patient record 建档</text><text x="950" y="283">GM-KQ-2026-0001</text><text x="250" y="54" font-size="12">enables</text><text x="250" y="157" font-size="12">runs</text><text x="530" y="157" font-size="12">invites to</text><text x="810" y="157" font-size="12">for</text><text x="810" y="260" font-size="12">approve</text><text x="420" y="118" font-size="12">from</text><text x="426" y="222" font-size="12">who may</text><text x="130" y="118" font-size="12">has</text></g></svg><figcaption>A project is one template run by one department, with its own care team. A patient record exists only after an org or project admin approves a request that came through an invitation.</figcaption></figure>`

const rows = (r: string[][]) => r.map(c => `<tr>${c.map(x => `<td>${x}</td>`).join("")}</tr>`).join("")

const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>CareConnect onboarding and 症状记录 review</title>
<meta name="claude:search" content="Review page for CareConnect's generic onboarding: organisations, departments, project templates, QR and chat-card invitations, admin confirmation and patient record creation. Shows WeChat mini-program screens rendered from real API responses in four persona themes, the data model diagram, permissions and the Rust and TypeScript component plan.">
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;600;700;800&family=Noto+Sans+SC:wght@400;700&display=swap" rel="stylesheet">
<style>
:root{color-scheme:light dark;--bg:light-dark(#fff,#101418);--ink:light-dark(#101418,#eef1f4);--sub:light-dark(#55606b,#a6b0ba);--rule:light-dark(#e3e7eb,#2a3138);--hi:#ffd84a}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 Manrope,"Noto Sans SC",system-ui,sans-serif;overflow-x:clip}
main{max-width:1240px;margin:0 auto;padding:28px 20px 60px}
h1{font-size:clamp(32px,5vw,48px);line-height:1.05;margin:6px 0 14px;font-weight:800}
h2{font-size:24px;margin:48px 0 12px}
.lead{max-width:70ch;font-size:17px}
.key{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin:22px 0}
.key div{border-top:2px solid var(--ink);padding-top:8px}.key b{display:block;font-size:28px;line-height:1.1}.key .y{background:var(--hi);color:#101418;padding:0 6px}
code{font-size:13px;overflow-wrap:anywhere}
.strip{display:flex;gap:20px;overflow-x:auto;scroll-snap-type:x mandatory;padding:6px 2px 16px}
.shot{flex:none;width:320px;margin:0;scroll-snap-align:start}
.shot figcaption{font-size:14px;color:var(--sub);margin-top:10px}.shot figcaption b{color:var(--ink)}
.nav{display:flex;gap:8px;margin:4px 0}.nav button{min-height:44px;min-width:44px;border:1px solid var(--rule);background:var(--bg);color:var(--ink);border-radius:8px;font:inherit;cursor:pointer}
.phone{width:320px;height:640px;border-radius:34px;overflow:hidden;box-shadow:0 0 0 8px #1b1c1f;display:flex;flex-direction:column;font-family:"Noto Sans SC",sans-serif}

.phone .bar{display:flex;justify-content:space-between;align-items:center;padding:10px 16px 8px;background:#fff;color:#111;font-size:13px;border-bottom:1px solid #eee}
.phone .scr{flex:1;overflow-y:auto;padding:10px 12px 20px;background:var(--bg);color:var(--ink);font-size:calc(var(--fs) / 2.2)}
.phone .card{background:var(--card);border:1px solid var(--line);border-radius:calc(var(--r) / 2);padding:12px;margin:0 0 10px}
.phone .row{display:flex;gap:8px;align-items:center}.phone .sp{justify-content:space-between}.phone .wrap{flex-wrap:wrap}.phone .grow{flex:1;display:flex;flex-direction:column}
.phone .h1{font-size:1.5em;font-weight:800;line-height:1.2}.phone .h2{font-size:1.08em;font-weight:700;margin:14px 2px 8px}.phone .card .h2{margin:0}
.phone small{font-size:.8em;color:var(--sub)}.phone .d{display:block}
.phone p{margin:6px 0}
.phone .chip{display:inline-block;padding:2px 9px;border-radius:99px;font-size:.78em;background:var(--soft);color:var(--ink);margin:2px 0}
.phone .tone-bad{background:#f9dede;color:#9b1c1c}.phone .req{color:#b3261e}
.phone .runner{margin:-10px -12px;padding:14px 12px;min-height:600px}.phone .scale{display:flex;flex-wrap:wrap;gap:7px;margin:14px 0 6px}
.phone .score{width:48px;height:48px;display:grid;place-items:center;border-radius:12px;background:var(--card);border:1px solid var(--line);font-weight:800;font-size:1.1em}
.phone .score.on{background:var(--accent);color:var(--on-accent)}
.phone .tone-good{background:#e3f4e8;color:#1d6b3a}.phone .tone-warn{background:#fde7d9;color:#9a3412}.phone .tone-muted{color:var(--sub)}
.phone .btn{display:block;text-align:center;background:var(--accent);color:var(--on-accent);border-radius:calc(var(--rbtn) / 2);padding:9px 14px;font-weight:700;margin-top:10px}
.phone .btn.sm{display:inline-block;padding:5px 12px;font-size:.85em;margin-right:6px}.phone .btn.ghost{background:transparent;color:var(--ink);border:1px solid var(--line)}
.phone .doc{display:flex;gap:10px;align-items:center;padding:8px 0;border-top:1px solid var(--line)}
.phone .av{width:34px;height:34px;border-radius:50%;background:var(--accent);color:var(--on-accent);display:grid;place-items:center;font-weight:800;flex:none}
.phone .field{padding:7px 0;border-bottom:1px solid var(--line)}.phone .field i{color:#b3261e;font-style:normal}.phone .ph{color:var(--sub)}
.phone .banner{background:var(--soft);border-radius:calc(var(--r) / 2);padding:10px;margin:8px 0}
.phone .empty{color:var(--sub);text-align:center}
.chat{background:#ededed;margin:-10px -12px;min-height:600px;padding:14px 10px}.msg{display:flex;gap:8px}
.mp{background:#fff;border-radius:6px;padding:10px;width:220px;color:#111;display:flex;flex-direction:column;gap:6px}.mp small{color:#888}.mpimg{height:110px;background:#e4f7ee;border-radius:4px;display:grid;place-items:center;color:#13865a;font-size:13px;text-align:center;padding:8px}
.fig{margin:10px 0}.fig svg{width:100%;max-width:960px;height:auto;display:block;color:var(--ink)}.fig .hot{stroke:#c99a00;stroke-width:2.5}.fig figcaption{color:var(--sub);font-size:14px}
table{border-collapse:collapse;width:100%;font-size:15px}td{border-top:1px solid var(--rule);padding:8px 10px 8px 0;vertical-align:top}tr:first-child td{font-weight:700;border-top:2px solid var(--ink)}
.scroll{overflow-x:auto}
ul{padding-left:20px}li{margin:4px 0}
.note{font-size:13px;color:var(--sub)}
.shots{display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:22px}.shot{margin:0}.shot img{width:100%;height:auto;border:1px solid var(--rule);border-radius:10px;display:block}.shot figcaption{font-size:14px;color:var(--sub);margin-top:6px}
@media(max-width:600px){table{font-size:13px}.stack tr:first-child{display:none}.stack tr{display:grid;padding-block:10px}.stack td{display:flow-root;border:0;padding:3px 0;padding-inline-start:8em;text-align:start}.stack td::before{content:attr(data-l);float:inline-start;width:7.5em;margin-inline-start:-8em;white-space:normal;color:var(--sub)}}
</style></head><body><main>
<h1>CareConnect: three organisations, an IVF template, and sign-in on the web</h1>
<p class="lead">Any org (hospital, clinic, school or company) runs projects from templates in its departments, each with a care team. A colleague shares a card in WeChat, or an admin prints a QR poster. The invited person fills in their profile and the template's intake, and an org or project admin confirms. The patient record is then created. From then on the mini-program opens on that person's own health status, followed by the doctors of every project they belong to.</p>
<div class="key"><div><b class="y">3</b>orgs: 朝阳医院本院 (IVF), 朝阳医院常营院区 (化疗随访), 冠美口腔 (dental)</div><div><b>Web</b>patients scan to sign in; staff also by password</div><div><b>TypeScript</b>mini-program, 10 pages; web portal; no JS</div><div><b>6</b>templates, now with 辅助生殖 (IVF)</div></div>

<h2>The three organisations</h2>
<div class="scroll"><table class="stack">${rows([
  ["Org", "Template", "Project", "Department", "Care team"],
  ["朝阳医院本院", "ivf 辅助生殖", "试管婴儿全程随访", "生殖医学中心", "何蔚 (doctor) · 宋悦 (nurse) · 唐敏 (embryologist)"],
  ["朝阳医院常营院区", "oncology_epro", "化疗随访 C-194", "肿瘤内科", "周岚 (doctor) · 许宁 (nurse); a researcher sees codes only"],
  ["冠美口腔", "dental", "口腔健康管理 · 儿童口腔窝沟封闭", "综合口腔 · 儿童口腔", "林知远 · 吴清 · 高原"],
])}</table></div>
<p class="note">Organisation names are the real targets you named; every person, phone number and reading is invented. The IVF intake asks for the partner, years trying, referral reason, prior cycles, last period, and confirms both spouses' ID and marriage certificate will be shown at the first visit. Records are numbered per department: CY-SZ-2026-0001, CYY-ZL-2026-0001, GM-KQ-2026-0001.</p>

${webShots ? `<h2>Web portal: user and admin sign-in</h2><p class="lead">Served by the Rust API on the same origin. Screens below are real browser screenshots against the API with invented patients.</p><div class="shots">${webShots}</div>` : ""}

<h2>New in the mini-program</h2>
<div class="strip">${[webLoginShot, pinShot, reviseShot, verifyShot].join("")}</div>

<h2>The flow, screen by screen</h2>
<p class="note">Every screen below is rendered from real responses of the Rust API (its end-to-end test), through the mini-program's own view-model code. The layout approximates WXML; the WeChat developer tools are the reference. People are invented.</p>
<div class="nav"><button id="p" aria-label="Previous screen">‹</button><button id="n" aria-label="Next screen">›</button></div>
<div class="strip" id="s">${[s1, s2, s3, s4, before].join("")}</div>

<h2>Home always starts with the person: four persona themes</h2>
<p class="lead">The same response in each theme: own health status first (one reading above target), then the dental care team with the responsible doctor marked. The senior theme uses larger type.</p>
<div class="strip">${homeShots.join("")}${child}</div>

<h2>The old 肿瘤每日记录 page, rewritten</h2>
<p class="lead">The old page is the patient symptom self-report in the H5 app, at route <code>/patient/assessment</code> (<code>h5/src/pages/patient/Assessment.tsx</code>). On <code>main</code> it is a mock; the working study version sits on the unmerged <code>admin-hide-patients</code> branch (<code>SurveyRunner.tsx</code> plus a JavaScript server). It is not literally daily: patients fill 19 items about the past 24 hours at T0, T1 and T2 of each chemotherapy cycle. It is now a mini-program page backed by the Rust API, and an oncology project's approval enrols the patient automatically.</p>
<div class="strip">${[eproHome, diaryShot, runnerShot, reviewShot, doneShot, cohortShot, detailShot].join("")}</div>

<h2>Model</h2>
${diagram}

<h2>Who may do what</h2>
<div class="scroll"><table class="stack">${rows([
  ["Action", "Org admin", "Project admin", "Staff (doctor, nurse)", "Researcher", "Patient"],
  ["Share an invitation card", "✓", "✓", "✓ (own projects)", "", ""],
  ["Create a QR poster", "✓", "✓", "image of an existing one", "", ""],
  ["Confirm or reject 建档", "✓ whole org", "✓ own project", "", "", ""],
  ["Accept an invitation, withdraw own request", "✓", "✓", "✓", "✓", "✓"],
  ["Fill the symptom diary", "", "", "paper / phone entry", "", "✓ own record (or a family member's)"],
  ["Cohort list, export", "✓", "✓", "✓", "codes only, no names", ""],
  ["Revise answers (reason + signature PIN)", "✓", "✓", "✓", "", ""],
  ["Double-entry verify a paper or phone form", "✓ (not own entry)", "✓ (not own entry)", "✓ (not own entry)", "", ""],
  ["Sign in on the web by scanning", "✓", "✓", "✓", "✓", "✓"],
  ["Sign in on the web by password", "✓ if set by operator", "✓ if set", "✓ if set", "✓ if set", ""],
  ["Hide a participant, open real enrolment", "✓ (PIN)", "✓ (PIN)", "", "", ""],
  ["Read or write a person", "owner account only", "", "", "", ""],
])}</table></div>

<h2>Components and languages</h2>
<div class="scroll"><table class="stack">${rows([
  ["Component", "Path", "Language", "State"],
  ["API: orgs, templates, invitations, 建档, home", "<code>api/</code>", "Rust (axum, SQLite)", "merged; clippy clean; tests pass"],
  ["WeChat mini-program", "<code>miniapp/</code>", "TypeScript (strict)", "10 pages; not yet compiled in WeChat developer tools"],
  ["Web portal (users and admins)", "<code>web/</code>", "TypeScript (strict, Vite, no framework)", "this PR; served by the API with <code>WEB_DIR</code>"],
  ["Web sign-in: tickets, passwords", "<code>api/src/webauth.rs</code>", "Rust", "this PR"],
  ["Template catalog", "<code>ontology/templates.json</code>", "JSON, shared", "merged"],
  ["Health portal", "<code>portal/</code>", "TypeScript", "unchanged; next: read /api/v1/home"],
  ["Oncology ePRO H5", "<code>h5/</code>", "TypeScript (React)", "becomes the oncology_epro client"],
  ["Oncology ePRO (症状记录)", "<code>api/src/epro.rs</code>, <code>miniapp/…/epro</code>", "Rust + TypeScript", "merged; this PR adds revise, verify, PIN and hide screens"],
  ["Instrument (19 items, visits, alert rule)", "<code>ontology/instruments/mdasi_c.json</code>", "JSON, shared", "placeholder labels until the MDASI-C licence"],
])}</table></div>

<h2>Review of the earlier code</h2>
<ul>
<li><b><code>ksasa01</code></b> (formerly <code>ksacloudf01</code>): the operations console. Its asset map points to this repository as the old CareConnect, and it holds no CareConnect business code.</li>
<li><b><code>wxapp-vcare01</code></b>: a JavaScript mini-program for VANAHOM's learning product, with a different AppID and backend. CareConnect gets its own TypeScript mini-program; convert VCare to TS before any merge of the two.</li>
<li><b><code>h5/</code></b>: TypeScript, so the language is fine. The local demo sign-in ships demo accounts with a shared password in the client bundle, and <code>npm ci</code> fails on a stale lockfile. Both predate this work.</li>
<li><b><code>server/*.mjs</code></b> on the unmerged <code>admin-hide-patients</code> branch: about 1,400 lines of JavaScript, out of policy. The Rust API keeps its good properties: append-only audit, immutable records, login lockout and online backups.</li>
</ul>

<h2>Not done yet</h2>
<ul>
<li><b>WeChat.</b> Sign-in and the QR poster image need the real AppID and secret (from the secret manager) and a registered HTTPS domain. Not tested against WeChat or in the developer tools.</li>
<li><b>Real hospital data.</b> The three organisations are seeded by name only. Departments, staff and their accounts must come from each organisation before anything real is entered, and any use with 朝阳医院 or 冠美口腔 needs their agreement.</li>
<li><b>Licensed wording.</b> Item labels are placeholders until the MDASI-C licence; real enrolment stays blocked.</li>
<li><b>Reminders.</b> Patients are not yet reminded when a visit is due.</li>
<li><b>Deploy.</b> Nothing is deployed; there is no container for <code>api/</code> + <code>web/</code> yet.</li>
</ul>
</main>
<script>{const s=document.getElementById("s"),w=()=>s.firstElementChild.getBoundingClientRect().width+20;document.getElementById("p").addEventListener("click",()=>s.scrollBy({left:-w(),behavior:"smooth"}));document.getElementById("n").addEventListener("click",()=>s.scrollBy({left:w(),behavior:"smooth"}));s.tabIndex=0;s.addEventListener("keydown",e=>{if(e.key==="ArrowRight")s.scrollBy({left:w()});if(e.key==="ArrowLeft")s.scrollBy({left:-w()})})}</script>
</body></html>
`

const out = new URL("../dist-preview/", import.meta.url)
mkdirSync(out, { recursive: true })
writeFileSync(new URL("index.html", out), html)
console.log(`preview written: ${new URL("index.html", out).pathname} (${html.length} bytes)`)
