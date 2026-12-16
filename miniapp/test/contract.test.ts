// Replays every response the Rust API produced in its end-to-end test
// (api/tests/golden/flow.json) through the TS response shapes.

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { SHAPES, check } from "../miniprogram/lib/guards.ts"
import type { ShapeName } from "../miniprogram/lib/guards.ts"

interface Call { name: string; method: string; path: string; status: number; response: { data?: unknown; error?: unknown } }
const golden = JSON.parse(readFileSync(new URL("../../api/tests/golden/flow.json", import.meta.url), "utf8")) as { calls: Call[] }

const ROUTES: [string, RegExp, ShapeName][] = [
  ["GET", /^\/health$/, "health"],
  ["GET", /^\/templates$/, "templates"],
  ["POST", /^\/auth\/dev$/, "session"],
  ["POST", /^\/auth\/logout$/, "ok"],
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
]

test("golden file covers the onboarding flow", () => {
  assert.ok(golden.calls.length > 40)
  const names = new Set(golden.calls.map(c => c.name))
  for (const n of ["doctor shares a card", "accept invitation", "approve → 建档", "home after 建档", "org admin QR poster"]) assert.ok(names.has(n), n)
})

test("every response matches the TS contract", () => {
  const seen = new Set<ShapeName>()
  for (const call of golden.calls) {
    if (call.status !== 200) {
      check(call.response, SHAPES.error, `${call.name} (error)`)
      continue
    }
    const route = ROUTES.find(([m, re]) => m === call.method && re.test(call.path))
    assert.ok(route, `no TS route for ${call.method} ${call.path}`)
    check(call.response.data, SHAPES[route[2]], call.name)
    seen.add(route[2])
  }
  for (const shape of ["session", "home", "preview", "request", "invitation", "managed", "directory"] as ShapeName[]) assert.ok(seen.has(shape), shape)
})

test("unknown fields are reported", () => {
  const home = golden.calls.find(c => c.name === "home after 建档")!.response.data as Record<string, unknown>
  assert.throws(() => check({ ...home, extra: 1 }, SHAPES.home), /extra: field not in the TS contract/)
  assert.throws(() => check({ ...home, theme: "neon" }, SHAPES.home), /theme: expected one of/)
})
