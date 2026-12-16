// General-health care line: vitals, body findings, medication intake and the
// cross-care-line overview. Pure functions over a serialisable state, so the
// in-page store and a server can share the same rules.
import { attr, code, codes, healthSeed, param, type I18n } from "./ontology.ts";
import { formatDay } from "./days.ts";

export interface VitalReading {
  date: string;
  value: number;
}

export interface HealthState {
  /** person → vital → readings, oldest first. */
  vitals: Record<string, Record<string, VitalReading[]>>;
  /** `${person}|${med}|${date}` for each confirmed intake. */
  meds_taken: string[];
}

export type VitalStatus = "low" | "ok" | "high" | "none";

export interface VitalView {
  id: string;
  unit: string;
  latest: number | null;
  date: string | null;
  low: number | null;
  high: number | null;
  status: VitalStatus;
  series: number[];
}

export interface BodyFindingView {
  site: string;
  state: string;
  source_label: string;
  note: I18n;
  recorded_by: string;
  months_ago: number;
}

export interface MedView {
  id: string;
  name: I18n;
  dose: I18n;
  slot: string;
  taken: boolean;
  streak: number;
}

export interface CareLineView {
  id: string;
  enrolled: boolean;
  external: boolean;
  since: string | null;
  score: number | null;
}

export interface GeneralView {
  score: number;
  parts: { vitals: number; meds: number; findings: number };
  vitals: VitalView[];
  findings: BodyFindingView[];
  meds: MedView[];
  meds_due: number;
  meds_taken: number;
  attention: number;
}

export interface HealthView {
  overall: number;
  care_lines: CareLineView[];
  general: GeneralView;
}

/** Keep this many readings per vital. */
const HISTORY = 14;

export class HealthError extends Error {}
const fail = (reason: string): never => {
  throw new HealthError(reason);
};

const roundHalfAway = (x: number): number => (x < 0 ? -Math.round(-x) : Math.round(x));

export function initHealthState(today: number): HealthState {
  const vitals: HealthState["vitals"] = {};
  for (const s of healthSeed.vitals) {
    const n = s.values.length;
    (vitals[s.person] ??= {})[s.vital] = s.values.map((value, i) => ({
      date: formatDay(today - (n - 1 - i)),
      value,
    }));
  }
  return { vitals, meds_taken: [] };
}

/** Target range for a vital, with per-segment overrides. */
export function vitalRange(vital: string, segment: string): [number | null, number | null] {
  const overrides = param<Record<string, Record<string, [number | null, number | null]>>>(
    "vital_range_overrides",
  );
  const o = overrides[segment]?.[vital];
  if (o) return o;
  const c = code("vital", vital);
  return [attr<number | null>(c, "low") ?? null, attr<number | null>(c, "high") ?? null];
}

export function vitalStatus(value: number | null, [low, high]: [number | null, number | null]): VitalStatus {
  if (value === null) return "none";
  if (low !== null && value < low) return "low";
  if (high !== null && value > high) return "high";
  return "ok";
}

const enrollmentOf = (person: string, line: string) =>
  healthSeed.enrollments.find((e) => e.person === person && e.line === line);

