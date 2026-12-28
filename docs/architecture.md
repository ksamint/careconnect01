# CareConnect architecture: orgs, projects, templates and onboarding

Status: v0.1, 2026-12-16. This covers the Rust API (`api/`), the WeChat
mini-program (`miniapp/`) and the template catalog (`ontology/templates.json`).
It also reviews the earlier CareConnect code and says what moves to Rust or TypeScript.

## 1. Model

```
Org (hospital | clinic | school | company)
 ├─ enables ProjectTemplates that fit its kind      (org_templates)
 ├─ Department 科室                                  (departments)
 │   └─ Project = one template run by one department (projects)
 │        ├─ care team: Practitioners with a role    (project_practitioners)
 │        ├─ Invitations: QR poster or chat card      (invitations)
 │        ├─ EnrollmentRequests (pending → approved)  (enrollment_requests)
 │        └─ PatientRecords 建档, one per person      (patient_records)
 └─ Memberships: org_admin | project_admin | staff   (memberships)

Account (WeChat sign-in; openid stored only as a hash)
 └─ Persons: exactly one `self`, plus family (child, parent, spouse, other)
      └─ Observations (self-reported vitals)
```

**Template.** This is the reusable part, defined in `ontology/templates.json`:
- its name and care line (`dental`, `general`, `oncology_epro`);
- the org kinds it fits;
- a department hint;
- staff roles;
- the **intake fields** that 建档 collects.

| Template | Care line | Org kinds |
|---|---|---|
| `dental` | dental | hospital, clinic, school |
| `general` | general | hospital, clinic |
| `oncology_epro` | oncology_epro | hospital |
| `school_health` | general | school |
| `workplace_health` | general | company |

The demo seed has three orgs: 朝阳医院本院 enables `ivf` and runs "试管婴儿全程随访" in 生殖医学中心; 朝阳医院常营院区 enables `oncology_epro` and runs "化疗随访 C-194" in 肿瘤内科; 冠美口腔 enables `dental` and runs "口腔健康管理" (综合口腔) and "儿童口腔窝沟封闭" (儿童口腔). A school enables `school_health` and `dental` for screening.

**Project.** A project is one template run by one department of one org, with its own care team of one or more doctors, nurses, hygienists or coordinators. This is what the user sees as "the doctors of this 科室 at this hospital".

**Patient record (建档).** A record exists only after an org or project admin approves a request. It gets a readable number `ORG-DEPT-YYYY-NNNN` (for example `GM-KQ-2026-0001`). The approver can also assign the responsible doctor (责任医生); otherwise the doctor who sent the invitation is used. Records are never deleted: a database trigger refuses it.

## 2. Onboarding flows

### A. Colleague shares an invitation card

1. A doctor or nurse who is `staff` on the project opens the mini-program and goes to 医护工作台.
2. They pick the project and tap 生成邀请卡. The API call is `POST /projects/{id}/invitations {channel: "card"}`.
3. The card is single-use, valid for 7 days, and names the inviter as the doctor.
4. 发送给患者 is a `button open-type="share"`. `onShareAppMessage` returns the card's title and `path: /pages/invite/invite?t=<token>`.
5. The recipient taps the card in WeChat and lands on the invitation page, which runs **flow C**.

### B. QR poster (二维码海报)

1. An org or project admin creates `{channel: "qr"}`. The invitation is multi-use and valid for 90 days.
2. 生成小程序码 calls `POST /invite/{token}/qrcode`. The server calls WeChat `wxacode.getUnlimited` with `scene=t=<token>` and `page=pages/invite/invite`, then returns the image to save and print.
3. A visitor scans the code with WeChat and the mini-program opens with `scene`; `inviteToken()` decodes it. Scanning inside the app (首页 › 扫码加入) works too.

### C. Accept, confirm, record

