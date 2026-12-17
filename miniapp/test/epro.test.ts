// The symptom diary, runner and cohort view logic, fed with real API responses
// from api/tests/golden/epro.json.

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  answer, cohortItems, diaryModel, emptyResponses, itemScreen, localAlert, restoreDraft, reviewRows, scoreBackground, visitTitle,
} from "../miniprogram/lib/epro.ts"
import type { Cohort, Diary, Instrument, RunnerState } from "../miniprogram/lib/epro.ts"

interface Call { name: string; response: { data?: unknown } }
const calls = (JSON.parse(readFileSync(new URL("../../api/tests/golden/epro.json", import.meta.url), "utf8")) as { calls: Call[] }).calls
const data = <T>(name: string): T => {
  const c = calls.find(x => x.name === name)
  assert.ok(c, name)
  return c.response.data as T
}
const ins = data<Instrument>("instrument")

test("diary: the due visit comes first, history newest first", () => {
  const m = diaryModel(data<Diary>("diary with T1 due"), ins)
  assert.equal(m.pending?.title, "第 1 周期 · T1（输注后第 3 天）")
  assert.equal(m.pending?.status, "今天可填")
  assert.equal(m.demo, true)
  assert.deepEqual(m.history.map(h => h.status), ["已超时"])
  const empty = diaryModel(data<Diary>("diary before cycles"), ins)
  assert.equal(empty.waiting, true)
  assert.equal(empty.pending, null)
})

test("runner: one item per screen, skip keeps null, 0 is an answer", () => {
  let s: RunnerState = { index: 0, responses: emptyResponses(ins), startedAt: "2026-12-01T00:00:00Z" }
  const first = itemScreen(ins, s)
  assert.equal(first?.position, "1 / 19")
  assert.equal(first?.label, "疼痛")
  assert.equal(first?.buttons.length, 11)
  s = answer(s, ins, 0)
  s = answer(s, ins, null)
  assert.equal(s.responses.s1, 0)
  assert.equal(s.responses.s2, null)
  assert.equal(itemScreen(ins, s)?.position, "3 / 19")
  for (let i = 2; i < 19; i++) s = answer(s, ins, i === 4 ? 7 : 1)
  assert.equal(itemScreen(ins, s), null, "past the last item is the review")
  const review = reviewRows(ins, s.responses)
  assert.equal(review.filter(r => r.missing).length, 1)
  assert.equal(localAlert(ins, s.responses), "high")
})

test("drafts restore only when they still fit the instrument", () => {
  const good = restoreDraft(ins, { index: 3, startedAt: "x", responses: { s1: 8 } })
  assert.equal(good?.index, 3)
  assert.equal(good?.responses.s1, 8)
  assert.equal(good?.responses.i6, null)
  assert.equal(restoreDraft(ins, { index: 3, startedAt: "x", responses: { s99: 1 } }), null)
  assert.equal(restoreDraft(ins, { index: 3, startedAt: "x", responses: { s1: 11 } }), null)
  assert.equal(restoreDraft(ins, "junk"), null)
})

test("background stays calm and warms with the score", () => {
  assert.equal(scoreBackground(null), "#f6f2ea")
  assert.notEqual(scoreBackground(0), scoreBackground(10))
  assert.ok(!/^#(f00|ff0000)/i.test(scoreBackground(10)))
})

test("cohort: alerts first; researchers see codes only", () => {
  const nurse = cohortItems(data<Cohort>("cohort (nurse)"), ins)
  assert.equal(nurse[0]?.who, "陈梅（陈阿姨）")
  assert.ok(nurse[0]?.badges.some(b => b.text === "1 条预警待处理"))
  const research = cohortItems(data<Cohort>("cohort (researcher)"), ins)
  assert.equal(research[0]?.who, "DEMO-001")
  assert.equal(visitTitle(2, "T0", ins), "第 2 周期 · T0（输注前 1 天）")
})

test("revision and double-entry results read as item labels", async () => {
  const { changeLines, mismatchLines, preconditionText } = await import("../miniprogram/lib/epro.ts")
  const first = ins.items[0]!
  assert.deepEqual(changeLines(ins, [{ item: first.id, from: 7, to: null }]), [`${first.label.zh}：7 → 未答`])
  assert.deepEqual(mismatchLines(ins, [first.id, "zz"]), [first.label.zh, "zz"])
  assert.equal(preconditionText("checklist.ethics"), "清单：伦理委员会已批准")
  assert.equal(preconditionText("consent_version"), "知情同意书版本")
})
