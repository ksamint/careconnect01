// Wire types of the op contract (POST /api/op). The in-page backend
// (core/store.ts) and the server must return exactly these shapes.
import type { Clinic, Doctor, I18n } from "./ontology.ts";
import type { HealthView } from "./health.ts";

export type OpResult<T> = { ok: true; data: T } | { ok: false; error: string };

export type OpName =
  | "view"
  | "toggle_quest"
  | "adjust_habit"
  | "set_theme"
  | "add_bugs"
  | "log_shade"
  | "slots"
  | "book"
  | "cancel"
  | "catalog"
  | "log_vital"
  | "toggle_med";

export interface Score {
  clean: number;
  diet: number;
  care: number;
  teeth: number;
  total: number;
  grade: "A" | "B" | "C" | "D";
  level: number;
  level_floor: number;
  level_next: number;
  flags: number;
}

/** Inputs of the weekly score (one person, one week). */
export interface ScoreInput {
  segment: string;
  brush: number;
  floss: number;
  sugar: number;
  stain: number;
  late: number;
  water: number;
  months: number;
  watch: number;
  treat: number;
  missing: number;
  xp: number;
}

export interface QuestView {
  id: string;
  weekly: boolean;
  xp: number;
  done: boolean;
}

export interface FindingView {
  fdi: number;
  state: string;
  source_label: string;
  note: I18n;
  recorded_by: string;
  months_ago: number;
  mapping: { predicate: string; confidence: number; registry_version: string };
}

export interface ChartView {
  counts: Record<string, number>;
  teeth_total: number;
  findings: FindingView[];
}

export interface CycleModule {
  day: number;
  length: number;
  phase: string;
}

export interface AlignerModule {
  tray: number;
  total: number;
  wear_today_h: number;
  target_h: number;
  next_change_in_days: number;
  progress_pct: number;
}

export interface CarePlanModule {
  id: string;
  service: string;
  steps_done: number;
  steps_total: number;
  note: I18n;
  next_date: string | null;
}

export interface ProsthesisModule {
  label: I18n;
  teeth: number[];
}

export interface MembershipModule {
  points: number;
  tier: string;
  next_tier: string | null;
  to_next: number;
}

export interface ShadeModule {
  history: string[];
  current: string;
  gain: number;
  smile_age: {
    estimate: number;
    age: number;
    value_status: "simulated";
    tier: "exploratory";
  };
}

/** Optional modules, keyed by the registry's `module` code ids. */
export interface Modules {
  cycle?: CycleModule;
  aligner?: AlignerModule;
  care_plan?: CarePlanModule[];
  prosthesis?: ProsthesisModule[];
  membership?: MembershipModule;
  shade?: ShadeModule;
}

export interface AlmanacView {
  solar: string;
  weekday: number;
  day: number;
  month: number;
  lunar_year: string;
  zodiac: string;
  lunar_month: string;
  lunar_day: string;
  solar_term: string;
  term_day: number;
  yi: string[];
  ji: string[];
}

export interface AppointmentView {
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
  days_to: number;
}

export interface FamilyMemberView {
  id: string;
  name: I18n;
  initial: string;
  kinship: string;
  segment: string;
  theme: string;
  total: number;
}

export interface MessageView {
  id: string;
  from: string;
  to: string;
  kind: string;
  seconds?: number;
  text: I18n;
  minutes_ago: number;
}

export interface PersonView {
  id: string;
  name: I18n;
  initial: string;
  age: number;
  sex: string;
  kinship: string;
  segment: string;
  dentition: string;
  months_since_checkup: number;
  theme: string;
  theme_chosen_by: string | null;
  theme_from: string | null;
}

export interface View {
  today: string;
  registry_version: string;
  person: PersonView;
  score: Score;
  flags: string[];
  xp: number;
  streak: number;
  pet_stage: string | null;
  bugs: number;
  habits: Record<string, number>;
  quests: QuestView[];
  chart: ChartView;
  modules: Modules;
  almanac: AlmanacView;
  appointments: AppointmentView[];
  badges: string[];
  family: FamilyMemberView[];
  messages: MessageView[];
  can_book_for: string[];
  /** Care lines, general health and the overall score. */
  health: HealthView;
}

export interface Slot {
  time: string;
  free: boolean;
  lunch: boolean;
}

export interface Catalog {
  account: { id: string; name: I18n; holder: string };
  clinics: Clinic[];
  doctors: Doctor[];
  doctor_services: Record<string, string[]>;
}

/** What the UI talks to: the in-page store or the server. */
export interface Api {
  readonly mode: "local" | "server";
  call<T>(op: OpName, args: Record<string, unknown>): Promise<OpResult<T>>;
  reset(): Promise<void>;
}