1. On sign-in, `wx.login` gives a code. `POST /auth/wechat` turns it into a session, and the first sign-in creates the account and an empty `self` person.
2. The invitation page shows the org, department, project, inviter and doctor. If the invitation is invalid, it says why: 已撤回, 已过期, 已被使用 or 项目暂停受理.
3. The person chooses who to enrol: themselves or a family member.
4. They fill in any missing profile fields (name, sex, birth date, mobile) and the template's intake.
5. Submitting calls `POST /invite/{token}/accept`, which creates a `pending` request. Submitting twice returns the same pending request. A single-use card is used up at this point.
6. An admin opens 建档审核 and approves, optionally choosing the responsible doctor. That creates the patient record (建档). Rejecting needs a reason the applicant will see.
7. Home now shows the project and its care team.

**Who may do what** (checked on the server for every call):

| Action | org_admin | project_admin | staff | patient |
|---|---|---|---|---|
| Card invitation for the project | ✓ | ✓ | ✓ | — |
| QR poster and its image | ✓ | ✓ | image of an existing poster only | — |
| Approve or reject 建档 | ✓ (whole org) | ✓ (own project) | — | — |
| Accept an invitation, withdraw own request | ✓ | ✓ | ✓ | ✓ |
| Read or write a person | owner account only | | | |

## 3. Home: self first

The mini-program opens on `pages/home/home`. `GET /home` returns it in this order:

1. **The person's own health status.** This is the latest reading of each vital, checked against the target ranges in `portal/ontology/health.json`, the same file the portal uses. The level is `good`, `watch` or `unknown`, with a one-line headline such as "1 项需要关注：收缩压偏高". 记一笔 logs a reading.
2. **Care.** One card per patient record: the project, the org and department, and the **care team**, with the responsible doctor first and marked 责任医生. Tapping a card opens the full team.
3. **Pending requests** that are waiting for confirmation.
4. Family members appear as a switcher, and every view can be shown for one of them.

The page is styled with the account's theme. The four persona themes reuse the portal's palettes: `companion` (children), `atelier`, `bloom`, and `almanac` (seniors, larger type). The theme can be changed in 我的资料.

## 4. Components and languages

| Component | Path | Language | Notes |
|---|---|---|---|
| API server: orgs, templates, invitations, 建档, home | `api/` | **Rust** (axum 0.8, rusqlite, SQLite WAL) | One binary: `serve`, `seed-demo`, `grant`, `set-password`, `backup` |
| Web sign-in | `api/src/webauth.rs` | **Rust** | Scan-to-sign-in tickets; staff passwords; see §8 |
| 科室工作台 (department workspace) | `api/src/clinic.rs`; `web/src/clinic.ts`; `miniapp/miniprogram/lib/clinic.ts` | **Rust** + **TypeScript** | Daily report, appointments, patient records, doctor content, recall, growth; see §9 |
| Web portal (users and admins) | `web/` | **TypeScript (strict)**, Vite, no framework | Served by the API from `WEB_DIR` on the same origin; shares `miniapp/miniprogram/lib/{types,guards,view,epro}.ts` |
| Template catalog | `ontology/templates.json` | JSON data | Compiled into the server; read by the TS clients |
| WeChat mini-program | `miniapp/` | **TypeScript (strict)**, native WXML/WXSS | Compiled by the developer tools' TypeScript plugin; no `.js` in the source |
| API contract | `api/src/model.rs` ↔ `miniapp/miniprogram/lib/types.ts` + `guards.ts` | Rust / TS | The golden file `api/tests/golden/flow.json` is replayed by the TS test |
| Health portal (H5 / web-view) | `portal/` | **TypeScript (strict)**, Vite | Next: read `/api/v1/home` instead of the in-page demo store |
| Oncology ePRO (症状记录) | `api/src/epro.rs`; `miniapp/miniprogram/pages/{epro,cohort,participant}` | **Rust** + **TypeScript** | Port of `server/*.mjs` and the H5 `/patient/assessment` page; see §6 |
| Instrument | `ontology/instruments/mdasi_c.json` | JSON data | 19 items, T0/T1/T2 windows, alert rule v1, checklist, CRF keys; served by `GET /epro/instrument` |
| Oncology ePRO H5 (old) | `h5/` | **TypeScript** (React) | Superseded for patients by the mini-program page; kept until the study team signs off |
| ePRO study server (old) | branch `admin-hide-patients`, `server/*.mjs` | JavaScript | Ported; do not merge that branch's server |
| Deploy and backup | `scripts/` | shell for now | `careconnect-api backup` replaces the `VACUUM INTO` step |

