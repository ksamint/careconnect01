# CareConnect ePRO

Oncology clinical trial ePRO platform (Study C-194) — WeChat-ready H5 built on the **Compassionate Care Framework**.

## Repository layout

| Path | Description |
|------|-------------|
| `api/` | Rust API: orgs, departments, project templates, invitations (QR / card), 建档, self-first home — see [docs/architecture.md](docs/architecture.md) |
| `miniapp/` | WeChat mini-program, native WXML + strict TypeScript |
| `web/` | Web portal (strict TypeScript): patients sign in by scanning with the mini-program, staff also by password; self-first home, admin console and the 科室工作台 department workspace (daily report, appointments, records, doctor content, recall, growth) |
| `ontology/templates.json` | Project templates (dental, general, oncology ePRO, IVF, school, workplace, 中医, 心理, 神经内科, 精神) shared by Rust and TS |
| `ontology/instruments/mdasi_c.json` | Oncology symptom instrument (19 items, T0/T1/T2, alert rule) shared by Rust and TS |
| `portal/` | CareConnect health portal (TypeScript), persona themes and care lines |
| `h5/` | React + Vite H5 application (oncology ePRO, study C-194); its symptom page is rewritten in `miniapp/` on the Rust API |
| `ecare-DESIGN.md` | Design system tokens |
| `docker/` | Nginx config for production |
| `Dockerfile` | Nginx image serving pre-built H5 (`linux/amd64`) |
| `docker-compose.yml` | Single-service deployment |

## Checks (local only; no CI runners)

```bash
(cd api && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test)
(cd miniapp && npm ci && npm run check)
(cd web && npm ci && npm run check)
(cd portal && npm ci && npm run check)
```

## Quick start (development)

```bash
cd h5
npm install
npm run dev -- --port 5180
```

Open http://localhost:5180/login

## Docker deployment (AMD64 server)

```bash
cp .env.example .env
chmod +x scripts/deploy-amd.sh
./scripts/deploy-amd.sh
```

Or manually:

```bash
docker compose build
docker compose up -d
```

Default URL: **http://\<server-ip\>:8080/login**

### Production notes

- Set `HOST_PORT` in `.env` (default `8080`).
- Put a reverse proxy (Caddy/Nginx) in front for TLS and WeChat domain verification.
- Image targets **`linux/amd64`** for standard AMD VPS/bare metal.

## Web portal

```bash
(cd web && npm ci && npm run build)
DATA_DIR=./data ./api/target/release/careconnect-api seed-demo
DATA_DIR=./data AUTH_DEV=1 WEB_DIR=$PWD/web/dist ./api/target/release/careconnect-api serve   # http://127.0.0.1:8790/
node --experimental-strip-types web/scripts/demo.ts http://127.0.0.1:8790                      # invented patients
```

See [docs/architecture.md](docs/architecture.md): §8 for scan-to-sign-in and staff passwords, §9 for the department workspace, §10 for calendar, resources and patient booking, §11 for the mini-program's design B, §12 for reminders before a visit.

## Authentication (old H5)

Username/password login with coarse roles (`system_admin`, `org_admin`, `external_user`). Auth is abstracted in `h5/src/auth/` for future Logto SSO.
