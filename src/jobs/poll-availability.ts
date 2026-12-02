// Captures live medic state across every active hub at a given poll-time bucket.
// Run at 06:00, 06:30, ... 10:00 IST on day D.
// Idempotent: (date, poll_time, hub_id, medic_id) primary key with INSERT OR REPLACE.

import { getDb } from '../db';
import { fetchAllHubsWithMedics, loadSheetIntervals } from './fetch-all';
import { medicDayState } from '../history/shift-filter';
import { startJob, finishJob, failJob, skipJob, isJobRunning } from './job-runs';
import { MORNING_BUCKETS, isValidDate, isValidTime } from '../history/config';
import { fetchDemand } from '../scheduler-client';
import { snapshotPlan } from './snapshot-plan';

const JOB = 'poll-availability';

export interface PollOptions {
  date: string;      // YYYY-MM-DD — day D
  pollTime: string;  // 'HH:MM' bucket (must be in MORNING_BUCKETS)
}

export async function pollAvailability(opts: PollOptions): Promise<number> {
  if (!isValidDate(opts.date)) throw new Error(`Invalid date: ${opts.date}`);
  if (!isValidTime(opts.pollTime) || !MORNING_BUCKETS.includes(opts.pollTime)) {
    throw new Error(`Invalid poll_time: ${opts.pollTime} (must be one of ${MORNING_BUCKETS.join(', ')})`);
  }

  if (isJobRunning(JOB)) {
    skipJob(
      { jobName: JOB, targetDate: opts.date, targetTime: opts.pollTime },
      `previous ${JOB} still running — skipped ${opts.pollTime}`
    );
    console.warn(`[${JOB}] skipped ${opts.date}@${opts.pollTime} — previous run still in flight`);
    return 0;
  }

  const runId = startJob({ jobName: JOB, targetDate: opts.date, targetTime: opts.pollTime });
  try {
    await loadSheetIntervals();
    const hubs = await fetchAllHubsWithMedics(opts.date);
    const db = getDb();

    // Fallback: if the 23:00 D-1 plan snapshot missed (cron down, deploy after
    // 23:00, etc.), capture plan now off the first morning poll. 06:00 is the
    // latest we can fix it up before the day's measurements start.
    const existingPlan = (db.prepare('SELECT COUNT(*) AS n FROM plan_snapshots WHERE date=?').get(opts.date) as { n: number }).n;
    if (existingPlan === 0 && opts.pollTime === MORNING_BUCKETS[0]) {
      console.log(`[${JOB}] plan missing for ${opts.date} — capturing now (06:00 fallback)`);
      try {
        await snapshotPlan({ date: opts.date, source: 'live' });
      } catch (err) {
        console.error(`[${JOB}] 06:00 plan fallback failed:`, err instanceof Error ? err.message : err);
      }
    }

    const insertPoll = db.prepare(
      `INSERT OR REPLACE INTO availability_polls
        (date, poll_time, hub_id, medic_id, medic_name, shift_tags_json, is_off, is_active, is_camp_duty, slots_per_medic, captured_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertDemandPoll = db.prepare(
      `INSERT OR REPLACE INTO demand_polls
        (date, poll_time, hub_id, time_bucket, count, captured_at, request_ids)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const upsertHub = db.prepare(
      `INSERT INTO hub_dim (hub_id, hub_name, city_name, slots_per_medic, interval_mins, last_seen)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(hub_id) DO UPDATE SET
         slots_per_medic=excluded.slots_per_medic,
         interval_mins=excluded.interval_mins,
         last_seen=excluded.last_seen`
    );

    // Fetch demand for every hub in parallel with medic polls already completed.
    // Done outside the write transaction because fetchDemand is async.
    const demandPerHub = new Map<number, Record<string, { count: number; request_ids?: string[] }>>();
    for (const { hub } of hubs) {
      try {
        const d = await fetchDemand(hub.id, opts.date);
        demandPerHub.set(hub.id, d);
      } catch (err) {
        console.error(`[${JOB}] fetchDemand(${hub.id}) failed:`, err instanceof Error ? err.message : err);
      }
    }

    const now = Date.now();
    let written = 0;
    let demandRowsWritten = 0;

    const write = db.transaction(() => {
      for (const { hub, cityName, slotsPerMedic, medics } of hubs) {
        const intervalMins = slotsPerMedic === 5 ? 30 : 45;
        upsertHub.run(hub.id, hub.name, cityName, slotsPerMedic, intervalMins, now);
        for (const m of medics) {
          const state = medicDayState(m, opts.date);
          const info = insertPoll.run(
            opts.date,
            opts.pollTime,
            hub.id,
            m.id,
            m.name,
            JSON.stringify(state.shiftTags),
            state.isOff ? 1 : 0,
            state.isActive ? 1 : 0,
            state.isCampDuty ? 1 : 0,
            slotsPerMedic,
            now
          );
          written += info.changes;
        }
        const d = demandPerHub.get(hub.id);
        if (d) {
          for (const [timeBucket, slot] of Object.entries(d)) {
            if (slot && typeof slot.count === 'number' && slot.count > 0) {
              const reqIds = Array.isArray(slot.request_ids) ? slot.request_ids.join(',') : null;
              const r = insertDemandPoll.run(opts.date, opts.pollTime, hub.id, timeBucket, slot.count, now, reqIds);
              demandRowsWritten += r.changes;
            }
          }
        }
      }
    });
    write();

    finishJob(runId, written);
    console.log(`[${JOB}] date=${opts.date} time=${opts.pollTime} hubs=${hubs.length} rows=${written} demand_rows=${demandRowsWritten}`);
    return written;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    failJob(runId, message);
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
    const time = args.find(a => a.startsWith('--time='))?.split('=')[1];
    if (!date || !time) {
      console.error('Usage: poll-availability --date=YYYY-MM-DD --time=HH:MM');
      process.exit(1);
    }
    try {
      const n = await pollAvailability({ date, pollTime: time });
      console.log(`Wrote ${n} rows.`);
      process.exit(0);
    } catch (err) {
      console.error('Failed:', err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  })();
}