**Secrets.** `WECHAT_APP_SECRET` comes from the secret manager into the process environment at start-up. It is never stored in the repository, a config file or the database.

**Dev sign-in.** `AUTH_DEV=1` enables `POST /auth/dev`. It is for local development and tests only, and the server logs a warning when it is on.

## 5. Review of the earlier CareConnect code

**`ksasa01` (formerly `ksacloudf01` / `cfker01`).** This is the operations console and catalog Worker, not CareConnect itself. Its asset map lists the old CareConnect as `opcglobal/cyyycancare01`, which is this repository (`h5/`). It holds no CareConnect business code, so nothing there needs rewriting for this work.

**`wxapp-vcare01`.** This is a native mini-program in **JavaScript** for VANAHOM's "VCare" learning product (courses, assignments, org invitation codes). It uses a different AppID and backend (`minisum-platform01`). It is not the CareConnect patient app, so CareConnect gets its own TypeScript mini-program in `miniapp/`. Its useful patterns were kept:
- the `{data}` envelope;
- bearer sessions;
- `wx.login` code exchange;
- refusing a demo configuration in release builds.

If VCare is meant to host CareConnect too, convert it to TypeScript before merging the two (policy: no new JavaScript).

**`h5/` on `main`.** This is the oncology ePRO app for study C-194, written in TypeScript and React, so the language is fine. Findings:
- `src/auth/localProvider.ts` ships demo accounts with a shared password inside the client bundle. It is demo-only, but it must not reach a real deployment. The unmerged `admin-hide-patients` branch replaces it with server sign-in.
- `npm ci` fails on `main` because the lockfile is out of date (`@emnapi/core`). This predates this work.

**`server/*.mjs` on `admin-hide-patients` (unmerged, by another author).** This is a node:sqlite server in **JavaScript**, about 1,400 lines, so it is out of policy. What it does well, and what the Rust API keeps:
- append-only audit with database triggers;
- immutable submissions and revisions;
- scrypt password hashes;
- login lockout and registration rate limits;
- JSON-only writes;
- `VACUUM INTO` backups.

It is now ported into Rust as the `oncology_epro` template module (§6). The patient side joins through the same invitation and 建档 flow as every other template, rather than the separate self-registration endpoint.

## 6. Oncology ePRO: the old 肿瘤每日记录 page

**Where the old page is.** The patient symptom self-report of study C-194 is the H5 route `/patient/assessment`:
- On `main` it is `h5/src/pages/patient/Assessment.tsx`, a mock reached from the home page's 今日待办, with `AssessmentSuccess.tsx` after submit.
- The working study version is on the unmerged branch `admin-hide-patients`. It uses the same route with `h5/src/components/study/SurveyRunner.tsx` and `h5/src/study/{instrument,logic}.ts`, backed by `server/study.mjs`.

It is not literally daily. Patients rate 19 items for the past 24 hours, on 0–10, at three visits of each chemotherapy cycle:

| Visit | When | Window |
|---|---|---|
| T0 | the day before infusion | day −1 to day 0 |
| T1 | day 3 | days 2–4 |
| T2 | day 8 | days 7–9 |

**Rewrite.**

| Old | New |
|---|---|
| `server/study.mjs` ops (`submit`, `revise`, `verify`, `contact`, `markMissed`, `alertAction`, `updateParticipant`, `hideParticipant`, `updateConfig`, `checklist`, `setRealEnrollment`, drafts) | `api/src/epro.rs`, REST under `/api/v1/epro` (see `api/README.md`) |
| `h5/src/study/instrument.ts`, `logic.ts` | `ontology/instruments/mdasi_c.json` + the same rules in Rust (scoring, alerts, visit status) |
| `SurveyRunner.tsx` (one item per screen, 0–10, skip, review, calm colour, autosaved draft) | `miniapp/…/pages/epro` |
| Staff dashboard participant list and detail | `miniapp/…/pages/cohort`, `pages/participant` |
| `enroll` + patient self-registration | approval (建档) in an `oncology_epro` project enrols the participant |
| password re-entry for revise and study configuration | a six-digit staff **signature PIN** (PBKDF2, five wrong tries lock it for 15 minutes) |
| `research` portal | membership role `researcher`: cohort and export with study codes only, no writes |

