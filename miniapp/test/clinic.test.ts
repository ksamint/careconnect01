import { test } from "node:test"
import assert from "node:assert/strict"
import { nextStatuses, place, rate, shiftDay, shiftMonth, weekday } from "../miniprogram/lib/clinic.ts"

test("appointment moves match the API", () => {
  assert.deepEqual(nextStatuses("booked").map(x => x.to), ["arrived", "no_show", "cancelled"])
  assert.deepEqual(nextStatuses("arrived").map(x => x.to), ["done", "cancelled"])
  assert.deepEqual(nextStatuses("done"), [])
})

test("blocks are placed on the working day and clamped", () => {
  const day = { hours: [["09:00", "12:00"], ["14:00", "17:00"]] }
  assert.deepEqual(place(day, "2026-12-02T09:00", 60), { top: 0, height: 60 / 480 })
  assert.deepEqual(place(day, "2026-12-02T16:30", 60), { top: 450 / 480, height: 30 / 480 })
  assert.deepEqual(place(day, "2026-12-02T08:00", 30), { top: 0, height: 0 })
})

test("rates, days and months", () => {
  assert.equal(rate(46, 18400), "0.3%")
  assert.equal(rate(6, 11), "55%")
  assert.equal(rate(1, 0), "—")
  assert.equal(shiftDay("2026-12-31", 1), "2027-01-01")
  assert.equal(shiftDay("2026-03-01", -1), "2026-02-28")
  assert.equal(shiftMonth("2026-01", -1), "2025-12")
  assert.equal(weekday("2026-12-02"), "周三")
})
