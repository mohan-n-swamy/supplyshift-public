# Low-Level Design (LLD) & Operations Runbook — SupplyShift — Workforce Capacity, Slot Overbooking & Shift Movement Tower

This document defines the module responsibilities, environment contract, and operational procedures for `supplyshift-public`.

## 1. Module and File Inventory

| Path | Responsibility |
|---|---|
| `src/overbookings.ts` | 15-minute slot excess calculator (`booked > fMedics`) and City/Hub/Slot rollup aggregator |
| `src/movement-engine.ts` | Ordered donor-hub staff transfer solver and standby activation recommender |
| `src/dashboard.ts` | Live shift-window slot, booking, utilization, and pass-through cadence builder |
| `src/history/derive.ts` | Per-bucket Plan-vs-Actual Combined Demand Loss (CDL) and absent-specialist attribution |
| `src/sheets-client.ts` | Google Sheets JWT reader + largest-cover same-address grouping calculator |
| `src/demo.ts` | Zero-credential synthetic simulation CLI |

## 2. Environment Variable Contract

| Variable | Default / Example | Required | Description |
|---|---|---|---|
| `PORT` | `3800` | Yes | HTTP port for the Express server and static control-room UI |
| `SCHEDULER_API_URL` | `https://scheduler-api.ops.example.org` | Yes | Base URL of your workforce/task scheduler REST API |
| `ALLOWED_AUTH_DOMAIN` | `ops.example.org` | Yes | Google Workspace email domain permitted to sign in |
| `GOOGLE_CLIENT_ID` | `000000000000-exampleoauthclientid.apps.googleusercontent.com` | Yes | Google OAuth 2.0 Web Client ID |
| `GOOGLE_CLIENT_SECRET` | `replace-with-oauth-client-secret` | Yes | Google OAuth 2.0 Web Client Secret |
| `GOOGLE_REDIRECT_URI` | `http://localhost:3800/api/auth/callback` | Yes | OAuth 2.0 callback URL |
| `GOOGLE_SHEETS_SPREADSHEET_ID` | `10000000000000000000000000000000000000000000` | Yes | Optional Google Sheet ID holding Hub List intervals and P0..P5 donor rules |
| `SAME_HOME_SHEET_ID` | `10000000000000000000000000000000000000000001` | Yes | Optional Google Sheet ID for multi-order same-address batching |

## 3. Extension Recipe

1. Copy `.env.example` to `.env` and set `ALLOWED_AUTH_DOMAIN`, `SCHEDULER_API_URL`, and `PORT`.
2. Adapt `fetchHubs`, `fetchSpecialists`, and `fetchDemand` in `src/scheduler-client.ts` to match your dispatch API JSON shape.
3. Configure your hub slot intervals (e.g., 30m vs 45m) in `src/config.ts` or via `GOOGLE_SHEETS_SPREADSHEET_ID`.

## 4. Operations Runbook

### 1. Run zero-credential simulation

```bash
npm run demo
```

### 2. Execute all 4 automated test suites

```bash
npm test
```

### 3. Type-check full codebase

```bash
npm run lint
```

### 4. Start local control-room server

```bash
cp .env.example .env && npm run dev
```
