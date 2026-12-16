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

A hospital enables `dental` and runs it in 口腔科 as "口腔健康管理". A school enables `school_health` and `dental` for screening.

**Project.** A project is one template run by one department of one org, with its own care team of one or more doctors, nurses, hygienists or coordinators. This is what the user sees as "the doctors of this 科室 at this hospital".

**Patient record (建档).** A record exists only after an org or project admin approves a request. It gets a readable number `ORG-DEPT-YYYY-NNNN` (for example `RH-KQ-2026-0001`). The approver can also assign the responsible doctor (责任医生); otherwise the doctor who sent the invitation is used. Records are never deleted: a database trigger refuses it.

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
| API server: orgs, templates, invitations, 建档, home | `api/` | **Rust** (axum 0.8, rusqlite, SQLite WAL) | One binary: `serve`, `seed-demo`, `grant`, `backup` |
| Template catalog | `ontology/templates.json` | JSON data | Compiled into the server; read by the TS clients |
| WeChat mini-program | `miniapp/` | **TypeScript (strict)**, native WXML/WXSS | Compiled by the developer tools' TypeScript plugin; no `.js` in the source |
| API contract | `api/src/model.rs` ↔ `miniapp/miniprogram/lib/types.ts` + `guards.ts` | Rust / TS | The golden file `api/tests/golden/flow.json` is replayed by the TS test |
| Health portal (H5 / web-view) | `portal/` | **TypeScript (strict)**, Vite | Next: read `/api/v1/home` instead of the in-page demo store |
| Oncology ePRO H5 | `h5/` | **TypeScript** (React) | Becomes the `oncology_epro` template's client; see §5 |
| ePRO study server | branch `admin-hide-patients`, `server/*.mjs` | **JavaScript → Rust** | To port into `api/` as the `oncology_epro` module; see §5 |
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

To port into Rust as the `oncology_epro` template module:
- study configuration, participants, submissions with revisions, verification, contacts, missed visits, alert actions, drafts;
- the reversible "hide patient" with its audit entries.

The patient side then joins through the same invitation and 建档 flow as every other template, rather than the separate self-registration endpoint.

## 6. Not done yet

- **Portal.** The portal (`portal/`) still runs its in-page demo backend. Next it should read `GET /api/v1/home` when the API is reachable, so the web-view and H5 show the same data as the mini-program.
- **Staff onboarding.** Staff accounts are granted with `careconnect-api grant <account> <org|project> <id> <role>`. A staff invitation flow, where an admin invites a colleague by card, is the obvious next step.
- **WeChat setup.** WeChat sign-in and the mini-program code image need the real AppID and secret, and the API domain registered as a legal request domain in the mini-program console. The developer tools project uses `touristappid` until then.
- **Not covered by tests.** The WeChat calls (`jscode2session`, `getwxacodeunlimit`) are not exercised against WeChat in tests. Only the paths that refuse the call (unconfigured, forbidden, expired) are.
- **Deploy.** Nothing is deployed yet. There is no container for `api/`, and it binds to `127.0.0.1` by default.
- **Demo data.** All names and organisations in `seed-demo` are invented.
