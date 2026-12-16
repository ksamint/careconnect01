// Weekly smile score: four sub-scores (clean, diet, care, teeth) weighted per
// segment, a letter grade, the XP level and a bit set of risk flags.
// All tunables come from the registry parameters.
import { codes, param } from "./ontology.ts";
import type { Code } from "./ontology.ts";
import type { Score, ScoreInput } from "./types.ts";

export const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/** Rounds half away from zero (Math.round rounds -0.5 up to -0; this gives -1). */
export const roundHalfAway = (v: number): number => (v < 0 ? -Math.round(-v) : Math.round(v));

/** Rounds to one decimal, half away from zero. */
export const round1 = (v: number): number => roundHalfAway(v * 10) / 10;

/** A code attribute read the way the bundle reads it (`code.attrs.key`, no optional chaining). */
const attrOf = <T>(c: Code, key: string): T => (c.attrs as Record<string, unknown>)[key] as T;

/** `[level, xp at the level's floor, xp needed for the next level]`; level n needs step·n² xp. */
export function levelFor(xp: number): [number, number, number] {
  const step = param<number>("xp_step");
  let level = 1;
  while (step * level * level <= xp) level++;
  return [level, step * (level - 1) * (level - 1), step * level * level];
}

const flagBit = (id: string): number => attrOf<number>(codes("flag").find((c) => c.id === id) as Code, "bit");

type Quad = [number, number, number, number];

export function computeScore(input: ScoreInput): Score {
  const segment = input.segment;
  const clean = clamp(
    (Math.min(input.brush, 14) / 14) * 70 + (Math.min(input.floss, 7) / 7) * 30,
    0,
    100,
  );
  const [sugarPenalty, stainPenalty, latePenalty, waterPenalty] =
    param<Record<string, Quad>>("diet_penalties")[segment];
  const diet = clamp(
    100 -
      input.sugar * sugarPenalty -
      input.stain * stainPenalty -
      input.late * latePenalty -
      (7 - Math.min(input.water, 7)) * waterPenalty,
    0,
    100,
  );
  const dueMonths = param<number>("checkup_due_months");
  const care =
    input.months <= dueMonths
      ? 100
      : clamp(100 - (input.months - dueMonths) * param<number>("care_decay_per_month"), 0, 100);
  const teeth = clamp(
    100 -
      input.watch * param<number>("watch_penalty") -
      input.treat * param<number>("treat_penalty") -
      input.missing * param<Record<string, number>>("missing_penalty")[segment],
    0,
    100,
  );
  const weights = param<Record<string, Quad>>("score_weights")[segment];
  const total = roundHalfAway(weights[0] * clean + weights[1] * diet + weights[2] * care + weights[3] * teeth);
  const grade: Score["grade"] = total >= 85 ? "A" : total >= 70 ? "B" : total >= 55 ? "C" : "D";

  const thresholds = param<{
    brush_below: number;
    floss_below: number;
    stain_above: number;
    late_above: number;
  }>("flag_thresholds");
  let flags = 0;
  const raise = (id: string, on: boolean): void => {
    if (on) flags |= flagBit(id);
  };
  // Flags are addressed by registry position, as in the bundle.
  const flagCodes = codes("flag");
  raise(flagCodes[0].id, input.brush < thresholds.brush_below);
  raise(flagCodes[1].id, input.floss < thresholds.floss_below);
  raise(flagCodes[2].id, input.sugar > param<Record<string, number>>("sugar_high_above")[segment]);
  raise(flagCodes[3].id, input.stain > thresholds.stain_above);
  raise(flagCodes[4].id, input.late > thresholds.late_above);
  raise(flagCodes[5].id, input.months > dueMonths);
  raise(flagCodes[6].id, input.treat > 0);

  const [level, levelFloor, levelNext] = levelFor(input.xp);
  return {
    clean: round1(clean),
    diet: round1(diet),
    care: round1(care),
    teeth: round1(teeth),
    total,
    grade,
    level,
    level_floor: levelFloor,
    level_next: levelNext,
    flags,
  };
}

/** Flag ids whose bit is set in `bits`, in registry order. */
export const flagIds = (bits: number): string[] =>
  codes("flag")
    .filter((c) => bits & attrOf<number>(c, "bit"))
    .map((c) => c.id);