**Rules kept.**
- 0 is an answer and `null` is a skipped item.
- Domain means need every item in the domain answered; there is no imputation.
- Alert rule v1: any symptom ≥7 is high, ≥4 is medium; interference items never alert.
- One submission per cycle and visit; a retry with the same `client_id` is idempotent.
- `completed_at` may be at most 10 minutes in the future.
- Submissions and revisions are immutable (database triggers). A revision needs a reason, keeps the original and voids verification. Double entry must be done by someone other than the person who entered or last edited.
- Hiding is admin-only, needs a reason, is reversible and is audited. A hidden participant drops out of every list and export.
- Withdrawal needs a reason and stops further entries.
- Real enrolment stays closed until the instrument is licensed and versioned, the consent version and ethics approval number are set and all 11 checklist items are ticked. Until then, approvals enrol `DEMO-nnn` participants and the patient sees a demo notice.
- Every submission stores the instrument version, language and alert-rule version in force.

**Changed on purpose.**
- Consent is a required yes in the `oncology_epro` intake. The consent version in force is stored on the participant.
- A family member can fill for a person the account looks after; it is recorded as `proxy`.
- Staff can enter only paper or phone forms; `electronic` is the patient's own channel.
- Unknown answer keys and unknown CRF fields are refused rather than ignored.

**Safety.** A high alert shows the patient a message to contact the responsible doctor or go to the emergency department. The diary says the record is for research follow-up and is not a diagnosis. Item labels are placeholders, not the licensed MDASI-C wording.

## 7. Not done yet

- **ePRO screens.** Revise, double-entry verify, signature PIN and hide are in the mini-program. Study settings, the go-live checklist, real enrolment and restoring a hidden participant are in the web console only.
- **Real organisations.** The demo seed names 朝阳医院本院, 朝阳医院常营院区 and 冠美口腔 with invented departments, staff and patients. Real departments, staff accounts and any live use need each organisation's agreement and data.
- **ePRO reminders.** Visit reminders (WeChat subscribe messages) are not sent yet.
- **Licensed wording.** The MDASI-C item wording needs the licence; until then real enrolment cannot be opened.
- **Old H5.** The old H5 patient page and the `admin-hide-patients` server are not deleted. Retire them once the study team accepts the mini-program.

- **Portal.** The portal (`portal/`) still runs its in-page demo backend. Next it should read `GET /api/v1/home` when the API is reachable, so the web-view and H5 show the same data as the mini-program.
- **Staff onboarding.** Staff accounts are granted with `careconnect-api grant <account> <org|project> <id> <role>` (role: org_admin, project_admin, staff or researcher). A staff invitation flow, where an admin invites a colleague by card, is the obvious next step.
- **WeChat setup.** WeChat sign-in and the mini-program code image need the real AppID and secret, and the API domain registered as a legal request domain in the mini-program console. The developer tools project uses `touristappid` until then.
- **Not covered by tests.** The WeChat calls (`jscode2session`, `getwxacodeunlimit`) are not exercised against WeChat in tests. Only the paths that refuse the call (unconfigured, forbidden, expired) are.
- **Deploy.** Nothing is deployed yet. There is no container for `api/`, and it binds to `127.0.0.1` by default.
- **Demo data.** Every person, phone number and reading in `seed-demo` and `web/scripts/demo.ts` is invented; only the three organisation names are real.

## 8. Web portal and sign-in

The web portal (`web/`) serves both patients and staff. After sign-in, everyone lands on **我的健康** (the same self-first home as the mini-program); people with an org or project role also get **机构工作台**.

**Scan to sign in (everyone).**

