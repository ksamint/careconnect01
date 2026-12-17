// Fill a development server (AUTH_DEV=1, after `seed-demo`) with invented patients, through
// the public API only: invitation → profile → intake → admin approves (建档).
//
//   node --experimental-strip-types scripts/demo.ts http://127.0.0.1:8790
//
// Every name here is made up. Never point this at a production server.

const base = (process.argv[2] ?? "http://127.0.0.1:8790").replace(/\/$/, "")

async function call<T>(method: string, path: string, token: string | null, body?: unknown): Promise<T> {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const json = (await res.json()) as { data?: T; error?: { code: string; message: string } }
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${json.error?.code} ${json.error?.message}`)
  return json.data as T
}

const login = async (code: string) => (await call<{ token: string }>("POST", "/auth/dev", null, { code })).token
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)

async function signUp(opts: {
  staff: string; admin: string | null; project: string; patient: string; inviteeName: string;
  profile: { name: string; sex: "female" | "male"; birth_date: string; phone: string }; intake: Record<string, string>
}): Promise<{ patient: string; record: string | null }> {
  const staff = await login(opts.staff)
  const card = await call<{ token: string }>("POST", `/projects/${opts.project}/invitations`, staff, { channel: "card", invitee_name: opts.inviteeName })
  const patient = await login(opts.patient)
  await call("PUT", "/me/profile", patient, opts.profile)
  const req = await call<{ id: string }>("POST", `/invite/${card.token}/accept`, patient, { intake: opts.intake })
  if (!opts.admin) return { patient, record: null }
  const done = await call<{ record: { id: string; record_no: string } }>("POST", `/requests/${req.id}/approve`, await login(opts.admin), {})
  console.log(`建档 ${opts.profile.name} → ${done.record.record_no}`)
  return { patient, record: done.record.id }
}

const zhao = { name: "赵晴", sex: "female" as const, birth_date: "1991-04-12", phone: "13600001234" }

// 朝阳医院本院 · 生殖医学中心 · IVF
const ivf = await signUp({
  staff: "doctor_he", admin: "admin_cy", project: "prj_cy_ivf", patient: "zhao_demo", inviteeName: "赵女士", profile: zhao,
  intake: { partner_name: "孙磊", partner_phone: "13600005678", years_trying: "2to5", referral_reason: "tubal", prior_cycles: "0", last_period: day(-12), documents: "true", consent: "true" },
})
// The same person at 冠美口腔 — one home, two care teams.
await signUp({
  staff: "doctor_lin", admin: "admin_gm", project: "prj_gm_dental", patient: "zhao_demo", inviteeName: "赵晴", profile: zhao,
  intake: { chief_concern: "checkup", allergies: "" },
})
for (const [code, value] of [["bp_sys", 132], ["bp_dia", 84], ["heart_rate", 72], ["weight", 56], ["sleep", 6.5]] as const) {
  const me = await call<{ self_person: { id: string } }>("GET", "/me", ivf.patient)
  await call("POST", `/persons/${me.self_person.id}/observations`, ivf.patient, { code, value })
}

// 朝阳医院常营院区 · 肿瘤内科 · 化疗随访: infusion 3 days ago, so T1 is due today.
const onc = await signUp({
  staff: "nurse_xu", admin: "admin_cyy", project: "prj_cyy_epro", patient: "chen_demo", inviteeName: "陈阿姨",
  profile: { name: "陈梅", sex: "female", birth_date: "1968-03-09", phone: "13900001111" },
  intake: { diagnosis: "乳腺癌", treatment_start: day(-3), consent: "true" },
})
const nurse = await login("nurse_xu")
await call("PUT", `/epro/records/${onc.record}/crf`, nurse, { cycles: [{ cycle_no: 1, infusion_date: day(-3) }] })
const ins = await call<{ items: { id: string }[] }>("GET", "/epro/instrument", null)
const responses = Object.fromEntries(ins.items.map(i => [i.id, i.id === "s1" ? 7 : i.id === "s4" ? 5 : 2]))
const sub = await call<{ submission: { alert: string } }>("POST", `/epro/records/${onc.record}/submissions`, onc.patient, {
  cycle_no: 1, visit_label: "T1", responses, completed_at: new Date().toISOString(), client_id: "demo-chen-t1",
})
console.log(`陈梅 T1 提交 → 预警 ${sub.submission.alert}`)

// A request still waiting for 冠美口腔's admin.
await signUp({
  staff: "doctor_lin", admin: null, project: "prj_gm_dental", patient: "wang_demo", inviteeName: "王先生",
  profile: { name: "王建国", sex: "male", birth_date: "1958-09-30", phone: "13700002222" },
  intake: { chief_concern: "pain", allergies: "青霉素" },
})
console.log("王建国 → 等待冠美口腔确认建档")

export {}
