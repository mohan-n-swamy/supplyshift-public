# 2026 Research & Landscape — Workforce Shift Rostering & Slot Capacity Optimization

## 1. Domain Landscape (2026)

Open-source shift planners such as **Schichtplaner**, **TimeTrex CE**, and **BetterShift** handle weekly calendar CRUD, while constraint solvers such as **Timefold** and **Google OR-Tools (CP-SAT)** solve static offline rosters. In live field operations (home diagnostics, appliance repair, grocery delivery, mobile nursing), static rosters break between 06:00 and 10:00 when demand spikes in specific 15-minute slots or a rostered specialist drops off mid-shift.

## 2. Architectural Differentiators in SupplyShift

1. **Window Slot-Outs vs Per-Slot Overbookings:** Window capacity (`bookings - staff * slots_per_staff`) hides 15-minute pile-ups when all bookings cluster at `07:00`. `src/overbookings.ts` computes exact per-slot excess (`max(0, booked_in_slot - active_staff)`) alongside window utilization.
2. **Priority Donor-Hub Movement Engine (`src/movement-engine.ts`):** Evaluates ordered donor-hub adjacency lists (`P0..P5`), ensuring a donor hub never drops into risk while ranking direct transfers ahead of off-shift activations.
3. **Household / Same-Address Batching Credit (`src/sheets-client.ts`):** Deducts multi-order same-address groupings (`n - 1` slot savings) so dispatchers do not over-allocate staff to grouped visits.
4. **Plan-vs-Actual Combined Demand Loss (`src/history/derive.ts`):** Polls live presence every 30 minutes into SQLite (`better-sqlite3` WAL) and separates D-1 roster under-planning from day-of attendance loss.
