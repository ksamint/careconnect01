// Replays every response the Rust API produced in its end-to-end test
// tests (api/tests/golden/flow.json, epro.json, webauth.json, clinic.json, schedule.json and reminders.json) through the TS response shapes.

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { SHAPES, check } from "../miniprogram/lib/guards.ts"
import type { ShapeName } from "../miniprogram/lib/guards.ts"

interface Call { name: string; method: string; path: string; status: number; response: { data?: unknown; error?: unknown } }
const load = (f: string) => JSON.parse(readFileSync(new URL(`../../api/tests/golden/${f}`, import.meta.url), "utf8")) as { calls: Call[] }
const golden = load("flow.json")
const eproGolden = load("epro.json")
const webGolden = load("webauth.json")
const clinicGolden = load("clinic.json")
const scheduleGolden = load("schedule.json")
const reminderGolden = load("reminders.json")

const ROUTES: [string, RegExp, ShapeName][] = [
  ["GET", /^\/health$/, "health"],
  ["GET", /^\/templates$/, "templates"],
  ["POST", /^\/auth\/dev$/, "session"],
  ["POST", /^\/auth\/logout$/, "ok"],
  ["POST", /^\/auth\/password$/, "session"],
  ["PUT", /^\/auth\/password$/, "ok"],
  ["POST", /^\/auth\/tickets$/, "ticket"],
  ["POST", /^\/auth\/tickets\/[^/]+\/poll$/, "ticketPoll"],
  ["POST", /^\/auth\/tickets\/[^/]+\/(scan|approve|deny)$/, "ticketView"],
  ["GET", /^\/me$/, "me"],
  ["PUT", /^\/me\/profile$/, "me"],
  ["PUT", /^\/me\/theme$/, "account"],
  ["POST", /^\/me\/persons$/, "person"],
  ["GET", /^\/me\/requests$/, "requests"],
  ["GET", /^\/home(\?.*)?$/, "home"],
  ["POST", /^\/persons\/[^/]+\/observations$/, "reading"],
  ["GET", /^\/orgs\/[^/]+\/directory$/, "directory"],
  ["GET", /^\/staff\/projects$/, "managed"],
  ["POST", /^\/projects\/[^/]+\/invitations$/, "invitation"],
  ["DELETE", /^\/invitations\/[^/]+$/, "ok"],
  ["GET", /^\/invite\/[^/]+$/, "preview"],
  ["POST", /^\/invite\/[^/]+\/accept$/, "request"],
  ["GET", /^\/staff\/requests(\?.*)?$/, "requests"],
  ["POST", /^\/requests\/[^/]+\/(approve|reject|withdraw)$/, "request"],
  ["GET", /^\/epro\/instrument$/, "instrument"],
  ["PUT", /^\/epro\/me\/pin$/, "ok"],
  ["GET", /^\/epro\/records\/[^/]+\/diary$/, "diary"],
  ["POST", /^\/epro\/records\/[^/]+\/submissions$/, "submit"],
  ["GET", /^\/epro\/records\/[^/]+$/, "detail"],
  ["PUT", /^\/epro\/records\/[^/]+\/crf$/, "detail"],
  ["POST", /^\/epro\/records\/[^/]+\/contacts$/, "contact"],
  ["POST", /^\/epro\/records\/[^/]+\/missed$/, "missed"],
  ["POST", /^\/epro\/records\/[^/]+\/(hide|restore)$/, "hidden"],
  ["POST", /^\/epro\/submissions\/[^/]+\/revise$/, "revise"],
  ["POST", /^\/epro\/submissions\/[^/]+\/verify$/, "verify"],
  ["POST", /^\/epro\/submissions\/[^/]+\/actions$/, "action"],
  ["GET", /^\/epro\/drafts\/[^/]+$/, "draft"],
  ["PUT", /^\/epro\/drafts\/[^/]+$/, "draft"],
  ["DELETE", /^\/epro\/drafts\/[^/]+$/, "ok"],
  ["GET", /^\/epro\/projects\/[^/]+\/cohort$/, "cohort"],
  ["GET", /^\/epro\/projects\/[^/]+\/export$/, "export"],
  ["GET", /^\/epro\/projects\/[^/]+\/config$/, "config"],
  ["PUT", /^\/epro\/projects\/[^/]+\/config$/, "config"],
  ["POST", /^\/epro\/projects\/[^/]+\/(checklist|real-enrollment)$/, "config"],
  ["GET", /^\/clinic\/projects\/[^/]+\/patients$/, "clinicPatients"],
  ["PUT", /^\/persons\/[^/]+\/theme$/, "person"],
  ["GET", /^\/clinic\/projects\/[^/]+\/schedule$/, "schedule"],
  ["PUT", /^\/clinic\/projects\/[^/]+\/schedule\/(hours|closures)$/, "schedule"],
  ["POST", /^\/clinic\/projects\/[^/]+\/(resources|services)$/, "schedule"],
  ["PUT", /^\/clinic\/(resources|services)\/[^/]+$/, "schedule"],
  ["PUT", /^\/clinic\/projects\/[^/]+\/practitioners\/[^/]+\/hours$/, "schedule"],
  ["GET", /^\/clinic\/projects\/[^/]+\/calendar(\?month=[\d-]+)?$/, "calendar"],
  ["GET", /^\/booking\/records\/[^/]+$/, "booking"],
  ["GET", /^\/booking\/records\/[^/]+\/slots\?.*$/, "slots"],
  ["POST", /^\/booking\/records\/[^/]+\/appointments$/, "myAppt"],
  ["POST", /^\/booking\/appointments\/[^/]+\/cancel$/, "myAppt"],
  ["GET", /^\/clinic\/projects\/[^/]+\/reminders$/, "reminderBoard"],
  ["PUT", /^\/clinic\/projects\/[^/]+\/reminders\/settings$/, "reminderBoard"],
  ["POST", /^\/reminders\/subscribe$/, "subscription"],
  ["GET", /^\/clinic\/projects\/[^/]+\/day(\?day=[\d-]+)?$/, "clinicDay"],
  ["POST", /^\/clinic\/projects\/[^/]+\/appointments$/, "clinicAppt"],
  ["POST", /^\/clinic\/appointments\/[^/]+\/status$/, "clinicAppt"],
  ["GET", /^\/clinic\/records\/[^/]+$/, "clinicRecord"],
  ["GET", /^\/clinic\/records\/[^/]+\/consents$/, "clinicConsents"],
  ["PUT", /^\/clinic\/records\/[^/]+\/consents$/, "clinicConsents"],
  ["GET", /^\/clinic\/projects\/[^/]+\/report(\?day=[\d-]+)?$/, "clinicReport"],
  ["POST", /^\/clinic\/projects\/[^/]+\/report\/(generate|sign)$/, "clinicReport"],
  ["GET", /^\/clinic\/projects\/[^/]+\/content$/, "clinicContentBoard"],
  ["POST", /^\/clinic\/projects\/[^/]+\/content$/, "clinicContent"],
  ["PUT", /^\/clinic\/content\/[^/]+$/, "clinicContent"],
  ["POST", /^\/clinic\/content\/[^/]+\/sign$/, "clinicContent"],
  ["GET", /^\/clinic\/projects\/[^/]+\/recall$/, "clinicRecall"],
  ["POST", /^\/clinic\/projects\/[^/]+\/recall\/send$/, "clinicRecallSend"],
  ["GET", /^\/clinic\/projects\/[^/]+\/growth(\?month=[\d-]+)?$/, "clinicGrowth"],
  ["PUT", /^\/clinic\/projects\/[^/]+\/growth$/, "clinicGrowth"],
  ["PUT", /^\/clinic\/invitations\/[^/]+\/source$/, "ok"],
]