1. The browser calls `POST /auth/tickets` and gets `{id, secret, qr}`. It shows `qr` (`careconnect:login:<id>`) as a QR code and keeps `secret`.
2. The person scans it in the mini-program. The 网页登录 page calls `POST /auth/tickets/{id}/scan` and shows which browser asked (for example "Windows · Chrome") and when.
3. The person confirms (`/approve`) or refuses (`/deny`). Only the account that scanned may decide.
4. The browser polls `POST /auth/tickets/{id}/poll {secret}` and, once approved, receives a 12-hour session, exactly once.

A ticket lives two minutes. Only its secret's hash is stored. A ticket someone else sends is the known risk of QR sign-in: the confirmation page names the browser and says to refuse codes the person did not open themselves.

**Password (staff only).** `careconnect-api set-password <account_id> <username>` reads the password from stdin (never an argument, never printed) and stores a PBKDF2-SHA256 hash (210,000 rounds). Only accounts with a membership can have one. Five wrong passwords lock the username for 15 minutes; an unknown username costs the same hashing time. Staff change their own password from 账号 in the portal.

**Console.** Projects grouped by org; the 建档 queue with the template's intake labels, approve with a responsible doctor or reject with a reason; invitation cards and QR posters; care team. For oncology projects: the cohort (de-identified for researchers), participant view, and study settings with the checklist, PIN-signed changes and the real-enrolment switch.

**Same contract.** The portal imports the mini-program's types, guards and view models, and checks every response against the same shapes. `api/tests/golden/webauth.json` is replayed by the mini-program's contract test.

**Headers.** With `WEB_DIR` set the API adds a strict Content-Security-Policy, `nosniff` and `no-referrer`.

## 9. 科室工作台 (department workspace)

The workspace is for an invited hospital department or clinic team, not for a whole hospital. Everything is scoped to one project (项目单元) and needs a project role other than `researcher`. Web route: `#/admin/clinic/<project>/<tab>`; API: `/api/v1/clinic/*`; `clinic_*` tables (schema version 4; version 5 adds the `sched_*` tables in §10).

| Tab | What it does | Who signs |
|---|---|---|
| 今日日报 | Today's bookings, arrivals, new records, recall due, free chair time, yesterday's no-shows, 7-day arrivals; each item links to the tab that handles it | A preview is computed live; any staff member saves a draft; an org or project admin signs it, after which it cannot change |
| 预约 | Day view with one column per active resource (chair, room or device), the day's opening hours or closure, free gaps, status moves (签到 / 完成 / 爽约 / 取消); a resource or a doctor can't be booked twice at once | — |
| 日历与资源 | Month calendar with booked share per day, weekly opening hours, closures, resources, services and each doctor's hours (§10) | Only org and project admins change them; other staff can view |
| AI 补位 | Gaps of 60 minutes or more paired with patients whose recall is overdue **and** who agreed to recall reminders; staff confirm each booking | — |
| 患者档案 | Records with masked phone numbers, source channel, recall consent, last and next visit; one page per record with intake (labelled from the template), consents, recall plan and visit history | Consents are changed only by the patient (or the family member who manages the profile) |
| 医生 IP · 内容 | Drafts of a video script, article or post in the doctor's name, rule-based compliance checks (advertising words, outcome promises and before/after, patient images, unfinished parts), channels and date, enquiries attributed to the post | Only the named doctor signs, and only when every check passes |
| 私域复购 | Recall rules (e.g. cleaning every 180 days), who is due, who consented, queued messages, bookings after recall | Messages are queued, not sent: no WeCom, service-notice or SMS channel is connected yet |
| 增长管理 | Monthly funnel (曝光 → 咨询 → 预约 → 到诊 → 复购到诊) and per-channel table; impressions and enquiries entered by an admin from each platform's back office; bookings and arrivals from the department's own visits; an invitation card can be tagged with the platform it was shared on | Admins enter channel figures |

**Drafts say who wrote them.** Reports and content carry `generator: "template"`: deterministic text from the department's own data. A language-model drafter can replace it behind the same field; until then nothing claims to be written by a model, and nothing is final until a person signs.

**Times.** Appointment times are stored as Beijing wall-clock time (`YYYY-MM-DDTHH:MM`); audit and creation stamps stay in UTC.

