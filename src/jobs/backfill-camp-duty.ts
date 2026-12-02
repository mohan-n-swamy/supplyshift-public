// One-shot backfill: re-fetch shift_calendar for a date range and update the
// is_camp_duty flag on plan_snapshots + availability_polls. Limited to the
// window the Scheduler API still returns historical data for (~30d back).
//
// Usage: node dist/jobs/backfill-camp-duty.js --from=2026-04-15 --to=2026-05-06

import { getDb } from '../db';
import { fetchAllHubsWithMedics, loadSheetIntervals } from './fetch-all';
import { medicDayState } from '../history/shift-filter';
import { isValidDate } from '../history/config';

interface BackfillOptions {
  from: string; // YYYY-MM-DD inclusive
  to: string;   // YYYY-MM-DD inclusive
}

function* dateRange(from: string, to: string): IterableIterator<string> {
  const cur = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (cur.getTime() <= end.getTime()) {
    yield cur.toISOString().split('T')[0];
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
}

export async function backfillCampDuty(opts: BackfillOptions): Promise<void> {
  if (!isValidDate(opts.from) || !isValidDate(opts.to)) throw new Error('Invalid date range');
  if (opts.from > opts.to) throw new Error('--from must be <= --to');

  await loadSheetIntervals();
  const db = getDb();
  const updatePlan = db.prepare(
    `UPDATE plan_snapshots SET is_camp_duty = ? WHERE date = ? AND hub_id = ? AND medic_id = ?`
  );
  const updatePolls = db.prepare(
    `UPDATE availability_polls SET is_camp_duty = ? WHERE date = ? AND hub_id = ? AND medic_id = ?`
  );

  let totalPlan = 0;
  let totalPolls = 0;
  let totalCamp = 0;

  for (const date of dateRange(opts.from, opts.to)) {
    let hubsForDate: Awaited<ReturnType<typeof fetchAllHubsWithMedics>>;
    try {
      hubsForDate = await fetchAllHubsWithMedics(date);
    } catch (err) {
      console.warn(`[backfill] ${date} fetch failed — skipping: ${err instanceof Error ? err.message : err}`);
      continue;
    }

    let datePlan = 0;
    let datePolls = 0;
    let dateCamp = 0;

    const apply = db.transaction(() => {
      for (const { hub, medics } of hubsForDate) {
        for (const m of medics) {
          const state = medicDayState(m, date);
          const camp = state.isCampDuty ? 1 : 0;
          if (camp) dateCamp++;
          const r1 = updatePlan.run(camp, date, hub.id, m.id);
          const r2 = updatePolls.run(camp, date, hub.id, m.id);
          datePlan += r1.changes;
          datePolls += r2.changes;
        }
      }
    });
    apply();

    totalPlan += datePlan;
    totalPolls += datePolls;
    totalCamp += dateCamp;
    console.log(`[backfill] ${date} — plan=${datePlan} polls=${datePolls} camp=${dateCamp}`);
  }

  console.log(`\n[backfill] DONE — plan rows updated=${totalPlan}, poll rows updated=${totalPolls}, camp-duty medic-days=${totalCamp}`);
}

// CLI ————————————————————————————————————————————————————————————————
if (require.main === module) {
  const { loadJobBootstrap } = require('./bootstrap');
  loadJobBootstrap();
  (async () => {
    const args = process.argv.slice(2);
    const from = args.find(a => a.startsWith('--from='))?.split('=')[1];
    const to = args.find(a => a.startsWith('--to='))?.split('=')[1];
    if (!from || !to) {
      console.error('Usage: backfill-camp-duty --from=YYYY-MM-DD --to=YYYY-MM-DD');
      process.exit(1);
    }
    try {
      await backfillCampDuty({ from, to });
      process.exit(0);
    } catch (err) {
      console.error('Failed:', err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  })();
}
