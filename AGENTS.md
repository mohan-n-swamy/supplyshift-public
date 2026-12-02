# AGENTS.md — SupplyShift — Workforce Capacity, Slot Overbooking & Shift Movement Tower

Read this file first before modifying `supplyshift-public`.

## Purpose

A TypeScript and SQLite operations control tower for multi-hub field workforces that detects 15-minute slot overbookings, recommends donor-hub staff transfers, credits same-address order batching, and attributes plan-vs-actual Combined Demand Loss (CDL).

## Commands

```bash
npm install
npm run demo      # zero-credential synthetic hub movement & overbooking simulation
npm test          # runs all 4 TypeScript test suites (auth/locks, slots, CDL history, overbookings)
npm run lint      # strict TypeScript typecheck (tsc --noEmit)
```

## Module Map

  - `src/overbookings.ts`: 15-minute slot excess calculator (`booked > fMedics`) and City/Hub/Slot rollup aggregator
  - `src/movement-engine.ts`: Ordered donor-hub staff transfer solver and standby activation recommender
  - `src/dashboard.ts`: Live shift-window slot, booking, utilization, and pass-through cadence builder
  - `src/history/derive.ts`: Per-bucket Plan-vs-Actual Combined Demand Loss (CDL) and absent-specialist attribution
  - `src/sheets-client.ts`: Google Sheets JWT reader + largest-cover same-address grouping calculator
  - `src/demo.ts`: Zero-credential synthetic simulation CLI

## Invariants

1. Keep all organization names, credentials, domains, and thresholds in `.env` or external config files. Never hardcode company names, host IPs, or secrets in source files.
2. Deterministic business logic belongs in code and lookup tables, not inside LLM prompts.
3. Update `docs/HLD.md`, `docs/LLD.md`, and `.env.example` in the same commit whenever an interface or environment variable changes.
4. Run the repository smoke check and secret scan before opening a pull request.
