# Product Requirements Document — SupplyShift — Workforce Capacity, Slot Overbooking & Shift Movement Tower

A TypeScript and SQLite operations control tower for multi-hub field workforces that detects 15-minute slot overbookings, recommends donor-hub staff transfers, credits same-address order batching, and attributes plan-vs-actual Combined Demand Loss (CDL).

## 1. Problem

Field operations teams lose orders every morning when customer bookings cluster into peak 15-minute slots at one hub while neighboring hubs sit at 35% utilization, or when mid-shift attendance drops go unnoticed until SLAs fail.

## 2. Users and Jobs-to-be-Done

| Persona | Job-to-be-Done |
|---|---|
| Central Dispatch / Supply Lead | Spot hubs with `booked > active_staff` in Today (D0) and Tomorrow (D+1) windows and execute donor-hub transfers before the shift starts |
| City / Hub Operations Manager | Separate D-1 roster planning gaps from day-of specialist absenteeism using per-bucket SQLite CDL history |
| Workforce Planning Engineer | Configure city slot intervals (30m vs 45m), donor adjacency priority lists, and scheduler API adapters via `.env` |

## 3. Core Capabilities

- Per-hub utilization and 15-minute slot overbooking detector (`src/overbookings.ts`) with exact City -> Hub -> Slot reconciliation.
- Ordered P0..P5 donor-hub staff movement recommender (`src/movement-engine.ts`) with donor safety floors and standby activation fallbacks.
- Largest-cover same-address / household batching calculator (`sameHomeSavings` in `src/sheets-client.ts`).
- Append-only SQLite snapshot scheduler (`plan_snapshots`, `availability_polls`, `demand_snapshots`) with 1-hour stale-lock recovery (`src/jobs/job-runs.ts`).
- Per-30-minute bucket Combined Demand Loss (`CDL(t) = max(0, Ba(t) - Xa(t))`) derivation engine (`src/history/derive.ts`).

## 4. Configurable Inputs

Adopters configure the system for their own organization without editing core application logic:

| Variable | Default / Example | Purpose |
|---|---|---|
| `PORT` | `3800` | HTTP port for the Express server and static control-room UI |
| `SCHEDULER_API_URL` | `https://scheduler-api.ops.example.org` | Base URL of your workforce/task scheduler REST API |
| `ALLOWED_AUTH_DOMAIN` | `ops.example.org` | Google Workspace email domain permitted to sign in |
| `GOOGLE_CLIENT_ID` | `000000000000-exampleoauthclientid.apps.googleusercontent.com` | Google OAuth 2.0 Web Client ID |
| `GOOGLE_CLIENT_SECRET` | `replace-with-oauth-client-secret` | Google OAuth 2.0 Web Client Secret |
| `GOOGLE_REDIRECT_URI` | `http://localhost:3800/api/auth/callback` | OAuth 2.0 callback URL |
| `GOOGLE_SHEETS_SPREADSHEET_ID` | `10000000000000000000000000000000000000000000` | Optional Google Sheet ID holding Hub List intervals and P0..P5 donor rules |
| `SAME_HOME_SHEET_ID` | `10000000000000000000000000000000000000000001` | Optional Google Sheet ID for multi-order same-address batching |

## 5. Phasing and Stability Exit Criteria

1. **Phase 1 (Local Synthetic Run):** Clone the repository, copy `.env.example` to `.env`, and run the quickstart commands against synthetic seed data. Exit criterion: smoke checks pass with zero external credentials.
2. **Phase 2 (Read-Only Shadow Wiring):** Connect read-only credentials or webhook listeners in shadow/dry-run mode. Exit criterion: 100 consecutive events or queries reconcile cleanly against source records.
3. **Phase 3 (Production Cutover):** Enable live writes, alerts, or routing behind bounded retry and idempotency guards.

## 6. Non-Goals

- Shipping organization-specific business rules hardcoded in application source.
- Storing credentials, personal customer records, or tenant URLs inside version control.
- Replacing deterministic validation or arithmetic with unconstrained model prompts.
