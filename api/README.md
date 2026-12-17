# careconnect-api (Rust)

The HTTP API behind the CareConnect mini-program. It covers:

- **Organisations:** hospital, clinic, school and company.
- **Structure:** departments (科室), and projects built from templates, each with a care team.
- **Invitations:** a QR poster, or a card a colleague shares in WeChat.
- **Patient records (建档):** an admin's approval turns a request into a record.
- **Home:** each person's view, starting from their own health status.

The design is in [`../docs/architecture.md`](../docs/architecture.md).

## Run

```bash
cargo build --release
DATA_DIR=./data ./target/release/careconnect-api seed-demo        # invented demo directory
DATA_DIR=./data AUTH_DEV=1 ./target/release/careconnect-api serve  # http://127.0.0.1:8790/api/v1/health
# with the web portal on the same origin: WEB_DIR=../web/dist
```

The server binds to `127.0.0.1:8790` by default. Set `BIND` and `PORT` to change that.

WeChat sign-in and mini-program codes need these environment variables:

- `WECHAT_APP_ID`
- `WECHAT_APP_SECRET`, injected by the secret manager and never written to a file in this repository
- optionally `WECHAT_ENV_VERSION`

`AUTH_DEV=1` enables the development sign-in `POST /api/v1/auth/dev {"code":"doctor_lin"}`. Never set it in production.

Operations:

```bash
careconnect-api grant <account_id> org org_gm org_admin      # give someone admin rights
careconnect-api set-password <account_id> <username>         # web password for staff; reads stdin
careconnect-api backup /path/to/backup.db                    # consistent online copy
```

## Endpoints (`/api/v1`, JSON, `{data}` or `{error:{code,message}}`)

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/health`, `/templates` | anyone | Versions; template catalog |
| POST | `/auth/wechat` `{code}` | anyone | `wx.login` code → session |
| POST | `/auth/tickets` | anyone | Web sign-in ticket: `{id, secret, qr}`, 2 minutes |
| POST | `/auth/tickets/{id}/poll` `{secret}` | the browser | `waiting` · `scanned` · `approved` (+ 12 h session, once) · `denied` · `expired` · `used` |
| POST | `/auth/tickets/{id}/scan` · `approve` · `deny` | signed in (app) | Show the asking browser; confirm or refuse |
| POST/PUT | `/auth/password` | anyone / signed in | Staff password sign-in (lockout); change own password |
| GET/PUT | `/me`, `/me/profile`, `/me/theme` | signed in | Own profile, theme |
| POST | `/me/persons` | signed in | Add a family member |
| GET | `/home?person_id=` | signed in | Self-first status, care teams, pending |
| POST | `/persons/{id}/observations` | owner | Log a vital |
| GET | `/orgs/{id}/directory` | anyone | Departments, projects, doctors |
| GET | `/staff/projects` | staff/admin | Projects I serve, my role |
| POST | `/projects/{id}/invitations` | staff (card), admin (qr) | New invitation + share card |
| DELETE | `/invitations/{id}` | creator/admin | Revoke |
| GET | `/invite/{token}` | anyone (more when signed in) | Invitation preview |
| POST | `/invite/{token}/accept` | signed in | Request 建档 |
| POST | `/invite/{token}/qrcode` | project staff/admin | Mini-program code image |
| GET | `/me/requests`, `/staff/requests?status=` | signed in / admin | Requests |
| POST | `/requests/{id}/approve` · `reject` · `withdraw` | admin / admin / requester | Decide |

### Oncology ePRO (症状记录), `/api/v1/epro`

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/instrument` | anyone | Items, visits, alert rule, checklist, CRF keys |
| PUT | `/me/pin` `{current_pin?, new_pin}` | staff/admin | Set or change the signature PIN |
| GET | `/records/{id}/diary` | owner, staff | Visits by cycle, what is due, notice |
| POST | `/records/{id}/submissions` | owner (electronic), staff (paper/phone) | Submit a visit |
| GET/PUT/DELETE | `/drafts/{key}` | signed in | Autosaved answers, per account |
| GET | `/records/{id}` | staff/admin | Participant detail: CRF, answers, revisions, contacts |
| PUT | `/records/{id}/crf` | staff/admin | Alias, demographics, clinical, SUS, cycles, withdraw |
| POST | `/records/{id}/contacts` · `/missed` | staff/admin | Log a contact; mark a visit missed |
| POST | `/records/{id}/hide` · `/restore` | admin | Reversible hide, with reason |
| POST | `/submissions/{id}/revise` | staff/admin + PIN | Corrected answers with a reason |
| POST | `/submissions/{id}/verify` | another staff member | Blind double entry |
| POST | `/submissions/{id}/actions` | staff/admin | What was done about an alert |
| GET | `/projects/{id}/cohort` | staff/admin/researcher | Participant list (codes only for researchers) |
| GET | `/projects/{id}/export` | staff/admin/researcher | De-identified rows, one per submission |
| GET/PUT | `/projects/{id}/config` | read: any role; write: admin + PIN | Study configuration |
| POST | `/projects/{id}/checklist` · `/real-enrollment` | admin (+ PIN to open) | Readiness checklist; open real enrolment |

## Check

```bash
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

`tests/flow.rs` runs the whole onboarding over HTTP with a fixed clock, and `tests/epro.rs` runs the symptom diary and the study rules ported from the JavaScript server's tests. They write `tests/golden/flow.json` and `epro.json`, which the mini-program's contract test replays. After an intended API change, run `UPDATE_GOLDEN=1 cargo test` and review the diff.
