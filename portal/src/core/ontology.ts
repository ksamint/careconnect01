// Typed access to the generated ontology registry and its seed data.
// The registry is the single source of truth for code lists (domains),
// tunable parameters and demo seed records; UI and backend both read it.
import ontologyJson from "../../ontology/smilequest.json" with { type: "json" };
import healthJson from "../../ontology/health.json" with { type: "json" };

export type Lang = "zh" | "en";
export type I18n = Record<Lang, string>;

export interface Code {
  id: string;
  names: I18n;
  definition?: string;
  order?: number;
  attrs?: Record<string, unknown>;
  ext?: Record<string, string>;
}

export interface Domain {
  id: string;
  names?: I18n;
  definition?: string;
  codes: Code[];
}

export interface Parameter {
  id: string;
  names?: I18n;
  value: unknown;
}

export interface Registry {
  id: string;
  version: string;
  languages: Lang[];
  domains: Domain[];
  parameters: Parameter[];
  [key: string]: unknown;
}

// ---- seed records -------------------------------------------------------

export interface SeedPerson {
  id: string;
  name: I18n;
  initial: string;
  birth_year: number;
  sex: string;
  kinship: string;
  segment: string;
  dentition: string;
  months_since_checkup: number;
  xp: number;
  streak_base: number;
  bugs: number;
  habits: Record<string, number>;
  shades: string[];
}

export interface SeedThemePreference {
  person: string;
  theme: string;
  chosen_by: string;
  from_offset_days: number;
}

export interface SeedPermission {
  grantor: string;
  grantee: string;
  scopes: string[];
}

export interface Clinic {
  id: string;
  name: I18n;
  note: I18n;
  [key: string]: unknown;
}

export interface Doctor {
  id: string;
  name: I18n;
  field: I18n;
  sex: string;
  years: number;
  clinics: string[];
  [key: string]: unknown;
}

export interface FindingMapping {
  source_label: string;
  code: string;
  registry_version: string;
  predicate: string;
  confidence: number;
  outcome: string;
}

export interface SeedFinding {
  person: string;
  fdi: number;
  source_label: string;
  note: I18n;
  recorded_by: string;
  months_ago: number;
  state: string;
  mapping: FindingMapping;
}

export interface SeedCarePlan {
  id: string;
  person: string;
  service: string;
  steps_total: number;
  steps_done: number;
  note: I18n;
}

export interface SeedAligner {
  person: string;
  tray: number;
  total: number;
  change_every_days: number;
  next_change_in_days: number;
  wear_today_h: number;
}

export interface SeedCycle {
  person: string;
  consent: boolean;
  start_offset_days: number;
  length: number;
}

export interface SeedProsthesis {
  person: string;
  label: I18n;
  teeth: number[];
}

export interface SeedMembership {
  person: string;
  points: number;
}

export interface SeedMessage {
  id: string;
  from: string;
  to: string;
  kind: string;
  seconds?: number;
  text: I18n;
  minutes_ago: number;
}

export interface SeedAppointment {
  id: string;
  person: string;
  booked_by: string;
  accompanied_by: string | null;
  service: string;
  clinic: string;
  doctor: string;
  day_offset: number;
  time: string;
  status: string;
}

export interface Seed {
  account: { id: string; name: I18n; holder: string };
  people: SeedPerson[];
  theme_preferences: SeedThemePreference[];
  permissions: SeedPermission[];
  clinics: Clinic[];
  doctors: Doctor[];
  doctor_services: Record<string, string[]>;
  findings: SeedFinding[];
  care_plans: SeedCarePlan[];
  aligners: SeedAligner[];
  cycles: SeedCycle[];
  prostheses: SeedProsthesis[];
  memberships: SeedMembership[];
  messages: SeedMessage[];
  appointments: SeedAppointment[];
}

export interface OntologyFile {
  generated_by: string;
  registry: Registry;
  seed: Seed;
  mapping: unknown;
}

// ---- generic health overlay (ontology/health.json) -------------------------

export interface Enrollment {
  person: string;
  line: string;
  since_offset_days: number;
}

export interface SeedBodyFinding {
  person: string;
  site: string;
  state: string;
  source_label: string;
  note: I18n;
  recorded_by: string;
  months_ago: number;
}

export interface SeedVitalSeries {
  person: string;
  vital: string;
  /** Daily readings, oldest first; the last one is today. */
  values: number[];
}

export interface SeedMedication {
  id: string;
  person: string;
  name: I18n;
  dose: I18n;
  slot: string;
  taken_streak: number;
}

