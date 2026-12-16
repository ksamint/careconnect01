// Core tests: date helpers, score, the in-page backend (Store) and a replay of
// the op sequence recorded from the original SmileQuest bundle (parity golden).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { civilFromDays, daysFromCivil, formatDay, isoWeekday, parseDay, weekKey } from "../src/core/days.ts";
import { computeScore, flagIds, levelFor, roundHalfAway } from "../src/core/score.ts";
import { Store, fnv1a } from "../src/core/store.ts";
import type { StoreState } from "../src/core/store.ts";
import { errorText, esc, fmtMonthDay, hexToRgb, stateCss, weekdayZh } from "../src/core/format.ts";
import type { AppointmentView, OpResult, Slot, View } from "../src/core/types.ts";
import { healthSeed, ontology, registry } from "../src/core/ontology.ts";

const TODAY = "2026-12-16";
const PEOPLE = ["p_wang", "p_shen", "p_lin", "p_yu"];

/** Dispatches and asserts success; returns the data. */
function okData<T>(store: Store, op: string, args: Record<string, unknown>): T {
  const r = store.dispatch(op, { today: TODAY, ...args });
  assert.equal(r.ok, true, `${op} failed: ${JSON.stringify(r)}`);
  return (r as { ok: true; data: T }).data;
}

function errCode(store: Store, op: string, args: Record<string, unknown>): string {
  const r = store.dispatch(op, { today: TODAY, ...args });
  assert.equal(r.ok, false, `${op} should fail`);
  return (r as { ok: false; error: string }).error;
}

const json = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

test("day numbers round-trip and weekdays", () => {
  assert.equal(daysFromCivil(1970, 1, 1), 0);
  assert.deepEqual(civilFromDays(0), [1970, 1, 1]);
  for (let n = -100000; n < 100000; n += 37) assert.equal(parseDay(formatDay(n)), n);
  const today = parseDay(TODAY) as number;
  assert.equal(isoWeekday(today), 3); // Wednesday
  assert.equal(weekKey(today), "w2026-12-14");
  assert.equal(parseDay("2026-13-01"), null);
  assert.equal(parseDay("nope"), null);
  assert.equal(formatDay(parseDay("2026-02-31") as number), "2026-03-03");
});

test("rounding, levels and flags", () => {
  assert.equal(roundHalfAway(2.5), 3);
  assert.equal(roundHalfAway(-2.5), -3);
  assert.equal(roundHalfAway(-0.4), -0);
  assert.deepEqual(levelFor(0), [1, 0, 40]);
  assert.deepEqual(levelFor(160), [3, 160, 360]);
  assert.deepEqual(flagIds(1 | 32), ["brush_low", "checkup_due"]);
  const s = computeScore({
    segment: "child", brush: 14, floss: 7, sugar: 0, stain: 0, late: 0, water: 7,
    months: 0, watch: 0, treat: 0, missing: 0, xp: 0,
  });
  assert.equal(s.total, 100);
  assert.equal(s.grade, "A");
  assert.equal(s.flags, 0);
});

test("view succeeds for every seed person", () => {
  const store = new Store(TODAY);
  for (const id of PEOPLE) {
    const v = okData<View>(store, "view", { person: id });
    assert.equal(v.person.id, id);
    assert.equal(v.today, TODAY);
    assert.equal(v.family.length, PEOPLE.length);
    assert.ok(v.quests.length > 0);
    assert.equal(Object.values(v.chart.counts).reduce((a, b) => a + b, 0), v.chart.teeth_total);
  }
  assert.equal(errCode(store, "view", { person: "p_nobody" }), "unknown_person");
  assert.equal(errCode(store, "view", { person: "p_wang", today: "2026-99-01" }), "bad_date");
});

test("toggling a quest twice restores xp and habits", () => {
  const store = new Store(TODAY);
  const before = okData<View>(store, "view", { person: "p_yu" });
  const once = okData<View>(store, "toggle_quest", { person: "p_yu", quest: "k_am" });
  assert.equal(once.xp, before.xp + 10);
  assert.equal(once.habits.brush, before.habits.brush + 1);
  assert.equal(once.quests.find((q) => q.id === "k_am")?.done, true);
  const twice = okData<View>(store, "toggle_quest", { person: "p_yu", quest: "k_am" });
  assert.equal(twice.xp, before.xp);
  assert.deepEqual(twice.habits, before.habits);
  assert.deepEqual(json(twice), json(before));
  assert.equal(errCode(store, "toggle_quest", { person: "p_yu", quest: "a_brush" }), "quest_not_for_segment");
});

