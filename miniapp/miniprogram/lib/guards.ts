// Runtime shape checks for API responses. Small on purpose: a response that
// does not match is a contract break, reported with the path that failed.

type Shape =
  | "string"
  | "number"
  | "boolean"
  | "any"
  | { enum: readonly string[] }
  | { nullable: Shape }
  | { optional: Shape }
  | { array: Shape }
  | { record: Shape }
  | { [key: string]: Shape }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)

export class ContractError extends Error {}

export function check(value: unknown, shape: Shape, path = "$"): void {
  const fail = (want: string): never => {
    throw new ContractError(`${path}: expected ${want}, got ${JSON.stringify(value)?.slice(0, 80)}`)
  }
  if (shape === "any") return
  if (shape === "string" || shape === "number" || shape === "boolean") {
    if (typeof value !== shape) fail(shape)
    return
  }
  if ("enum" in shape && Array.isArray(shape.enum)) {
    if (typeof value !== "string" || !shape.enum.includes(value)) fail(`one of ${shape.enum.join("|")}`)
    return
  }
  if ("nullable" in shape && Object.keys(shape).length === 1) {
    if (value !== null) check(value, shape.nullable as Shape, path)
    return
  }
  if ("optional" in shape && Object.keys(shape).length === 1) {
    if (value !== undefined) check(value, shape.optional as Shape, path)
    return
  }
  if ("array" in shape && Object.keys(shape).length === 1) {
    if (!Array.isArray(value)) fail("array")
    ;(value as unknown[]).forEach((v, i) => check(v, shape.array as Shape, `${path}[${i}]`))
    return
  }
  if ("record" in shape && Object.keys(shape).length === 1) {
    if (!isObj(value)) fail("object")
    for (const [k, v] of Object.entries(value as object)) check(v, shape.record as Shape, `${path}.${k}`)
    return
  }
  if (!isObj(value)) fail("object")
  const obj = value as Record<string, unknown>
  const fields = shape as Record<string, Shape>
  for (const [k, s] of Object.entries(fields)) check(obj[k], s, `${path}.${k}`)
  for (const k of Object.keys(obj)) if (!(k in fields)) throw new ContractError(`${path}.${k}: field not in the TS contract`)
}

const I18N: Shape = { record: "string" }
const ORG_KIND = { enum: ["hospital", "clinic", "school", "company"] } as const
const THEME = { enum: ["companion", "atelier", "bloom", "almanac"] } as const
const CARE_LINE = { enum: ["dental", "general", "oncology_epro"] } as const
const RELATION = { enum: ["self", "child", "parent", "spouse", "other"] } as const
const SEX = { enum: ["", "female", "male"] } as const
const CHANNEL = { enum: ["qr", "card"] } as const

const FIELD: Shape = {
  key: "string",
  label: I18N,
  kind: { enum: ["text", "select", "date", "phone", "bool"] },
  required: "boolean",
  options: { optional: { array: { value: "string", label: I18N } } },
}

export const S = {
  templates: {
    version: "string",
    org_kinds: { array: { id: ORG_KIND, names: I18N } },
    profile_fields: { array: FIELD },
    templates: {
      array: {
        code: "string", names: I18N, care_line: CARE_LINE, org_kinds: { array: ORG_KIND },
        department_hint: I18N, staff_roles: { array: "string" }, intake: { array: FIELD },
      },
    },
  },
  person: { id: "string", relation: RELATION, name: "string", sex: SEX, birth_date: "string", phone: "string" },
  brief: { id: "string", relation: RELATION, name: "string", sex: SEX, birth_date: "string", phone_masked: "string" },
  account: { id: "string", display_name: "string", theme: THEME },
  org: { id: "string", kind: ORG_KIND, name: "string", city: "string" },
  practitioner: { id: "string", name: "string", title: "string", specialty: "string", department: { nullable: "string" }, role: "string" },
  record: {
    id: "string", record_no: "string", status: { enum: ["active", "closed"] }, project_id: "string",
    person_id: "string", primary_practitioner_id: { nullable: "string" }, created_at: "string",
  },
} satisfies Record<string, Shape>

const PROJECT: Shape = {
  id: "string", name: "string", status: { enum: ["active", "paused", "closed"] }, template_code: "string",
  template_name: "string", care_line: CARE_LINE, org: S.org, department: { nullable: { id: "string", name: "string" } },
}

const REQUEST: Shape = {
  id: "string", status: { enum: ["pending", "approved", "rejected", "withdrawn"] }, project: PROJECT, person: S.brief,
  intake: { record: "string" }, inviter_name: "string", channel: CHANNEL, note: "string", created_at: "string",
  decided_at: { nullable: "string" }, record: { nullable: S.record },
}

const ME: Shape = {
  account: S.account, self_person: S.person, persons: { array: S.person },
  roles: {
    array: {
      scope_kind: { enum: ["org", "project"] }, scope_id: "string", role: { enum: ["org_admin", "project_admin", "staff"] },
      org_id: "string", org_name: "string", project_name: { nullable: "string" },
    },
  },
  profile_complete: "boolean", missing_fields: { array: "string" },
}

const READING: Shape = { code: "string", name: "string", unit: "string", value: "number", at: "string", status: { enum: ["in_range", "low", "high", "unrated"] } }

export const SHAPES = {
  templates: S.templates as Shape,
  session: { token: "string", expires_at: "string", me: ME } as Shape,
  me: ME,
  account: S.account as Shape,
  person: S.person as Shape,
  reading: READING,
  request: REQUEST,
  requests: { array: REQUEST } as Shape,
  directory: { org: S.org, departments: { array: { id: "string", name: "string" } }, projects: { array: { project: PROJECT, care_team: { array: S.practitioner } } } } as Shape,
  invitation: {
    id: "string", token: "string", channel: CHANNEL, expires_at: "string", max_uses: { nullable: "number" },
    share: { path: "string", scene: "string", title: "string", subtitle: "string" },
  } as Shape,
  preview: {
    channel: CHANNEL, valid: "boolean", reason: { nullable: "string" }, project: PROJECT, inviter_name: "string",
    practitioner: { nullable: S.practitioner }, invitee_name: "string", profile_fields: { array: FIELD }, intake: { array: FIELD },
    mine: { nullable: { array: { person_id: "string", person_name: "string", request: { nullable: REQUEST }, record: { nullable: S.record } } } },
  } as Shape,
  home: {
    person: S.person, persons: { array: S.brief }, theme: THEME, profile_complete: "boolean",
    status: { level: { enum: ["good", "watch", "unknown"] }, headline: "string", readings: { array: READING } },
    care: { array: { record: S.record, project: PROJECT, care_team: { array: S.practitioner } } },
    pending: { array: REQUEST }, is_staff: "boolean",
  } as Shape,
  managed: {
    array: {
      project: PROJECT, my_role: { enum: ["org_admin", "project_admin", "staff"] }, can_approve: "boolean",
      can_invite_qr: "boolean", pending_count: "number", care_team: { array: S.practitioner },
    },
  } as Shape,
  ok: { ok: "boolean" } as Shape,
  health: "any" as Shape,
  error: { error: { code: "string", message: "string" } } as Shape,
}

export type ShapeName = keyof typeof SHAPES
