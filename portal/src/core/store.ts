// In-page backend: the whole op contract (POST /api/op) run against a state
// kept in the page (and saved to localStorage by LocalApi). The server is
// checked against this: same ops, same validation order, same error codes,
// same result shapes (core/types.ts).
import { SolarDay } from "tyme4ts";
import { code, codes, param, registry, seed } from "./ontology.ts";
import type { Code, Doctor, SeedFinding, SeedPerson } from "./ontology.ts";
import { civilFromDays, formatDay, isoWeekday, parseDay, weekKey } from "./days.ts";
import { computeScore, flagIds, roundHalfAway } from "./score.ts";
import { HealthError, healthView, initHealthState, logVital, toggleMed, type HealthState } from "./health.ts";
import type {
  AlmanacView,
  AppointmentView,
  Catalog,
  FamilyMemberView,
  FindingView,
  MessageView,
  Modules,
  OpResult,
  QuestView,
  Score,
  Slot,
  View,
} from "./types.ts";

// ---- state ----------------------------------------------------------------

/** Mutable per-person record. */
export interface PersonState {
  xp: number;
  streak_base: number;
  bugs: number;
  habits: Record<string, number>;
  /** Shade history, oldest first, at most 8 entries. */
  shades: string[];
}

/** A theme choice; the open one (`to === null`) is the current theme. */
export interface ThemePreference {
  person: string;
  theme: string;
  chosen_by: string;
  from: string;
  to: string | null;
}

/** A stored appointment (AppointmentView without the derived `days_to`). */
export interface Appointment {
  id: string;
  person: string;
  booked_by: string;
  accompanied_by: string | null;
  service: string;
  clinic: string;
  doctor: string;
  date: string;
  time: string;
  status: string;
}

/** Everything the backend mutates; this is what LocalApi saves as JSON. */
export interface StoreState {
  people: Record<string, PersonState>;
  prefs: ThemePreference[];
  /** Completed quests, `${person}|${quest}|${period}`. */
  done: string[];
  appts: Appointment[];
  next_id: number;
  /** General-health care line (vitals, medicine intakes). */
  health: HealthState;
}

// ---- helpers --------------------------------------------------------------

const ok = <T>(data: T): OpResult<T> => ({ ok: true, data });
const err = (error: string): OpResult<never> => ({ ok: false, error });

/** An expected op failure; its message is the error code. */
class OpError extends Error {}
const fail = (errorCode: string): never => {
  throw new OpError(errorCode);
};

/** A code attribute read as the bundle reads it (`code.attrs.key`, no optional chaining). */
const attrOf = <T>(c: Code, key: string): T => (c.attrs as Record<string, unknown>)[key] as T;

/** Registry ids used as keys, derived from the registry as the bundle does. */
const MODULE: Record<string, string> = Object.fromEntries(codes("module").map((c) => [c.id, c.id]));
const HABIT: Record<string, string> = Object.fromEntries(codes("habit").map((c) => [c.id, c.id]));
const STATUS_BOOKED = codes("appointment_status")[0].id;
const STATUS_CANCELLED = codes("appointment_status")[1].id;
const SCOPE_BOOK = codes("permission_scope")[0].id;
const TOOTH_STATES = codes("tooth_state").map((c) => c.id);
const [, STATE_WATCH, STATE_TREAT, , STATE_MISSING] = TOOTH_STATES;