test("slots are deterministic", () => {
  const args = { service: "checkup", clinic: "central", doctor: "d_zhou", date: "2026-12-17" };
  const a = okData<Slot[]>(new Store(TODAY), "slots", args);
  const b = okData<Slot[]>(new Store(TODAY), "slots", args);
  assert.equal(a.length, 18);
  assert.deepEqual(a, b);
  assert.equal(a[0].time, "09:00");
  assert.equal(a[17].time, "17:30");
  assert.deepEqual(a.filter((s) => s.lunch).map((s) => s.time), ["12:00", "12:30", "13:00"]);
  for (const s of a) assert.equal(s.free, fnv1a(`2026-12-17|d_zhou|${s.time}`) % 10 >= 3);
  assert.deepEqual(okData<Slot[]>(new Store(TODAY), "slots", { ...args, date: "2026-12-20" }), []); // Sunday
  assert.deepEqual(okData<Slot[]>(new Store(TODAY), "slots", { ...args, date: "2026-12-15" }), []); // past
});

test("book then cancel; taken slot and past date are rejected", () => {
  const store = new Store(TODAY);
  const where = { service: "checkup", clinic: "garden", doctor: "d_tang", date: "2026-12-18" };
  const slots = okData<Slot[]>(store, "slots", where);
  const free = slots.find((s) => s.free) as Slot;
  const xpBefore = okData<View>(store, "view", { person: "p_wang" }).xp;

  const appt = okData<AppointmentView>(store, "book", {
    actor: "p_shen", person: "p_wang", ...where, time: free.time, accompanied_by: "p_shen",
  });
  assert.equal(appt.id, "a4");
  assert.equal(appt.status, "booked");
  assert.equal(appt.days_to, 2);
  assert.equal(appt.accompanied_by, "p_shen");
  const after = okData<View>(store, "view", { person: "p_wang" });
  assert.equal(after.xp, xpBefore + 20);
  assert.ok(after.appointments.some((a) => a.id === "a4"));
  assert.equal(okData<Slot[]>(store, "slots", where).find((s) => s.time === free.time)?.free, false);

  assert.equal(errCode(store, "book", { actor: "p_shen", person: "p_wang", ...where, time: free.time }), "slot_taken");
  assert.equal(
    errCode(store, "book", { actor: "p_shen", person: "p_wang", ...where, date: "2026-12-01", time: "09:00" }),
    "past_date",
  );
  assert.equal(errCode(store, "book", { actor: "p_wang", person: "p_lin", ...where, time: free.time }), "no_permission");

  assert.equal(errCode(store, "cancel", { actor: "p_lin", id: "a4" }), "no_permission");
  const cancelled = okData<AppointmentView>(store, "cancel", { actor: "p_shen", id: "a4" });
  assert.equal(cancelled.status, "cancelled");
  assert.ok(!okData<View>(store, "view", { person: "p_wang" }).appointments.some((a) => a.id === "a4"));
  assert.equal(okData<Slot[]>(store, "slots", where).find((s) => s.time === free.time)?.free, true);
  assert.equal(errCode(store, "cancel", { actor: "p_shen", id: "a99" }), "unknown_appointment");
});

test("set_theme needs a permission; unknown op is rejected", () => {
  const store = new Store(TODAY);
  assert.equal(errCode(store, "set_theme", { person: "p_shen", theme: "bloom", chosen_by: "p_wang" }), "no_permission");
  const v = okData<View>(store, "set_theme", { person: "p_wang", theme: "companion", chosen_by: "p_shen" });
  assert.equal(v.person.theme, "companion");
  assert.equal(v.person.theme_chosen_by, "p_shen");
  assert.equal(v.person.theme_from, TODAY);
  assert.equal(errCode(store, "frobnicate", {}), "unknown_op");
});

test("a saved state (localStorage JSON) is accepted", () => {
  const store = new Store(TODAY);
  okData<View>(store, "toggle_quest", { person: "p_lin", quest: "a_brush" });
  okData<View>(store, "log_shade", { person: "p_lin", shade: "B1" });
  const saved = JSON.parse(JSON.stringify(store.s)) as StoreState;
  const restored = new Store("2000-01-01", saved);
  assert.deepEqual(
    json(okData<View>(restored, "view", { person: "p_lin" })),
    json(okData<View>(store, "view", { person: "p_lin" })),
  );
});

