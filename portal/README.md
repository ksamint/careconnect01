# CareConnect 健康门户 (portal)

A family health portal for phones (WeChat H5 / browser). One family account,
four persona themes, and several **care lines** (护理线) on one shared core:

| Care line | What it brings | Where |
|---|---|---|
| 口腔 dental | 3D tooth chart (FDI), brushing quests and game, shade tracking, aligner / cycle / denture modules, dental booking | `src/dental/`, `ontology/smilequest.json` |
| 全身健康 general | 2D body map with clinic findings, vitals with target ranges, medication check-ins, GP / chronic-care / vaccination booking | `src/general/`, `src/core/health.ts`, `ontology/health.json` |
| 肿瘤随访 ePRO | External: links to the oncology ePRO app in `../h5` (study C-194); its data stays there | `care_line.oncology_epro` |

Themes (choose per person in 我的): **companion** (children), **atelier**
(women 35–55), **bloom** (young women), **almanac** (seniors, large type).

The dental care line was imported from the published *SmileQuest* artifact
(a single-file bundle) and ported to strict TypeScript; the ontology and 3D
models were extracted with `scripts/extract-artifact.ts`.

## Layout

| Path | Language | Role |
|---|---|---|
| `ontology/smilequest.json` | JSON (generated) | Dental registry: code lists, parameters, rules, seed |
| `ontology/health.json` | JSON | Generic health overlay: care lines, body sites, vitals, medicines; patches for services, clinics, doctors, theme labels |
| `src/core/` | TypeScript | Ontology accessors, dates, scores, the op contract (`types.ts`), in-page backend (`store.ts`), API clients |
| `src/dental/` | TypeScript | WebGL tooth-chart viewer, models, FDI names |
| `src/general/` | TypeScript | Body map, vitals, medicines, care-line overview |
| `src/themes/` | TypeScript | Four persona renderers, booking, settings |
| `src/app.ts` | TypeScript | Shell: tabs, sheet, toast, actions |
| `test/` | TypeScript (node:test) | Core rules, op-contract golden replay, health rules |

The UI talks to `POST /api/op` when a server answers `/api/health` with the
same registry version, otherwise to the in-page backend (`LocalApi`) that
implements the same contract (data kept in `localStorage`). The server target
is Rust (axum) and must replay `test/fixtures/op-golden.json` identically.

## Commands

```bash
npm install
npm run dev              # http://localhost:5173
npm run check            # typecheck + tests + static build + single-file artifact build
```

- `npm run build` → `dist/` (static site, served by nginx like `../h5`).
- `npm run build:artifact` → `dist-artifact/index.html` (one self-contained page).

Demo data only: names, findings, vitals and ranges are illustrative, not
clinical thresholds or advice.