**Demo.** `careconnect-api seed-demo` also loads ten invented patients, their visits, two recall rules, two pieces of content and this month's channel figures into 冠美口腔 · 综合口腔 (`prj_gm_dental`). Their logins start with `demo:`, which no sign-in path accepts, and their record numbers with `GM-KQ-DEMO-`.

**Templates added with it.** 中医调理 (`tcm`), 心理咨询 (`psychology`), 神经内科随访 (`neurology`) and 精神科随访 (`psychiatry`), with departments 中医科, 心理科, 神经内科 and 精神心理科 under 朝阳医院本院 in the demo directory. The two mental-health templates carry a `notice` that the mini-program shows before sign-up: where to get urgent help (12356 心理援助热线, 120, the nearest emergency department), because online enrolment is not an emergency service.


## 10. Generic scheduling: calendar, resources, services, appointments

Scheduling works the same for every template. A dental clinic has chairs, a psychology department has counselling rooms, an IVF centre has rooms and an ultrasound; all are **resources** of one project. Code: `api/src/schedule.rs` (Rust); clients `miniapp/miniprogram/lib/booking.ts`, `web/src/schedule.ts` (TypeScript). Schema version 5.

| Table | Holds |
|---|---|
| `sched_resources` | Chairs, rooms and devices per project (`chair` / `room` / `device`), with order and an active flag. Deactivating keeps existing appointments. |
| `sched_hours` | Weekly opening hours per project: up to 4 windows per weekday, no overlaps. No row for a day means closed. |
| `sched_closures` | Days off with a reason that patients see (holiday, maintenance). |
| `sched_practitioner_hours` | A doctor's own hours in a project. No rows means the doctor follows the project's hours. |
| `sched_services` | What can be booked: name, minutes (multiple of 5, 10–480), which kind of resource it uses (or none), and whether patients may book it themselves. |
| `clinic_appointments` | Gains `resource_id` and `service_id`. The old free-text `chair` column is kept for history. |

**Defaults per template.** The first read of a project creates its resources and services from the template: dental gets four chairs and six services (补牙 is staff-only); psychology three counselling rooms; TCM three consulting rooms; IVF two rooms and a B 超; neurology two rooms and an EEG; others two rooms. Version-4 projects keep their chairs and hours: the old `clinic_settings` row is converted once, and existing appointments are linked to resources and services by name.

**Clashes.** Booking is refused with `slot_taken` when the resource is already used, and with `practitioner_busy` when the doctor has another appointment at that time, **in any project**.

**Patient self-booking.** Only the owner of an active record can book (the account that owns the person, so a parent can book for a child). Rules: at least 2 hours ahead, at most 14 days ahead, at most 3 upcoming visits per record, only services marked patient-bookable, only on a 30-minute grid, within the project's and (if chosen) the doctor's hours, never on a closed day. When no doctor is chosen, the responsible doctor is assigned if free. Patients can cancel up to 2 hours before. Every booking and cancellation is audited (`appointment.book`, `appointment.cancel`).

| Route | Who |
|---|---|
| `GET /clinic/projects/{id}/schedule`, `GET …/calendar?month=` | project staff |
| `PUT …/schedule/hours`, `PUT …/schedule/closures`, `POST …/resources`, `PUT /clinic/resources/{id}`, `POST …/services`, `PUT /clinic/services/{id}`, `PUT …/practitioners/{pid}/hours` | org or project admin |
| `GET /booking/records/{id}`, `GET …/slots?service=&practitioner=&from=&days=`, `POST …/appointments`, `POST /booking/appointments/{id}/cancel` | the record's owner |

**Where people use it.** Admins: web 机构工作台 › 日历与资源 tab (`#/admin/clinic/<project>/schedule`). Patients: the mini-program 预约 page (from a care card on home) and the web page `#/book/<record>`. The next visit shows on home in both.

**Not yet.** No waiting list; no recurring appointments (for example a weekly counselling series); public holidays are entered as closures by hand.

## 11. Design B (掌心陪伴) in the mini-program