test("format helpers", () => {
  assert.equal(esc(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  assert.equal(esc(null), "");
  assert.equal(errorText("past_date"), "不能预约过去的日期");
  assert.equal(errorText("<x>"), "出错了（&lt;x&gt;）");
  assert.equal(fmtMonthDay("2026-01-05"), "1月5日");
  assert.equal(weekdayZh(7), "日");
  assert.deepEqual(hexToRgb("#f0a028"), [240, 160, 40]);
  assert.equal(stateCss("treat"), "rgb(226,62,70)");
});

// ---- parity golden ----------------------------------------------------------

interface Golden {
  today: string;
  steps: { op: string; args?: Record<string, unknown>; result: OpResult<unknown> }[];
  final_state: StoreState;
}

/**
 * The portal adds a health layer on top of the dental contract. Strip exactly
 * those additions so the dental behaviour can still be compared with the
 * original bundle: the `health` field of views and state, the overlay's
 * clinics / doctors in the catalog, and the merged registry version.
 */
const overlayClinics = new Set(healthSeed.clinics.map((c) => c.id));
const overlayDoctors = new Set(healthSeed.doctors.map((d) => d.id));
function dentalOnly(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dentalOnly);
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === "health") continue;
    if (k === "registry_version" && v === registry.version) out[k] = ontology.registry.version;
    else if (k === "clinics" && Array.isArray(v)) out[k] = v.filter((c: { id: string }) => !overlayClinics.has(c.id)).map(dentalOnly);
    else if (k === "doctors" && Array.isArray(v)) out[k] = v.filter((d: { id: string }) => !overlayDoctors.has(d.id)).map(dentalOnly);
    else if (k === "doctor_services" && v && typeof v === "object")
      out[k] = Object.fromEntries(Object.entries(v).filter(([id]) => !overlayDoctors.has(id)));
    else out[k] = dentalOnly(v);
  }
  return out;
}

test("dental behaviour still replays the op sequence recorded from the original bundle", () => {
  const golden = JSON.parse(
    readFileSync(new URL("./fixtures/op-golden.json", import.meta.url), "utf8"),
  ) as Golden;
  assert.ok(golden.steps.length >= 30);
  const store = new Store(golden.today);
  golden.steps.forEach((step, i) => {
    const got = dentalOnly(json(store.dispatch(step.op, step.args)));
    assert.deepStrictEqual(got, step.result, `step #${i} ${step.op} ${JSON.stringify(step.args)}`);
  });
  assert.deepStrictEqual(dentalOnly(json(store.s)), golden.final_state);
});

test("health ops: log_vital and toggle_med through dispatch", () => {
  const store = new Store(TODAY);
  const v0 = okData<View>(store, "view", { person: "p_wang" });
  assert.equal(v0.health.general.meds_taken, 0);
  const v1 = okData<View>(store, "toggle_med", { actor: "p_shen", person: "p_wang", med: "med_amlo" });
  assert.equal(v1.health.general.meds_taken, 1);
  assert.ok(v1.health.general.score > v0.health.general.score);
  const v2 = okData<View>(store, "log_vital", { person: "p_wang", vital: "bp_sys", value: 128 });
  assert.equal(v2.health.general.vitals.find((x) => x.id === "bp_sys")?.latest, 128);
  assert.deepEqual(store.dispatch("log_vital", { today: TODAY, person: "p_wang", vital: "bp_sys", value: "x" }), { ok: false, error: "bad_value" });
  assert.deepEqual(store.dispatch("toggle_med", { today: TODAY, actor: "p_wang", person: "p_shen", med: "med_vitd" }), { ok: false, error: "no_permission" });
  assert.deepEqual(store.dispatch("toggle_med", { today: TODAY, person: "p_shen", med: "med_amlo" }), { ok: false, error: "medication_not_for_person" });
  // general services are bookable with the GP at the health centre
  const slots = okData<Slot[]>(store, "slots", { service: "gp_checkup", clinic: "health_center", doctor: "d_he", date: "2026-12-18" });
  const free = slots.find((x) => x.free);
  assert.ok(free);
  okData<AppointmentView>(store, "book", { actor: "p_shen", person: "p_wang", service: "chronic_review", clinic: "health_center", doctor: "d_he", date: "2026-12-18", time: free.time });
  // a state saved before the health layer existed still loads
  const legacy = JSON.parse(JSON.stringify(store.s)) as Partial<StoreState>;
  delete legacy.health;
  const reloaded = new Store(TODAY, legacy as StoreState);
  assert.equal(okData<View>(reloaded, "view", { person: "p_yu" }).health.general.meds_due, 1);
});
