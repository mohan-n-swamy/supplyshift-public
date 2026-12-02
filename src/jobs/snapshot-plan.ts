// Freezes the plan for a given date into plan_snapshots.
// Run at D-1 23:30 IST for day D. Idempotent via INSERT OR IGNORE — the first
// snapshot for a date wins; later re-runs do NOT overwrite the baseline.
// Use --force to overwrite (for backfill or test).

import { getDb } from '../db';
import { fetchAllHubsWithMedics, loadSheetIntervals } from './fetch-all';
import { medicDayState } from '../history/shift-filter';
import { startJob, finishJob, failJob, skipJob, isJobRunning } from './job-runs';
import { isValidDate } from '../history/config';

const JOB = 'snapshot-plan';

export interface SnapshotPlanOptions {
  date: string;              // YYYY-MM-DD (the day this plan is for)
  force?: boolean;           // overwrite existing rows
  source?: 'live' | 'reconstructed';
  /** If true, capture only when plan_snapshots is empty for the date. Used by
   *  the 04:00 D0 fallback so we don't overwrite the 23:30 D-1 freeze. */
  onlyIfMissing?: boolean;
}

export async function snapshotPlan(opts: SnapshotPlanOptions): Promise<number> {
  if (!isValidDate(opts.date)) throw new Error(`Invalid date: ${opts.date}`);

  if (isJobRunning(JOB)) {
    skipJob({ jobName: JOB, targetDate: opts.date }, 'previous snapshot-plan still running');
    return 0;
  }

  const runId = startJob({ jobName: JOB, targetDate: opts.date });
  try {
    if (opts.onlyIfMissing) {
      const dbCheck = getDb();
      const n = (dbCheck.prepare('SELECT COUNT(*) AS n FROM plan_snapshots WHERE date=?').get(opts.date) as { n: number }).n;
      if (n > 0) {
        finishJob(runId, 0);
        console.log(`[${JOB}] date=${opts.date} — plan already present (${n} rows), fallback skipping`);
        return 0;
      }
    }

    await loadSheetIntervals();
    const hubs = await fetchAllHubsWithMedics(opts.date);
    const db = getDb();

    const upsertHub = db.prepare(
      `INSERT INTO hub_dim (hub_id, hub_name, city_name, slots_per_medic, interval_mins, last_seen)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(hub_id) DO UPDATE SET
         hub_name=excluded.hub_name,
         city_name=excluded.city_name,
         slots_per_medic=excluded.slots_per_medic,
         interval_mins=excluded.interval_mins,
         last_seen=excluded.last_seen`
    );

    const insertPlan = opts.force
      ? db.prepare(
          `INSERT OR REPLACE INTO plan_snapshots
            (date, hub_id, medic_id, medic_name, shift_tags_json, is_off, is_active, is_camp_duty, slots_per_medic, source, captured_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
      : db.prepare(
          `INSERT OR IGNORE INTO plan_snapshots
            (date, hub_id, medic_id, medic_name, shift_tags_json, is_off, is_active, is_camp_duty, slots_per_medic, source, captured_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );

    const now = Date.now();
    const source = opts.source ?? 'live';
    let written = 0;

    const write = db.transaction(() => {
      for (const { hub, cityName, slotsPerMedic, medics } of hubs) {
        const intervalMins = slotsPerMedic === 5 ? 30 : 45;
        upsertHub.run(hub.id, hub.name, cityName, slotsPerMedic, intervalMins, now);
        for (const m of medics) {
          const state = medicDayState(m, opts.date);
          const info = insertPlan.run(
            opts.date,
            hub.id,
            m.id,
            m.name,
            JSON.stringify(state.shiftTags),
            state.isOff ? 1 : 0,
            state.isActive ? 1 : 0,
            state.isCampDuty ? 1 : 0,
            slotsPerMedic,
            source,
            now
          );
          written += info.changes;
        }
      }
    });
    write();

    finishJob(runId, written);
    console.log(`[${JOB}] date=${opts.date} hubs=${hubs.length} rows_written=${written} source=${source}`);
    return written;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    failJob(runId, message);
    throw err;
  } finally {
    // Ensure job status is always set (failJob or finishJob should have fired above)
  }
}

// CLI ————————————————————————————————————————————————————————————————
if (require.main === module) {
  const { loadJobBootstrap } = require('./bootstrap');
  loadJobBootstrap();
  (async () => {
    const args = process.argv.slice(2);
    const dateArg = args.find(a => a.startsWith('--date='))?.split('=')[1];
    const force = args.includes('--force');
    const source = args.includes('--reconstructed') ? 'reconstructed' : 'live';

    if (!dateArg || !isValidDate(dateArg)) {
      console.error('Usage: snapshot-plan --date=YYYY-MM-DD [--force] [--reconstructed]');
      process.exit(1);
    }
    try {
      const n = await snapshotPlan({ date: dateArg, force, source });
      console.log(`Wrote ${n} rows.`);
      process.exit(0);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('Failed:', message);
      process.exit(1);
    }
  })();
}
