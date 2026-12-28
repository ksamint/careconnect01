import { test } from "node:test"
import assert from "node:assert/strict"
import { landing, needsStaff, parseRoute, qrPath, routeHash, secondsLeft, ticketText, validDay, validPin } from "../src/model.ts"
import type { MeView } from "../../miniapp/miniprogram/lib/types.ts"

test("routes round-trip and reject odd ids", () => {
  for (const hash of ["#/login/user", "#/login/staff", "#/home", "#/home?person=per_1", "#/admin", "#/admin/projects/prj_gm_dental/invite", "#/admin/epro/prj_cyy_epro/settings", "#/admin/records/rec_0001", "#/admin/clinic/prj_gm_dental/today", "#/admin/clinic/prj_gm_dental/appointments?day=2026-12-02", "#/admin/clinic/prj_gm_dental/growth?month=2026-11", "#/admin/patients/rec_demo_p01", "#/admin/clinic/prj_gm_dental/schedule?month=2026-12", "#/book/rec_demo_p01", "#/account"]) {
    assert.equal(routeHash(parseRoute(hash)), hash, hash)
  }
  assert.deepEqual(parseRoute(""), { page: "home", person: null })
  assert.deepEqual(parseRoute("#/book/../x"), { page: "home", person: null })
  assert.deepEqual(parseRoute("#/admin/projects/../x"), { page: "admin" })
  assert.deepEqual(parseRoute("#/home?person=<script>"), { page: "home", person: null })
  assert.ok(needsStaff(parseRoute("#/admin/epro/prj_cyy_epro/cohort")))
  assert.ok(!needsStaff(parseRoute("#/home")))
  assert.ok(needsStaff(parseRoute("#/admin/patients/rec_demo_p01")))
  assert.deepEqual(parseRoute("#/admin/clinic/prj_gm_dental/nope?day=2026-02-30&month=2026-13"), { page: "clinic", id: "prj_gm_dental", tab: "today", day: null, month: null })
})

const me = (roles: number): MeView => ({
  account: { id: "acc_1", display_name: "", theme: "companion" },
  self_person: { id: "per_1", relation: "self", name: "赵晴", sex: "female", birth_date: "1991-04-12", phone: "13600001234", theme: "" },
  persons: [], profile_complete: true, missing_fields: [],
  roles: Array.from({ length: roles }, () => ({ scope_kind: "org" as const, scope_id: "org_gm", role: "org_admin" as const, org_id: "org_gm", org_name: "冠美口腔", project_name: null })),
})

test("staff on the staff tab land in the console; everyone else at home", () => {
  assert.deepEqual(landing(me(1), "staff"), { page: "admin" })
  assert.deepEqual(landing(me(1), "user"), { page: "home", person: null })
  assert.deepEqual(landing(me(0), "staff"), { page: "home", person: null })
})

test("ticket states tell the person what to do", () => {
  assert.equal(ticketText("scanned").title, "已扫码")
  assert.ok(ticketText("expired").renew && ticketText("denied").renew && ticketText("used").renew)
  assert.ok(!ticketText("waiting").renew)
  assert.equal(secondsLeft("2026-12-01T09:02:00Z", new Date("2026-12-01T09:01:30Z")), 30)
  assert.equal(secondsLeft("2026-12-01T09:02:00Z", new Date("2026-12-01T10:00:00Z")), 0)
})

test("QR path draws one run per dark stretch", () => {
  assert.equal(qrPath([[true, true, false, true], [false, false, false, false]]), "M0 0h2v1h-2zM3 0h1v1h-1z")
  assert.equal(qrPath([[false]]), "")
})

test("input checks", () => {
  assert.ok(validDay("2026-02-28") && !validDay("2026-02-30") && !validDay("26-1-1"))
  assert.ok(validPin("123456") && !validPin("12345") && !validPin("12345a"))
})