The mini-program uses the warm, smiling design chosen on the review canvas. 小暖 (`lib/mascot.ts`) is an SVG mascot whose face follows the person's state: happy, calm, caring, worried, wow, sleepy; and accessories per family member (glasses, cap, sprout) or purpose (shield on privacy, heart on celebrations). The breathing animation stops when the phone asks for reduced motion.

- **A theme per person.** `persons.theme` (empty = follow the account). Four warm themes (暖桃 `peach`, 童趣天蓝 `sky`, 大字蜂蜜 `honey` with larger type, 晨曦 `dawn`) plus the four earlier ones. New accounts start on 暖桃. Text contrast is tested: body text at least 7:1, secondary text and buttons at least 4.5:1.
- **Home.** Family members in their own colours; 小暖 with the person's status; a mood check-in kept on the phone only (low moods offer 联系医护, the worst adds 120 / 急诊); readings; 接下来 (due symptom checks, then visits); care cards with the next visit and 预约.
- **Pages added.** 预约 (`pages/booking`) and 隐私与授权 (`pages/privacy`): per department what the care team can and cannot see, the recall and research consents (research off by default).
- **Symptom record.** 小暖 reacts to each 0–10 score; a 7 or more says the nurse will be alerted. Submitting ends with a small celebration.

## 12. 就诊前提醒 (reminders before a visit)

Code: `api/src/reminders.rs` (Rust); the sender is `http::reminder_tick`, run by the server once a minute. Clients: the mini-program 预约 page asks for the WeChat subscription; web 机构工作台 › 日历与资源 shows settings and every reminder. Schema version 6.

| Table | Holds |
|---|---|
| `remind_settings` | Per project: on/off, the time the day before (default 18:00), hours before on the day (default 2). No row = the defaults. |
| `remind_queue` | One row per booked visit and kind (`day_before`, `hours_before`) with its due time and outcome: 待发送, 已发送, 未发送 (with the reason), 发送失败 (with WeChat's error code), 已取消. |
| `remind_subscriptions` | WeChat one-time subscription credits per account, and the openid needed to send, kept only while credits remain. |

**Planning.** Every booked future visit gets its rows, whoever booked it (patient or staff). A reminder whose moment has already passed when the visit is booked is not made. When a visit is cancelled or marked no-show, its waiting rows are cancelled. When an admin changes the settings, waiting rows are re-planned.

**Consent.** A new consent kind `reminder` (接收就诊前提醒) is **on until the person turns it off** on 隐私与授权, because they booked the visit and expect it. Recall and research still need a yes first. Version-5 databases get the consents table rebuilt once to allow the new kind; rows are copied unchanged.

**WeChat.** WeChat allows one subscription message per tap of 允许. The mini-program asks at the moment the person taps 确认预约 (WeChat requires the prompt to come from a tap), and if they allow it, sends a fresh `wx.login` code to `POST /reminders/subscribe`. The server exchanges the code for the openid and checks that it belongs to the signed-in account before storing it. Each sent message uses one credit; the openid is forgotten with the last credit. This is the one place the openid is stored rather than hashed, because a message can't be sent without it.

**Configuration** (operator, through the secret manager for the secret): `WECHAT_APP_ID`, `WECHAT_APP_SECRET`, `WECHAT_REMINDER_TEMPLATE_ID` (a subscription-message template chosen in the WeChat admin console, with fields `thing1` 项目, `time2` 时间, `thing3` 地点, `thing4` 温馨提示), `REMINDER_TICK_SECONDS` (default 60; 0 turns the sender off). Without WeChat configured, due reminders are marked 未发送 · 微信订阅消息还没配置, so staff can see what would have gone out.

| Route | Who |
|---|---|
| `GET /clinic/projects/{id}/reminders` | project staff: settings and the last and next 7 days of reminders |
| `PUT /clinic/projects/{id}/reminders/settings` | org or project admin |
| `POST /reminders/subscribe` | the signed-in person, after tapping 允许 |
| `GET /booking/records/{id}` → `reminder` | the record's owner: when reminders go out, their consent, credits left |

**Not yet.** Not tried against WeChat (needs the AppID, secret and a template). No SMS fallback. No long-term subscription: WeChat offers it only to some categories (for example public medical institutions), which would remove the one-message-per-tap limit.