export interface HealthSeed {
  clinics: Clinic[];
  doctors: Doctor[];
  doctor_services: Record<string, string[]>;
  enrollments: Enrollment[];
  body_findings: SeedBodyFinding[];
  vitals: SeedVitalSeries[];
  medications: SeedMedication[];
}

export interface DomainPatch {
  domain: string;
  add_codes: Code[];
}

export interface CodePatch {
  domain: string;
  id: string;
  attrs: Record<string, unknown>;
}

export interface HealthOverlay {
  generated_by: string;
  registry: {
    id: string;
    version: string;
    extends: string;
    domains: Domain[];
    domain_patches: DomainPatch[];
    code_patches: CodePatch[];
    parameters: Parameter[];
    [key: string]: unknown;
  };
  seed: HealthSeed;
}

export const ontology = ontologyJson as unknown as OntologyFile;
export const healthOverlay = healthJson as unknown as HealthOverlay;
export const healthSeed: HealthSeed = healthOverlay.seed;

/**
 * The portal registry: the dental registry with the health overlay merged in
 * — new domains and parameters appended, codes added to existing domains,
 * attributes of existing codes patched. Inputs are never mutated.
 */
function mergeRegistry(base: Registry, overlay: HealthOverlay["registry"]): Registry {
  const domains = base.domains.map((d) => ({ ...d, codes: d.codes.map((c) => ({ ...c })) }));
  for (const p of overlay.domain_patches) {
    const d = domains.find((x) => x.id === p.domain);
    if (!d) throw new Error(`patch for unknown domain ${p.domain}`);
    for (const c of p.add_codes) {
      if (d.codes.some((x) => x.id === c.id)) throw new Error(`duplicate code ${p.domain}.${c.id}`);
      d.codes.push(c);
    }
  }
  for (const p of overlay.code_patches) {
    const c = domains.find((x) => x.id === p.domain)?.codes.find((x) => x.id === p.id);
    if (!c) throw new Error(`patch for unknown code ${p.domain}.${p.id}`);
    c.attrs = { ...c.attrs, ...p.attrs };
  }
  for (const d of overlay.domains) {
    if (domains.some((x) => x.id === d.id)) throw new Error(`duplicate domain ${d.id}`);
    domains.push(d);
  }
  return {
    ...base,
    id: "careconnect",
    version: `${base.version}+health.${overlay.version}`,
    domains,
    parameters: [...base.parameters, ...overlay.parameters],
    cqs: [...(base.cqs as unknown[]), ...((overlay.cqs as unknown[] | undefined) ?? [])],
    classes: [...(base.classes as unknown[]), ...((overlay.classes as unknown[] | undefined) ?? [])],
    relations: [...(base.relations as unknown[]), ...((overlay.relations as unknown[] | undefined) ?? [])],
    rules: [...(base.rules as unknown[]), ...((overlay.rules as unknown[] | undefined) ?? [])],
  };
}

export const registry: Registry = mergeRegistry(ontology.registry, healthOverlay.registry);

/** Dental seed plus the overlay's clinics, doctors and doctor services. */
export const seed: Seed = {
  ...ontology.seed,
  clinics: [...ontology.seed.clinics, ...healthSeed.clinics],
  doctors: [...ontology.seed.doctors, ...healthSeed.doctors],
  doctor_services: { ...ontology.seed.doctor_services, ...healthSeed.doctor_services },
};

/** All codes of a domain (code list), in registry order. */
export function codes(domain: string): Code[] {
  const d = registry.domains.find((x) => x.id === domain);
  if (!d) throw new Error(`domain ${domain} not in registry`);
  return d.codes;
}

/** One code of a domain; throws when it is not registered. */
export function code(domain: string, id: string): Code {
  const c = codes(domain).find((x) => x.id === id);
  if (!c) throw new Error(`${domain}.${id} not in registry`);
  return c;
}

/** A parameter value; the caller states the expected shape. */
export function param<T>(id: string): T {
  const p = registry.parameters.find((x) => x.id === id);
  if (!p) throw new Error(`parameter ${id} not in registry`);
  return p.value as T;
}

/** Display name of a code. */
export const codeName = (domain: string, id: string, lang: Lang = "zh"): string =>
  code(domain, id).names[lang];

/** One attribute of a code, or undefined. */
export function codeAttr<T>(domain: string, id: string, attr: string): T | undefined {
  return code(domain, id).attrs?.[attr] as T | undefined;
}

/** Attribute of a code with a type the caller asserts (no runtime check). */
export const attr = <T>(c: Code, key: string): T | undefined => c.attrs?.[key] as T | undefined;
