# High-Level Design (HLD) — SupplyShift — Workforce Capacity, Slot Overbooking & Shift Movement Tower

A TypeScript and SQLite operations control tower for multi-hub field workforces that detects 15-minute slot overbookings, recommends donor-hub staff transfers, credits same-address order batching, and attributes plan-vs-actual Combined Demand Loss (CDL).

## 1. System Topology

```mermaid
flowchart LR
    Sched["Scheduler API (Hubs, Shifts, Demand)"] --> Dash["Hub Utilization & Overbookings Engine"]
    Sheets["Hub Intervals & Donor Rules"] --> Move["P0..P5 Movement Solver"]
    Dash --> Move
    Polls["D-1 Plan + 30m Presence Polls"] --> SQLite[("SQLite WAL History")]
    SQLite --> CDL["Per-Bucket CDL Attribution"]
```

## 2. Architectural Decisions and Rejected Alternatives

| Decision | Why It Holds | Rejected Alternative |
|---|---|---|
| Separate window slot-outs from 15-minute slot overbookings | A hub with 20 daily slots and 12 bookings still fails if 8 bookings land at 07:00 with only 4 specialists. | Relying solely on shift-wide utilization averages |
| Never cache partial city API failures | Surfaces partial upstream failures in `warnings[]` without poisoning the 30-minute in-memory cache. | Caching empty arrays on transient 502s |
| Local SQLite WAL for D-1 and 30-minute polls | Zero external database setup while capturing mid-shift specialist drop-offs at 30-minute granularity. | Stateless dashboard with no historical memory |

## 3. Data Flow and Failure Boundaries

1. **Configuration Boundary:** Startup validates `.env` variables and declarative config schemas before accepting traffic or running scheduled jobs.
2. **Adapter Boundary:** External services (databases, chat channels, HRMS, warehouses, or LLM providers) sit behind explicit adapter modules so failures stay isolated and testable with local mocks.
3. **Observability and Audit:** State transitions and job executions emit structured logs and deterministic status records rather than mutating state silently.

## 4. Scaling Notes

- **1x to 10x load:** Single-node Docker Compose or process supervisor handles standard team workloads with indexed database queries and bounded worker concurrency.
- **First bottleneck at 10x+:** High-frequency webhook or batch ingestion queues; mitigate by separating the stateless HTTP receiver from background worker processes sharing Redis or PostgreSQL locks.
