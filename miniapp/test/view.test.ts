import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  THEMES, THEME_ORDER, WARM_THEMES, homeModel, intakeError, inviteToken, profileError, reviewItem, staffProjects, themeStyle,
} from "../miniprogram/lib/view.ts"
import type { HomeView, ManagedProject, RequestView, Templates } from "../miniprogram/lib/types.ts"

interface Call { name: string; response: { data: unknown } }
const calls = (JSON.parse(readFileSync(new URL("../../api/tests/golden/flow.json", import.meta.url), "utf8")) as { calls: Call[] }).calls
const data = <T>(name: string) => calls.find(c => c.name === name)!.response.data as T
const templates = JSON.parse(readFileSync(new URL("../../ontology/templates.json", import.meta.url), "utf8")) as Templates

test("home opens on the person's own status, then care teams", () => {
  const m = homeModel(data<HomeView>("home after 建档"), 9)
  assert.equal(m.greeting, "早上好")
  assert.equal(m.name, "王丽")
  assert.deepEqual(m.level, { label: "需要关注", tone: "warn" })
  assert.equal(m.headline, "1 项需要关注：收缩压偏高")
  assert.deepEqual(m.readings.map(r => [r.name, r.value, r.text]), [["收缩压", "146 mmHg", "偏高"], ["体重", "58.3 kg", "已记录"]])
  assert.equal(m.care.length, 1)
  const card = m.care[0]!
  assert.equal(card.place, "冠美口腔 · 综合口腔")
  assert.equal(card.careLineLabel, "口腔")
  assert.deepEqual(card.doctors.map(d => [d.name, d.role, d.primary]), [["林知远", "医生", true], ["吴清", "口腔卫生士", false]])
  assert.match(m.themeStyle, /--accent:#5a1e35/)
})

test("home before 建档 asks for a profile and shows no care", () => {
  const m = homeModel(data<HomeView>("home before 建档"), 20)
  assert.equal(m.needsProfile, true)
  assert.equal(m.level.label, "待记录")
  assert.equal(m.care.length, 0)
  const pending = homeModel(data<HomeView>("home while pending"), 12)
  assert.equal(pending.pending[0]!.title, "口腔健康管理")
})

test("invitation tokens from a shared card or a QR scene", () => {
  const t = "00000000000bcba8e8c5"
  assert.equal(inviteToken({ t }), t)
  assert.equal(inviteToken({ scene: encodeURIComponent(`t=${t}`) }), t)
  assert.equal(inviteToken({ scene: `t=${t}` }), t)
  assert.equal(inviteToken({ t: "../../etc" }), null)
  assert.equal(inviteToken({ scene: "%E0%A4%A" }), null)
  assert.equal(inviteToken({}), null)
  const card = data<{ token: string; share: { path: string; scene: string } }>("doctor shares a card")
  const q = Object.fromEntries(new URLSearchParams(card.share.path.split("?")[1]))
  assert.equal(inviteToken(q), card.token)
  assert.equal(inviteToken({ scene: encodeURIComponent(card.share.scene) }), card.token)
})

test("client checks agree with the server on the golden inputs", () => {
  const ok = { name: "王丽", sex: "female", birth_date: "1978-05-02", phone: "13812345678" }
  assert.equal(profileError(ok, "2026-12-01"), null)
  assert.equal(profileError({ ...ok, phone: "12345" }, "2026-12-01"), "请填写 11 位手机号")
  assert.equal(profileError({ ...ok, birth_date: "2027-01-01" }, "2026-12-01"), "请填写有效的出生日期")
  const dental = templates.templates.find(t => t.code === "dental")!.intake
  assert.equal(intakeError(dental, {}), "请填写主要诉求")
  assert.equal(intakeError(dental, { chief_concern: "nope" }), "请选择主要诉求")
  assert.equal(intakeError(dental, { chief_concern: "pain", allergies: "青霉素" }), null)
  const school = templates.templates.find(t => t.code === "school_health")!.intake
  assert.equal(intakeError(school, { class_name: "三(2)班", guardian_name: "李", guardian_phone: "123" }), "监护人手机须为 11 位手机号")
})

test("review queue shows intake with template labels", () => {
  const [req] = data<RequestView[]>("admin queue")
  const item = reviewItem(req!, templates.templates.find(t => t.code === "dental")!.intake)
  assert.equal(item.person, "王丽")
  assert.equal(item.detail, "女 · 1978-05-02 · 138****5678")
  assert.equal(item.inviter, "邀请卡 · 林知远主治医师")
  assert.deepEqual(item.intake, [{ label: "主要诉求", value: "牙痛 / 敏感" }, { label: "过敏史", value: "青霉素" }])
})

test("staff project list", () => {
  const list = staffProjects(data<ManagedProject[]>("org admin projects"))
  assert.equal(list.length, 2)
  assert.ok(list.every(p => p.canQr && p.role === "机构管理员"))
  const doctor = staffProjects(data<ManagedProject[]>("staff projects (doctor)"))
  assert.deepEqual(doctor.map(p => [p.title, p.role, p.canQr]), [["口腔健康管理", "医护", false]])
})

test("themes match the portal personas", () => {
  const css = readFileSync(new URL("../../portal/src/styles.css", import.meta.url), "utf8")
  for (const t of THEME_ORDER.filter(x => !WARM_THEMES.includes(x))) {
    const block = new RegExp(`\\[data-theme=${t}\\]\\{([^}]*)\\}`).exec(css)?.[1] ?? ""
    assert.match(block, new RegExp(`--bg:${THEMES[t].bg}`), `${t} background`)
    assert.match(block, new RegExp(`--ink:${THEMES[t].ink}`), `${t} ink`)
  }
  assert.match(themeStyle("almanac"), /--fs:36rpx/)
})

test("scanning: web sign-in codes and invitation posters", async () => {
  const { scanTarget, validPin } = await import("../miniprogram/lib/view.ts")
  assert.deepEqual(scanTarget("careconnect:login:0123456789abcdef0123"), { kind: "login", id: "0123456789abcdef0123" })
  assert.equal(scanTarget("careconnect:login:../../x"), null)
  assert.deepEqual(scanTarget("", "pages/invite/invite?scene=t%3D00c0ffee00000000c3a1"), { kind: "invite", token: "00c0ffee00000000c3a1" })
  assert.deepEqual(scanTarget("https://example.com/x?t=00c0ffee00000000c3a1"), { kind: "invite", token: "00c0ffee00000000c3a1" })
  assert.equal(scanTarget("https://example.com/"), null)
  assert.ok(validPin("246810") && !validPin("2468") && !validPin("abcdef"))
})