/** 32-bit FNV-1a over UTF-16 code units; drives the simulated slot occupancy. */
export function fnv1a(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

const dayOrFail = (s: string): number => {
  const n = parseDay(s);
  return n === null ? fail("bad_date") : n;
};

const seedPerson = (id: string): SeedPerson | undefined => seed.people.find((p) => p.id === id);
const seedDoctor = (id: string): Doctor | undefined => seed.doctors.find((d) => d.id === id);

const byDateTime = (a: Appointment, b: Appointment): number =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : a.time < b.time ? -1 : a.time > b.time ? 1 : 0;

/** Sort that is stable regardless of the engine: ties keep input order. */
export const stableSort = <T>(items: T[], cmp: (a: T, b: T) => number): T[] =>
  items
    .map((item, i): [T, number] => [item, i])
    .sort((a, b) => cmp(a[0], b[0]) || a[1] - b[1])
    .map((pair) => pair[0]);

const str = (args: Record<string, unknown> | undefined, key: string): string => {
  const v = args?.[key];
  return typeof v === "string" ? v : "";
};

// ---- store ----------------------------------------------------------------

export class Store {
  s: StoreState;

  /** Fresh demo state anchored at `today`, or a previously saved `state`. */
  constructor(today: string, state?: StoreState) {
    if (state) {
      // States saved before the health layer existed start it fresh.
      this.s = { ...state, health: state.health ?? initHealthState(parseDay(today) ?? 0) };
      return;
    }
    // An unparsable `today` anchors at day 0, as `null + offset` does in JS.
    const base = parseDay(today) ?? 0;
    const people: Record<string, PersonState> = {};
    for (const p of seed.people)
      people[p.id] = {
        xp: p.xp,
        streak_base: p.streak_base,
        bugs: p.bugs,
        habits: { ...p.habits },
        shades: [...p.shades],
      };
    const prefs: ThemePreference[] = seed.theme_preferences.map((p) => ({
      person: p.person,
      theme: p.theme,
      chosen_by: p.chosen_by,
      from: formatDay(base + p.from_offset_days),
      to: null,
    }));
    const appts: Appointment[] = seed.appointments.map((a) => ({
      id: a.id,
      person: a.person,
      booked_by: a.booked_by,
      accompanied_by: a.accompanied_by,
      service: a.service,
      clinic: a.clinic,
      doctor: a.doctor,
      date: formatDay(base + a.day_offset),
      time: a.time,
      status: a.status,
    }));
    this.s = { people, prefs, done: [], appts, next_id: appts.length + 1, health: initHealthState(base) };
  }

  person(id: string): [SeedPerson, PersonState] {
    const p = seedPerson(id);
    const st = this.s.people[id];
    if (!p || !st) fail("unknown_person");
    return [p as SeedPerson, st];
  }

  /** `actor` may act for `owner` in `scope`: themselves, or a grant naming that scope. */
  canActFor(actor: string, owner: string, scope: string): boolean {
    return (
      actor === owner ||
      seed.permissions.some(
        (g) => g.grantor === owner && g.grantee === actor && g.grantor !== g.grantee && g.scopes.includes(scope),
      )
    );
  }

  /** `actor` holds any grant from `owner` (or is `owner`). */
  anyPermission(actor: string, owner: string): boolean {
    return actor === owner || seed.permissions.some((g) => g.grantor === owner && g.grantee === actor);
  }

  /** Current theme and the preference that set it (null: the segment default). */
  themeOf(id: string): [string, ThemePreference | null] {
    const segment = seedPerson(id)?.segment ?? (codes("segment").at(-1) as Code).id;
    const pref = [...this.s.prefs].reverse().find((p) => p.person === id && p.to === null);
    return pref ? [pref.theme, pref] : [param<Record<string, string>>("default_theme")[segment], null];
  }

  static questsFor(segment: string): Code[] {
    return codes("quest").filter((q) => attrOf<string[]>(q, "segments").includes(segment));
  }

  /** Completion period of a quest on day `n`: the week key or the date. */
  static period(quest: Code, n: number): string {
    return attrOf<boolean>(quest, "weekly") ? weekKey(n) : formatDay(n);
  }

  isDone(person: string, quest: string, period: string): boolean {
    return this.s.done.includes(`${person}|${quest}|${period}`);
  }

  static findings(person: string): SeedFinding[] {
    return seed.findings.filter((f) => f.person === person);
  }

  static teethTotal(dentition: string): number {
    const a = code("dentition", dentition).attrs as { quadrants: string[]; teeth_per_quadrant: number };
    return a.quadrants.length * a.teeth_per_quadrant;
  }

  /** Teeth per state; teeth without a finding count as the first state (healthy). */
  static stateCounts(person: string, dentition: string): Record<string, number> {
    const counts: Record<string, number> = Object.fromEntries(TOOTH_STATES.map((s) => [s, 0]));
    for (const f of Store.findings(person)) if (f.state) counts[f.state]++;
    const recorded = Object.values(counts).reduce((sum, v) => sum + v, 0);
    counts[TOOTH_STATES[0]] += Store.teethTotal(dentition) - recorded;
    return counts;
  }

  report(id: string): Score {
    const [p, st] = this.person(id);
    const findings = Store.findings(id);
    const countState = (state: string): number => findings.filter((f) => f.state === state).length;
    // Wisdom teeth (FDI x8) do not count as missing.
    const missing = findings.filter((f) => f.state === STATE_MISSING && f.fdi % 10 !== 8).length;
    const habit = (h: string): number => st.habits[h] ?? 0;
    return computeScore({
      segment: p.segment,
      brush: habit(HABIT.brush),
      floss: habit(HABIT.floss),
      sugar: habit(HABIT.sugar),
      stain: habit(HABIT.stain),
      late: habit(HABIT.late_snack),
      water: habit(HABIT.water),
      months: p.months_since_checkup,
      watch: countState(STATE_WATCH),
      treat: countState(STATE_TREAT),
      missing,
      xp: st.xp,
    });
  }

  /** Base streak, plus one when every daily quest is done on day `n`. */
  streak(id: string, segment: string, n: number): number {
    const base = this.s.people[id].streak_base;
    const daily = Store.questsFor(segment).filter((q) => !attrOf<boolean>(q, "weekly"));
    const allDone = daily.length > 0 && daily.every((q) => this.isDone(id, q.id, Store.period(q, n)));
    return base + (allDone ? 1 : 0);
  }

  apptView(a: Appointment, today: number): AppointmentView {
    return {
      id: a.id,
      person: a.person,
      booked_by: a.booked_by,
      accompanied_by: a.accompanied_by,
      service: a.service,
      clinic: a.clinic,
      doctor: a.doctor,
      date: a.date,
      time: a.time,
      status: a.status,
      days_to: (parseDay(a.date) ?? today) - today,
    };
  }

  /** Booked appointments of `id` on or after day `n`, by date and time. */
  upcoming(id: string, n: number): Appointment[] {
    return stableSort(
      this.s.appts.filter((a) => a.person === id && a.status === STATUS_BOOKED && (parseDay(a.date) ?? 0) >= n),
      byDateTime,
    );
  }

  almanac(n: number, flags: string[], modules: Set<string>, segment: string, phase: string | null): AlmanacView {
    const [year, month, day] = civilFromDays(n);
    const solarDay = SolarDay.fromYmd(year, month, day);
    const lunarDay = solarDay.getLunarDay();
    const lunarMonth = lunarDay.getLunarMonth();
    const lunarYear = lunarMonth.getLunarYear();
    const termDay = solarDay.getTermDay();
    const monthName = lunarMonth.getName();
    const lunarMonthName = monthName === "十一月" ? "冬月" : monthName === "十二月" ? "腊月" : monthName;
    const max = param<number>("advice_max");
    const advice = (kind: string): string[] =>
      stableSort(
        codes("advice").filter((c) => attrOf<string>(c, "kind") === kind),
        (a, b) => (a.order ?? 0) - (b.order ?? 0),
      )
        .filter((c) => {
          const trigger = String(attrOf<unknown>(c, "trigger"));
          const colon = trigger.indexOf(":");
          const [type, value] = colon < 0 ? [trigger, ""] : [trigger.slice(0, colon), trigger.slice(colon + 1)];
          return (
            type === "always" ||
            (type === "flag" && flags.includes(value)) ||
            (type === "module" && modules.has(value)) ||
            (type === "segment" && segment === value) ||
            (type === "phase" && phase === value)
          );
        })
        .slice(0, max)
        .map((c) => c.id);
    return {
      solar: formatDay(n),
      weekday: isoWeekday(n),
      day,
      month,
      lunar_year: lunarYear.getSixtyCycle().getName(),
      zodiac: lunarYear.getSixtyCycle().getEarthBranch().getZodiac().getName(),
      lunar_month: lunarMonthName,
      lunar_day: lunarDay.getName(),
      solar_term: termDay.getSolarTerm().getName(),
      term_day: termDay.getDayIndex(),
      yi: advice("yi"),
      ji: advice("ji"),
    };
  }

  view(id: string, today: string): View {
    const n = dayOrFail(today);
    const [p, st] = this.person(id);
    const score = this.report(id);
    const flags = flagIds(score.flags);
    const [theme, pref] = this.themeOf(id);
    const segment = p.segment;
    const age = civilFromDays(n)[0] - p.birth_year;

    const quests: QuestView[] = Store.questsFor(segment).map((q) => ({
      id: q.id,
      weekly: attrOf<boolean>(q, "weekly"),
      xp: attrOf<number>(q, "xp"),
      done: this.isDone(id, q.id, Store.period(q, n)),
    }));

    const findings: FindingView[] = stableSort(
      Store.findings(id).map((f) => ({
        fdi: f.fdi,
        state: f.state,
        source_label: f.source_label,
        note: f.note,
        recorded_by: f.recorded_by,
        months_ago: f.months_ago,
        mapping: {
          predicate: f.mapping.predicate,
          confidence: f.mapping.confidence,
          registry_version: f.mapping.registry_version,
        },
      })),
      (a, b) => a.fdi - b.fdi,
    );

    const modules: Record<string, unknown> = {};
    const active = new Set<string>();
    let phase: string | null = null;

    const cycle = seed.cycles.find((c) => c.person === id && c.consent);
    if (cycle) {
      const start = n + cycle.start_offset_days;
      const cycleDay = ((((n - start) % cycle.length) + cycle.length) % cycle.length) + 1;
      let current = "";
      for (const ph of codes("cycle_phase")) if (cycleDay >= (attrOf<number | undefined>(ph, "from_day") ?? 99)) current = ph.id;
      phase = current;
      modules[MODULE.cycle] = { day: cycleDay, length: cycle.length, phase: current };
      active.add(MODULE.cycle);
    }

    const aligner = seed.aligners.find((a) => a.person === id);
    if (aligner) {
      modules[MODULE.aligner] = {
        tray: aligner.tray,
        total: aligner.total,
        wear_today_h: aligner.wear_today_h,
        target_h: param<number>("aligner_wear_target_h"),
        next_change_in_days: aligner.next_change_in_days,
        progress_pct: roundHalfAway((aligner.tray / aligner.total) * 100),
      };
      active.add(MODULE.aligner);
    }

    const carePlans = seed.care_plans
      .filter((c) => c.person === id)
      .map((c) => ({
        id: c.id,
        service: c.service,
        steps_done: c.steps_done,
        steps_total: c.steps_total,
        note: c.note,
        next_date: this.upcoming(id, n).find((a) => a.service === c.service)?.date ?? null,
      }));
    if (carePlans.length) {
      modules[MODULE.care_plan] = carePlans;
      active.add(MODULE.care_plan);
    }

    const prostheses = seed.prostheses.filter((x) => x.person === id).map((x) => ({ label: x.label, teeth: x.teeth }));
    if (prostheses.length) {
      modules[MODULE.prosthesis] = prostheses;
      active.add(MODULE.prosthesis);
    }

    const membership = seed.memberships.find((m) => m.person === id);
    if (membership) {
      let tier = "";
      let next: [string, number] | null = null;
      for (const t of codes("membership_tier")) {
        const min = attrOf<number | undefined>(t, "min_points") ?? 0;
        if (membership.points >= min) tier = t.id;
        else if (!next) next = [t.id, min];
      }
      modules[MODULE.membership] = {
        points: membership.points,
        tier,
        next_tier: next ? next[0] : null,
        to_next: next ? next[1] - membership.points : 0,
      };
      active.add(MODULE.membership);
    }

    if (st.shades.length) {
      const shadeOrder = (s: string): number => code("shade", s).order ?? 0;
      const current = st.shades[st.shades.length - 1];
      const gain = shadeOrder(st.shades[0]) - shadeOrder(current);
      const raw =
        age -
        (param<number>("smile_age_reference_shade") - shadeOrder(current)) * param<number>("smile_age_years_per_shade_step") -
        (score.teeth - 80) / 10;
      const estimate = Math.max(raw, age - param<number>("smile_age_max_years_younger"));
      modules[MODULE.shade] = {
        history: [...st.shades],
        current,
        gain,
        smile_age: { estimate: roundHalfAway(estimate), age, value_status: "simulated", tier: "exploratory" },
      };
      active.add(MODULE.shade);
    }

    const almanac = this.almanac(n, flags, active, segment, phase);
    const streak = this.streak(id, segment, n);
    const hasAppointments = this.s.appts.some((a) => a.person === id);
    const shadeGain = (modules[MODULE.shade] as Modules["shade"])?.gain ?? 0;
    const points = membership?.points ?? 0;
    const messageCount = seed.messages.filter((m) => m.from === id || m.to === id).length;

    const badges = codes("badge")
      .filter((b) => attrOf<string[]>(b, "segments").includes(segment))
      .filter((b) => {
        const rule = String(attrOf<unknown>(b, "rule"));
        const at = rule.indexOf(">=");
        const [metric, threshold] = at < 0 ? [rule, "0"] : [rule.slice(0, at), rule.slice(at + 2)];
        const min = Number(threshold) || 0;
        const metrics: Record<string, number> = {
          streak,
          appointments: hasAppointments ? 1 : 0,
          bugs: st.bugs,
          shade_gain: shadeGain,
          points,
          messages: messageCount,
        };
        return (metrics[metric] ?? -1) >= min;
      })
      .map((b) => b.id);

    const stages = codes("pet_stage").filter((s) => (attrOf<number | undefined>(s, "min_level") ?? 99) <= score.level);
    const petStage = stages.length ? stages[stages.length - 1].id : null;

    const family: FamilyMemberView[] = seed.people.map((m) => ({
      id: m.id,
      name: m.name,
      initial: m.initial,
      kinship: m.kinship,
      segment: m.segment,
      theme: this.themeOf(m.id)[0],
      total: this.report(m.id).total,
    }));

    const messages: MessageView[] = stableSort(
      seed.messages.filter((m) => m.from === id || m.to === id),
      (a, b) => a.minutes_ago - b.minutes_ago,
    ).map((m) => ({
      id: m.id,
      from: m.from,
      to: m.to,
      kind: m.kind,
      seconds: m.seconds,
      text: m.text,
      minutes_ago: m.minutes_ago,
    }));

    const canBookFor = seed.people.filter((m) => this.canActFor(id, m.id, SCOPE_BOOK)).map((m) => m.id);

    return {
      today: formatDay(n),
      registry_version: registry.version,
      person: {
        id: p.id,
        name: p.name,
        initial: p.initial,
        age,
        sex: p.sex,
        kinship: p.kinship,
        segment,
        dentition: p.dentition,
        months_since_checkup: p.months_since_checkup,
        theme,
        theme_chosen_by: pref?.chosen_by ?? null,
        theme_from: pref?.from ?? null,
      },
      score,
      flags,
      xp: st.xp,
      streak,
      pet_stage: petStage,
      bugs: st.bugs,
      habits: { ...st.habits },
      quests,
      chart: {
        counts: Store.stateCounts(id, p.dentition),
        teeth_total: Store.teethTotal(p.dentition),
        findings,
      },
      modules: modules as Modules,
      almanac,
      appointments: this.upcoming(id, n).map((a) => this.apptView(a, n)),
      badges,
      family,
      messages,
      can_book_for: canBookFor,
      health: healthView(this.s.health, id, segment, n, score.total),
    };
  }

  /** Records today's reading of a vital (rule H1). */
  logVital(id: string, vital: string, value: number, today: string): View {
    const n = dayOrFail(today);
    this.person(id);
    logVital(this.s.health, id, vital, value, n);
    return this.view(id, today);
  }

  /** Confirms or undoes today's intake of a scheduled medicine (rule H2). */
  toggleMed(actor: string, id: string, med: string, today: string): View {
    const n = dayOrFail(today);
    this.person(id);
    if (actor && actor !== id) {
      this.person(actor);
      if (!this.anyPermission(actor, id)) fail("no_permission");
    }
    toggleMed(this.s.health, id, med, n);
    return this.view(id, today);
  }

  /** Marks a quest done for its period, or undoes it; adjusts xp and the linked habit. */
  toggleQuest(id: string, questId: string, today: string): View {
    const n = dayOrFail(today);
    const segment = this.person(id)[0].segment;
    const quest = Store.questsFor(segment).find((q) => q.id === questId) ?? fail("quest_not_for_segment");
    const key = `${id}|${questId}|${Store.period(quest, n)}`;
    const xp = attrOf<number | undefined>(quest, "xp") ?? 0;
    const habit = attrOf<string | undefined>(quest, "habit") ?? "";
    const habitMax = habit ? (attrOf<number | undefined>(code("habit", habit), "max") ?? 0) : 0;
    const st = this.s.people[id];
    const at = this.s.done.indexOf(key);
    if (at >= 0) {
      this.s.done.splice(at, 1);
      st.xp = Math.max(0, st.xp - xp);
      if (habit) st.habits[habit] = Math.max(0, (st.habits[habit] ?? 0) - 1);
    } else {
      this.s.done.push(key);
      st.xp += xp;
      if (habit) st.habits[habit] = Math.min((st.habits[habit] ?? 0) + 1, habitMax);
    }
    return this.view(id, today);
  }

  adjustHabit(id: string, habit: string, delta: number, today: string): View {
    if (!codes("habit").some((h) => h.id === habit)) fail("unknown_habit");
    this.person(id);
    const max = attrOf<number | undefined>(code("habit", habit), "max") ?? 0;
    const st = this.s.people[id];
    st.habits[habit] = Math.min(Math.max((st.habits[habit] ?? 0) + delta, 0), max);
    return this.view(id, today);
  }

  /** Closes the open theme preference of `id` and opens a new one chosen by `chosenBy`. */
  setTheme(id: string, theme: string, chosenBy: string, today: string): View {
    if (!codes("theme").some((t) => t.id === theme)) fail("unknown_theme");
    this.person(id);
    this.person(chosenBy);
    if (!this.anyPermission(chosenBy, id)) fail("no_permission");
    const from = formatDay(dayOrFail(today));
    for (const p of this.s.prefs) if (p.person === id && p.to === null) p.to = from;
    this.s.prefs.push({ person: id, theme, chosen_by: chosenBy, from, to: null });
    return this.view(id, today);
  }

  addBugs(id: string, count: number, today: string): View {
    this.person(id);
    this.s.people[id].bugs += count;
    return this.view(id, today);
  }

  logShade(id: string, shade: string, today: string): View {
    if (!codes("shade").some((s) => s.id === shade)) fail("unknown_shade");
    this.person(id);
    const st = this.s.people[id];
    st.shades.push(shade);
    if (st.shades.length > 8) st.shades.shift();
    return this.view(id, today);
  }

  /**
   * Half-hour slots 09:00–17:30 of a doctor on `date`; none for past dates or Sundays.
   * About 30% are taken by a hash of date|doctor|time (simulated other patients),
   * plus those booked in this store.
   */
  slots(service: string, clinic: string, doctor: string, date: string, today: string): Slot[] {
    if (!codes("service").some((s) => s.id === service)) fail("unknown_service");
    if (!(seedDoctor(doctor) ?? fail("unknown_doctor")).clinics.includes(clinic)) fail("doctor_not_at_clinic");
    if (!(seed.doctor_services[doctor] ?? []).includes(service)) fail("doctor_no_service");
    const day = dayOrFail(date);
    const now = dayOrFail(today);
    if (day < now || isoWeekday(day) === 7) return [];
    const out: Slot[] = [];
    for (let hour = 9; hour < 18; hour++)
      for (const minute of ["00", "30"]) {
        const time = `${String(hour).padStart(2, "0")}:${minute}`;
        const taken =
          fnv1a(`${formatDay(day)}|${doctor}|${time}`) % 10 < 3 ||
          this.s.appts.some(
            (a) => a.doctor === doctor && a.date === formatDay(day) && a.time === time && a.status === STATUS_BOOKED,
          );
        out.push({ time, free: !taken, lunch: hour === 12 || time === "13:00" });
      }
    return out;
  }

  book(
    actor: string,
    person: string,
    service: string,
    clinic: string,
    doctor: string,
    date: string,
    time: string,
    accompaniedBy: string | null,
    today: string,
  ): AppointmentView {
    const [p] = this.person(person);
    this.person(actor);
    if (!this.canActFor(actor, person, SCOPE_BOOK)) fail("no_permission");
    if (!codes("service").some((s) => s.id === service)) fail("unknown_service");
    if (!attrOf<string[]>(code("service", service), "segments").includes(p.segment)) fail("service_not_for_segment");
    const day = dayOrFail(date);
    const now = dayOrFail(today);
    if (day < now) fail("past_date");
    const slot = this.slots(service, clinic, doctor, date, today).find((s) => s.time === time) ?? fail("closed");
    if (slot.free !== true) fail("slot_taken");
    const appt: Appointment = {
      id: `a${this.s.next_id++}`,
      person,
      booked_by: actor,
      accompanied_by: accompaniedBy,
      service,
      clinic,
      doctor,
      date: formatDay(day),
      time,
      status: STATUS_BOOKED,
    };
    const view = this.apptView(appt, now);
    this.s.appts.push(appt);
    this.s.people[person].xp += param<number>("booking_xp");
    return view;
  }

  /** Cancels an appointment; allowed to whoever booked it or may book for its person. */
  cancel(actor: string, id: string, today: string): AppointmentView {
    const now = dayOrFail(today);
    const appt = this.s.appts.find((a) => a.id === id) ?? fail("unknown_appointment");
    if (actor !== appt.booked_by && !this.canActFor(actor, appt.person, SCOPE_BOOK)) fail("no_permission");
    appt.status = STATUS_CANCELLED;
    return this.apptView(appt, now);
  }

  catalog(): Catalog {
    return {
      account: { id: seed.account.id, name: seed.account.name, holder: seed.account.holder },
      clinics: seed.clinics,
      doctors: seed.doctors,
      doctor_services: seed.doctor_services,
    };
  }

  /** Runs one op. Expected failures become `{ok:false,error}`; anything else is rethrown. */
  dispatch(op: string, args: Record<string, unknown> | undefined): OpResult<unknown> {
    const today = str(args, "today");
    try {
      switch (op) {
        case "view":
          return ok(this.view(str(args, "person"), today));
        case "toggle_quest":
          return ok(this.toggleQuest(str(args, "person"), str(args, "quest"), today));
        case "adjust_habit": {
          const delta = args?.delta;
          return ok(
            this.adjustHabit(str(args, "person"), str(args, "habit"), Number.isInteger(delta) ? (delta as number) : 0, today),
          );
        }
        case "set_theme":
          return ok(this.setTheme(str(args, "person"), str(args, "theme"), str(args, "chosen_by"), today));
        case "add_bugs": {
          const count = args?.n;
          return ok(
            this.addBugs(str(args, "person"), Number.isInteger(count) && (count as number) >= 0 ? (count as number) : 0, today),
          );
        }
        case "log_shade":
          return ok(this.logShade(str(args, "person"), str(args, "shade"), today));
        case "slots":
          return ok(this.slots(str(args, "service"), str(args, "clinic"), str(args, "doctor"), str(args, "date"), today));
        case "book": {
          const accompanied = args?.accompanied_by;
          return ok(
            this.book(
              str(args, "actor"),
              str(args, "person"),
              str(args, "service"),
              str(args, "clinic"),
              str(args, "doctor"),
              str(args, "date"),
              str(args, "time"),
              typeof accompanied === "string" ? accompanied : null,
              today,
            ),
          );
        }
        case "cancel":
          return ok(this.cancel(str(args, "actor"), str(args, "id"), today));
        case "catalog":
          return ok(this.catalog());
        case "log_vital": {
          const value = args?.value;
          return ok(this.logVital(str(args, "person"), str(args, "vital"), typeof value === "number" ? value : Number.NaN, today));
        }
        case "toggle_med":
          return ok(this.toggleMed(str(args, "actor"), str(args, "person"), str(args, "med"), today));
        default:
          return err("unknown_op");
      }
    } catch (e) {
      if (e instanceof OpError || e instanceof HealthError) return err(e.message);
      throw e;
    }
  }
}
