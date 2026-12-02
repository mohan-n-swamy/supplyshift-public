// Freezes Bn — the number of slots booked per hub per slot at 23:00 IST D-1
// for day D. Bn is the "bookings count at close-of-night" — the denominator
// for Ca = Bn - Ba (cancellations observed at T-30 of each slot).
//
// Writes into demand_snapshots (reused: same schema, same (date, hub_id,
// time_bucket) primary key, but semantically this table now holds Bn rather
// than a D+1 "final" snapshot).

import { getDb } from '../db';
import { fetchAllHubsWithMedics, fetchAllDemand, loadSheetIntervals } from './fetch-all';
import { startJob, finishJob, failJob, skipJob, isJobRunning } from './job-runs';
import { isValidDate } from '../history/config';

const JOB = 'snapshot-bn';

export interface SnapshotBnOptions {
  date: string;      // YYYY-MM-DD — day D
  force?: boolean;
}

export async function snapshotBn(opts: SnapshotBnOptions): Promise<number> {
  if (!isValidDate(opts.date)) throw new Error(`Invalid date: ${opts.date}`);

  if (isJobRunning(JOB)) {
    skipJob({ jobName: JOB, targetDate: opts.date }, 'previous snapshot-bn still running');
    return 0;
  }

  const runId = startJob({ jobName: JOB, targetDate: opts.date });
  try {
    await loadSheetIntervals();
    const hubs = await fetchAllHubsWithMedics(opts.date);
    const demandByHub = await fetchAllDemand(hubs, opts.date);
    const db = getDb();

    const stmt = opts.force
      ? db.prepare(
          `INSERT OR REPLACE INTO demand_snapshots
            (date, hub_id, time_bucket, count, captured_at)
           VALUES (?, ?, ?, ?, ?)`
        )
      : db.prepare(
          `INSERT OR IGNORE INTO demand_snapshots
            (date, hub_id, time_bucket, count, captured_at)
           VALUES (?, ?, ?, ?, ?)`
        );

    const now = Date.now();
    let written = 0;

    const write = db.transaction(() => {
      for (const { hub } of hubs) {
        const d = demandByHub.get(hub.id);
        if (!d) continue;
        for (const [bucket, slot] of Object.entries(d)) {
          if (slot && typeof slot.count === 'number' && slot.count > 0) {
            const r = stmt.run(opts.date, hub.id, bucket, slot.count, now);
            written += r.changes;
          }
        }
      }
    });
    write();

    finishJob(runId, written);
    console.log(`[${JOB}] date=${opts.date} hubs=${hubs.length} rows=${written}`);
    return written;
  } catch (err) {
    failJob(runId, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

// CLI ————————————————————————————————————————————————————————————————
if (require.main === module) {
  const { loadJobBootstrap } = require('./bootstrap');
  loadJobBootstrap();
  (async () => {
    const args = process.argv.slice(2);
    const date = args.find(a => a.startsWith('--date='))?.split('=')[1];
    const force = args.includes('--force');
    if (!date || !isValidDate(date)) {
      console.error('Usage: snapshot-bn --date=YYYY-MM-DD [--force]');
      process.exit(1);
    }
    try {
      const n = await snapshotBn({ date, force });
      console.log(`Wrote ${n} rows.`);
      process.exit(0);
    } catch (err) {
      console.error('Failed:', err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  })();
}
