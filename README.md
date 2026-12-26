# SupplyShift — Workforce Capacity, Slot Overbooking & Shift Movement Tower

[![Start](https://github.com/mohan-n-swamy/supplyshift-public/actions/workflows/start.yml/badge.svg)](https://github.com/mohan-n-swamy/supplyshift-public/actions/workflows/start.yml)

A TypeScript and SQLite operations control tower for multi-hub field workforces that detects 15-minute slot overbookings, recommends donor-hub staff transfers, credits same-address order batching, and attributes plan-vs-actual Combined Demand Loss (CDL).

![SupplyShift — Workforce Capacity, Slot Overbooking & Shift Movement Tower Overview](docs/screens/overview.png)

![Workflow & Execution Surface](docs/screens/workflow.png)

## Why This Exists

Field operations teams lose orders every morning when customer bookings cluster into peak 15-minute slots at one hub while neighboring hubs sit at 35% utilization, or when mid-shift attendance drops go unnoticed until SLAs fail.

## Key Capabilities

- Per-hub utilization and 15-minute slot overbooking detector (`src/overbookings.ts`) with exact City -> Hub -> Slot reconciliation.
- Ordered P0..P5 donor-hub staff movement recommender (`src/movement-engine.ts`) with donor safety floors and standby activation fallbacks.
- Largest-cover same-address / household batching calculator (`sameHomeSavings` in `src/sheets-client.ts`).
- Append-only SQLite snapshot scheduler (`plan_snapshots`, `availability_polls`, `demand_snapshots`) with 1-hour stale-lock recovery (`src/jobs/job-runs.ts`).
- Per-30-minute bucket Combined Demand Loss (`CDL(t) = max(0, Ba(t) - Xa(t))`) derivation engine (`src/history/derive.ts`).

## Quickstart

```bash
git clone https://github.com/mohan-n-swamy/supplyshift-public.git && cd supplyshift-public && make start
```

When it works, you see the synthetic hub movement simulation output, all four TypeScript test suites pass, and `tsc --noEmit` exit with zero errors.

Prerequisites: Node.js 20+, `npm`, `make`.

Next:
- Launch the Express API and control-room UI on `http://localhost:3800` (or the `PORT` in `.env`): `npm run dev`
- Run with Docker Compose (create the external `proxy-net` network once first): `docker network create proxy-net && docker compose up -d`

## Configure for Your Organization

Set your inputs in `.env` (see `.env.example` for every option):

| Variable | Example | Purpose |
|---|---|---|
| `PORT` | `3800` | HTTP port for the Express server and static control-room UI |
| `SCHEDULER_API_URL` | `https://scheduler-api.ops.example.org` | Base URL of your workforce/task scheduler REST API |
| `ALLOWED_AUTH_DOMAIN` | `ops.example.org` | Google Workspace email domain permitted to sign in |
| `GOOGLE_CLIENT_ID` | `000000000000-exampleoauthclientid.apps.googleusercontent.com` | Google OAuth 2.0 Web Client ID |
| `GOOGLE_CLIENT_SECRET` | `replace-with-oauth-client-secret` | Google OAuth 2.0 Web Client Secret |
| `GOOGLE_REDIRECT_URI` | `http://localhost:3800/api/auth/callback` | OAuth 2.0 callback URL |
| `GOOGLE_SHEETS_SPREADSHEET_ID` | `10000000000000000000000000000000000000000000` | Optional Google Sheet ID holding Hub List intervals and P0..P5 donor rules |
| `SAME_HOME_SHEET_ID` | `10000000000000000000000000000000000000000001` | Optional Google Sheet ID for multi-order same-address batching |

## Adaptation Steps

1. Copy `.env.example` to `.env` and set `ALLOWED_AUTH_DOMAIN`, `SCHEDULER_API_URL`, and `PORT`.
2. Adapt `fetchHubs`, `fetchSpecialists`, and `fetchDemand` in `src/scheduler-client.ts` to match your dispatch API JSON shape.
3. Configure your hub slot intervals (e.g., 30m vs 45m) in `src/config.ts` or via `GOOGLE_SHEETS_SPREADSHEET_ID`.

## Documentation & AI Agent Web Discovery

- **Live Web & AI Index Page:** `https://mohan-n-swamy.github.io/repos/supplyshift-public/`
- **[AI-README.md](AI-README.md)** — Machine-readable capabilities, required inputs, and adaptation playbook for Claude Code, Codex, Cursor, and AI agents.
- **[llms.txt](llms.txt)** & **[llms-full.txt](llms-full.txt)** — `llmstxt.org` structured index and single-file complete specification corpus for instant LLM ingestion.
- **[ai-manifest.json](ai-manifest.json)** & **[.well-known/agent.json](.well-known/agent.json)** — Schema.org `SoftwareSourceCode` & Agent Card JSON metadata for web/AI indexers.
- **[AGENTS.md](AGENTS.md)** — Repository commands and invariants for coding agents.
- **[Product Requirements (PRD)](docs/PRD.md)** — Personas, jobs-to-be-done, inputs, and phasing.
- **[Working-Backwards PR-FAQ](docs/PR-FAQ.md)** — Press release, adopter FAQ, and engineering FAQ.
- **[High-Level Design (HLD)](docs/HLD.md)** — Mermaid architecture diagram, decisions, and scaling boundaries.
- **[Low-Level Design & Runbook (LLD)](docs/LLD.md)** — Module map, `.env` contract, and operational runbook.
- **[2026 Research & Landscape Notes](docs/RESEARCH-2026.md)** — Ecosystem comparison, standards alignment, and modernization decisions.

## Search Keywords

`workforce-management`, `shift-scheduling`, `capacity-planning`, `operations-research`, `field-operations`, `demand-forecasting`, `typescript`, `docker`, `open-source`

## License

MIT — see [LICENSE](LICENSE).