export function generalView(state: HealthState, person: string, segment: string, today: number): GeneralView {
  const todayKey = formatDay(today);
  const mine = state.vitals[person] ?? {};
  const vitals: VitalView[] = codes("vital")
    .filter((c) => (mine[c.id]?.length ?? 0) > 0)
    .map((c) => {
      const rs = mine[c.id];
      const last = rs[rs.length - 1];
      const range = vitalRange(c.id, segment);
      return {
        id: c.id,
        unit: attr<string>(c, "unit") ?? "",
        latest: last.value,
        date: last.date,
        low: range[0],
        high: range[1],
        status: vitalStatus(last.value, range),
        series: rs.slice(-7).map((r) => r.value),
      };
    });

  const findings: BodyFindingView[] = healthSeed.body_findings
    .filter((f) => f.person === person)
    .map((f) => ({
      site: f.site,
      state: f.state,
      source_label: f.source_label,
      note: f.note,
      recorded_by: f.recorded_by,
      months_ago: f.months_ago,
    }))
    .sort((a, b) => (code("body_site", a.site).order ?? 0) - (code("body_site", b.site).order ?? 0));

  const slotOrder = (slot: string) => code("med_slot", slot).order ?? 0;
  const meds: MedView[] = healthSeed.medications
    .filter((m) => m.person === person)
    .map((m) => {
      const taken = state.meds_taken.includes(`${person}|${m.id}|${todayKey}`);
      return { id: m.id, name: m.name, dose: m.dose, slot: m.slot, taken, streak: m.taken_streak + (taken ? 1 : 0) };
    })
    .sort((a, b) => slotOrder(a.slot) - slotOrder(b.slot));

  const outScore = param<number>("vital_out_of_range_score");
  const rated = vitals.filter((v) => v.low !== null || v.high !== null);
  const vitalsPart = rated.length
    ? rated.reduce((s, v) => s + (v.status === "ok" ? 100 : outScore), 0) / rated.length
    : 100;
  const medsTaken = meds.filter((m) => m.taken).length;
  const medsPart = meds.length ? (medsTaken / meds.length) * 100 : 100;
  const penalty = findings.reduce((s, f) => s + (attr<number>(code("finding_state", f.state), "penalty") ?? 0), 0);
  const findingsPart = Math.max(0, 100 - penalty);
  const w = param<{ vitals: number; meds: number; findings: number }>("general_score_weights");
  const score = roundHalfAway(w.vitals * vitalsPart + w.meds * medsPart + w.findings * findingsPart);
  const attention =
    vitals.filter((v) => v.status === "low" || v.status === "high").length +
    findings.filter((f) => f.state === "watch" || f.state === "treat").length;

  return {
    score,
    parts: { vitals: roundHalfAway(vitalsPart), meds: roundHalfAway(medsPart), findings: roundHalfAway(findingsPart) },
    vitals,
    findings,
    meds,
    meds_due: meds.length,
    meds_taken: medsTaken,
    attention,
  };
}

/** The whole-portal view of one person; `dentalTotal` is the dental care line's weekly score. */
export function healthView(
  state: HealthState,
  person: string,
  segment: string,
  today: number,
  dentalTotal: number,
): HealthView {
  const general = generalView(state, person, segment, today);
  const lineScore: Record<string, number> = { dental: dentalTotal, general: general.score };
  const care_lines: CareLineView[] = codes("care_line").map((c) => {
    const e = enrollmentOf(person, c.id);
    return {
      id: c.id,
      enrolled: Boolean(e),
      external: attr<boolean>(c, "external") === true,
      since: e ? formatDay(today + e.since_offset_days) : null,
      score: e && c.id in lineScore ? lineScore[c.id] : null,
    };
  });
  const weights = param<Record<string, number>>("overall_weights");
  let sum = 0;
  let wsum = 0;
  for (const l of care_lines) {
    if (l.score === null) continue;
    const w = weights[l.id] ?? 0;
    sum += w * l.score;
    wsum += w;
  }
  return { overall: wsum ? roundHalfAway(sum / wsum) : general.score, care_lines, general };
}

/** Record (or replace) today's reading of a vital. */
export function logVital(state: HealthState, person: string, vital: string, value: number, today: number): void {
  if (!codes("vital").some((c) => c.id === vital)) fail("unknown_vital");
  if (!Number.isFinite(value)) fail("bad_value");
  const c = code("vital", vital);
  const min = attr<number>(c, "min") ?? -Infinity;
  const max = attr<number>(c, "max") ?? Infinity;
  if (value < min || value > max) fail("vital_out_of_bounds");
  const decimals = attr<number>(c, "decimals") ?? 0;
  const f = 10 ** decimals;
  const v = roundHalfAway(value * f) / f;
  const date = formatDay(today);
  const rs = ((state.vitals[person] ??= {})[vital] ??= []);
  const last = rs[rs.length - 1];
  if (last && last.date === date) last.value = v;
  else rs.push({ date, value: v });
  if (rs.length > HISTORY) rs.splice(0, rs.length - HISTORY);
}

/** Confirm or undo today's intake of one scheduled medicine. */
export function toggleMed(state: HealthState, person: string, med: string, today: number): void {
  const m = healthSeed.medications.find((x) => x.id === med) ?? fail("unknown_medication");
  if (m.person !== person) fail("medication_not_for_person");
  const key = `${person}|${med}|${formatDay(today)}`;
  const i = state.meds_taken.indexOf(key);
  if (i >= 0) state.meds_taken.splice(i, 1);
  else state.meds_taken.push(key);
}