test("golden file covers the onboarding flow", () => {
  assert.ok(golden.calls.length > 40)
  const names = new Set(golden.calls.map(c => c.name))
  for (const n of ["doctor shares a card", "accept invitation", "approve → 建档", "home after 建档", "org admin QR poster"]) assert.ok(names.has(n), n)
})

test("every response matches the TS contract", () => {
  const seen = new Set<ShapeName>()
  for (const call of [...golden.calls, ...eproGolden.calls, ...webGolden.calls, ...clinicGolden.calls, ...scheduleGolden.calls, ...reminderGolden.calls]) {
    if (call.status !== 200) {
      check(call.response, SHAPES.error, `${call.name} (error)`)
      continue
    }
    const route = ROUTES.find(([m, re]) => m === call.method && re.test(call.path))
    assert.ok(route, `no TS route for ${call.method} ${call.path}`)
    check(call.response.data, SHAPES[route[2]], call.name)
    seen.add(route[2])
  }
  for (const shape of ["session", "home", "preview", "request", "invitation", "managed", "directory", "instrument", "diary", "submit", "draft", "cohort", "detail", "contact", "missed", "action", "revise", "verify", "config", "export", "hidden", "ticket", "ticketPoll", "ticketView", "clinicPatients", "clinicRecord", "clinicConsents", "clinicDay", "clinicAppt", "clinicReport", "clinicContentBoard", "clinicContent", "clinicRecall", "clinicRecallSend", "clinicGrowth", "schedule", "calendar", "booking", "slots", "myAppt", "reminderBoard", "subscription"] as ShapeName[]) assert.ok(seen.has(shape), shape)
})

test("unknown fields are reported", () => {
  const home = golden.calls.find(c => c.name === "home after 建档")!.response.data as Record<string, unknown>
  assert.throws(() => check({ ...home, extra: 1 }, SHAPES.home), /extra: field not in the TS contract/)
  assert.throws(() => check({ ...home, theme: "neon" }, SHAPES.home), /theme: expected one of/)
})
