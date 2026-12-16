import { test } from "node:test";
import assert from "node:assert/strict";
import { healthView, initHealthState, logVital, toggleMed, vitalRange, HealthError } from "../src/core/health.ts";
import { parseDay } from "../src/core/days.ts";
import { codes, param } from "../src/core/ontology.ts";

const TODAY = parseDay("2026-12-16") as number;

test("overlay weights sum to 1 (gate)", () => {
  for (const id of ["general_score_weights", "overall_weights"]) {
    const w = Object.values(param<Record<string, number>>(id));
    assert.equal(Math.round(w.reduce((a, b) => a + b, 0) * 1e9) / 1e9, 1, id);
  }
});

test("every care line, vital and body site has zh and en names", () => {
  for (const d of ["care_line", "vital", "body_site", "finding_state", "med_slot"]) {
    for (const c of codes(d)) assert.ok(c.names.zh && c.names.en, `${d}.${c.id}`);
  }
});

test("seed vitals land on the last days up to today", () => {
  const s = initHealthState(TODAY);
  const bp = s.vitals.p_wang.bp_sys;
  assert.equal(bp.length, 7);
  assert.equal(bp[6].date, "2026-12-16");
  assert.equal(bp[0].date, "2026-12-10");
});

test("health view: senior with hypertension", () => {
  const s = initHealthState(TODAY);
  const h = healthView(s, "p_wang", "senior", TODAY, 70);
  assert.equal(h.general.meds_due, 2);
  assert.equal(h.general.meds_taken, 0);
  assert.equal(h.care_lines.find((l) => l.id === "oncology_epro")?.enrolled, false);
  assert.equal(h.care_lines.find((l) => l.id === "dental")?.score, 70);
  // diastolic 87 ok, systolic 141 high, glucose 6.2 high
  const bp = h.general.vitals.find((v) => v.id === "bp_sys");
  assert.equal(bp?.status, "high");
  assert.ok(h.general.attention >= 2);
  assert.equal(h.overall, Math.round(0.5 * 70 + 0.5 * h.general.score));
});

test("child ranges override adult ones", () => {
  assert.deepEqual(vitalRange("sleep", "child"), [9, 12]);
  assert.deepEqual(vitalRange("sleep", "senior"), [7, 9]);
});

test("taking all medicines raises the score; undo restores it", () => {
  const s = initHealthState(TODAY);
  const before = healthView(s, "p_wang", "senior", TODAY, 70).general.score;
  toggleMed(s, "p_wang", "med_amlo", TODAY);
  toggleMed(s, "p_wang", "med_ator", TODAY);
  const after = healthView(s, "p_wang", "senior", TODAY, 70).general;
  assert.equal(after.meds_taken, 2);
  assert.ok(after.score > before);
  toggleMed(s, "p_wang", "med_ator", TODAY);
  toggleMed(s, "p_wang", "med_amlo", TODAY);
  assert.equal(healthView(s, "p_wang", "senior", TODAY, 70).general.score, before);
});

test("logging a vital replaces today's reading and rounds to its precision", () => {
  const s = initHealthState(TODAY);
  logVital(s, "p_wang", "glucose", 5.46, TODAY);
  const g = s.vitals.p_wang.glucose;
  assert.equal(g.length, 7);
  assert.equal(g[6].value, 5.5);
  logVital(s, "p_lin", "bp_sys", 118, TODAY);
  assert.equal(s.vitals.p_lin.bp_sys.length, 1);
});

test("rules H1/H2: bounds and ownership are enforced", () => {
  const s = initHealthState(TODAY);
  assert.throws(() => logVital(s, "p_wang", "bp_sys", 999, TODAY), HealthError);
  assert.throws(() => logVital(s, "p_wang", "nope", 1, TODAY), HealthError);
  assert.throws(() => toggleMed(s, "p_shen", "med_amlo", TODAY), HealthError);
});
