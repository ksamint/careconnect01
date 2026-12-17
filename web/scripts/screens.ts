// Drive the web portal against a running development server and save screenshots.
//
//   node --experimental-strip-types scripts/screens.ts http://127.0.0.1:8790 <out-dir> <staff-password>
//
// Expects `scripts/demo.ts` to have run and a web password for admin_gm.

import { createRequire } from "node:module"
import { mkdirSync } from "node:fs"

// Playwright is pre-installed on the review machine, not a dependency of the portal;
// these are the few calls this script makes.
interface Request { url(): string }
interface Page {
  goto(url: string): Promise<unknown>
  waitForSelector(selector: string): Promise<unknown>
  waitForRequest(test: (r: Request) => boolean): Promise<Request>
  waitForTimeout(ms: number): Promise<void>
  screenshot(o: { path: string; fullPage: boolean }): Promise<unknown>
  fill(selector: string, value: string): Promise<void>
  click(selector: string): Promise<void>
  setViewportSize(s: { width: number; height: number }): Promise<void>
  on(event: "pageerror", fn: (e: Error) => void): void
  on(event: "console", fn: (m: { type(): string; text(): string }) => void): void
}
interface Browser {
  newContext(o: { viewport: { width: number; height: number }; deviceScaleFactor: number; locale: string }): Promise<{ newPage(): Promise<Page> }>
  close(): Promise<void>
}
const require = createRequire(import.meta.url)
const { chromium } = require("playwright") as { chromium: { launch(): Promise<Browser> } }

const [base = "http://127.0.0.1:8790", out = "screens", staffPassword = ""] = process.argv.slice(2)
mkdirSync(out, { recursive: true })

async function api<T>(method: string, path: string, token: string | null, body?: unknown): Promise<T> {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const j = (await res.json()) as { data: T; error?: { message: string } }
  if (!res.ok) throw new Error(`${path}: ${j.error?.message}`)
  return j.data
}

const browser = await chromium.launch()
const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(250)
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: true })
  console.log(`saved ${name}`)
}
const errors: string[] = []
const newPage = async (w = 1280, h = 860) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, locale: "zh-CN" })
  const page = await ctx.newPage()
  page.on("pageerror", e => errors.push(String(e)))
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()) })
  return page
}

// 1. Patient: scan to sign in.
{
  const page = await newPage()
  const polled = page.waitForRequest(r => /\/auth\/tickets\/[0-9a-f]{20}\/poll$/.test(r.url()))
  await page.goto(`${base}/#/login/user`)
  await page.waitForSelector("svg.qr")
  await shot(page, "01-login-scan")
  // The mini-program side: the ticket id is what the QR code carries; scan and confirm as 赵晴.
  const ticketId = /tickets\/([0-9a-f]{20})\/poll/.exec((await polled).url())?.[1] ?? ""
  const phone = (await api<{ token: string }>("POST", "/auth/dev", null, { code: "zhao_demo" })).token
  const view = await api<{ device: string }>("POST", `/auth/tickets/${ticketId}/scan`, phone)
  console.log(`phone sees: ${view.device}`)
  await page.waitForSelector("text=已扫码")
  await shot(page, "02-login-scanned")
  await api("POST", `/auth/tickets/${ticketId}/approve`, phone)
  await page.waitForSelector(".hero h1")
  await shot(page, "03-patient-home")
  await page.setViewportSize({ width: 420, height: 900 })
  await shot(page, "04-patient-home-phone")
  await page.click("text=长辈大字")
  await page.waitForTimeout(400)
  await shot(page, "05-patient-home-senior")
  await page.click("text=童趣")
}

// 2. Staff: password sign-in at 冠美口腔.
{
  const page = await newPage()
  await page.goto(`${base}/#/login/staff`)
  await page.fill("input[name=username]", "admin_gm")
  await page.fill("input[name=password]", staffPassword)
  await shot(page, "06-login-staff")
  await page.click("button[type=submit]")
  await page.waitForSelector("text=机构工作台")
  await shot(page, "07-console-gm")
  await page.goto(`${base}/#/admin/projects/prj_gm_dental/queue`)
  await page.waitForSelector("text=王建国")
  await shot(page, "08-queue")
  await page.click("text=确认建档")
  await page.waitForSelector("dialog[open]")
  await shot(page, "09-approve-dialog")
  await page.click("dialog button[type=submit]")
  await page.waitForSelector("text=GM-KQ-2026-0002")
  await shot(page, "10-approved")
  await page.goto(`${base}/#/admin/projects/prj_gm_dental/invite`)
  await page.fill("input[name=name]", "李女士")
  await page.click("text=生成邀请卡")
  await page.waitForSelector("text=pages/invite/invite")
  await shot(page, "11-invite")
}

// 3. 朝阳医院常营院区: oncology follow-up (dev sign-in on the test server).
{
  const page = await newPage()
  await page.goto(`${base}/#/login/staff`)
  await page.click("text=开发环境登录（仅测试服务器）")
  await page.click("text=朝阳医院常营院区 · 机构管理员")
  await page.waitForSelector("text=机构工作台")
  await shot(page, "12-console-cyy")
  await page.goto(`${base}/#/admin/epro/prj_cyy_epro/cohort`)
  await page.waitForSelector("text=陈梅")
  await shot(page, "13-cohort")
  await page.click("td a:has-text(\"陈梅\")")
  await page.waitForSelector("text=化疗周期与评估")
  await shot(page, "14-participant")
  await page.goto(`${base}/#/admin/epro/prj_cyy_epro/settings`)
  await page.waitForSelector("text=上线清单")
  await shot(page, "15-study-settings")
}

// 4. 朝阳医院本院: IVF.
{
  const page = await newPage()
  await page.goto(`${base}/#/login/staff`)
  await page.click("text=开发环境登录（仅测试服务器）")
  await page.click("text=朝阳医院本院 · 机构管理员")
  await page.waitForSelector("text=机构工作台")
  await shot(page, "16-console-cy")
  await page.goto(`${base}/#/admin/projects/prj_cy_ivf/team`)
  await page.waitForSelector("text=唐敏")
  await shot(page, "17-ivf-team")
}

await browser.close()
if (errors.length) {
  console.error("browser errors:\n" + errors.join("\n"))
  process.exit(1)
}
