# CareConnect mini-program (TypeScript)

Native WeChat mini-program, written in WXML/WXSS and strict TypeScript. The developer tools compile it through `useCompilerPlugins: ["typescript"]`, and there is no JavaScript in the source.

| Page | What it does |
|---|---|
| `pages/home` | Opens on **my own health status**, then each project I am recorded in with its service doctors; family switcher; scan to join |
| `pages/invite` | Landing page for a shared card (`?t=`) or QR poster (`scene`). Shows org, department, project and inviting doctor, then collects profile and intake and submits 建档 |
| `pages/care` | One project's care team |
| `pages/profile` | Own profile, family members, theme (four personas, including large type for seniors) |
| `pages/staff` | For colleagues: pick a project, make an invitation card, share it into a chat; admins also make the QR poster image |
| `pages/review` | For org and project admins: approve (assign the responsible doctor) or reject requests |

## Develop

1. Start the API: `cd ../api && DATA_DIR=./data cargo run -- seed-demo && DATA_DIR=./data AUTH_DEV=1 cargo run -- serve`.
2. In `miniprogram/config.ts`, set `devLogin` to a demo sign-in such as `doctor_lin`, `pa_dental`, `admin_renhe` or any new name.
3. Import this folder in the WeChat developer tools and compile.

Releases need the real AppID in `project.config.json` and an HTTPS `apiBase` registered as a legal request domain.

## Check

```bash
npm ci && npm run check   # tsc --noEmit, node:test (contract + view models), page lint
```
