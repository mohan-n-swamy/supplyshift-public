// Hand-rolled scheduler. Fires four job families in IST:
//   - snapshot-bn       @ 23:00 IST for tomorrow (D) — captures Bn per slot
//   - snapshot-plan     @ 23:30 IST for tomorrow (D) — captures Xn
//   - snapshot-plan     @ 04:00 D0 fallback if 23:30 missed
//   - poll-availability @ T-30 per slot on D0 — captures Xa + Ba for next slot
//     fires at 05:30 (→slot 06:00), 06:00 (→06:30), ..., 09:30 (→10:00)
//
// Tokens and network failures are tolerated: individual runs log to job_runs and
// carry on.

import {
  MORNING_BUCKETS,
  PLAN_SNAPSHOT_TIME_IST,
  PLAN_FALLBACK_TIME_IST,
  BN_SNAPSHOT_TIME_IST,
  istDateString,
  msUntilIstTime,
  pollTimeForSlot,
} from '../history/config';
import { snapshotPlan } from './snapshot-plan';
import { pollAvailability } from './poll-availability';
import { snapshotBn } from './snapshot-bn';

let started = false;

export function startScheduler(): void {
  if (started) return;
  started = true;

  // Bn snapshot at 23:00 IST D-1, for tomorrow (D)
  scheduleDaily(BN_SNAPSHOT_TIME_IST, async () => {
    const tomorrow = istDateString(1);
    console.log(`[scheduler] firing snapshot-bn for ${tomorrow}`);
    try {
      await snapshotBn({ date: tomorrow });
    } catch (err) {
      console.error('[scheduler] snapshot-bn failed:', err instanceof Error ? err.message : err);
    }
  });

  // Xn plan snapshot at 23:30 IST D-1, for tomorrow (D)
  scheduleDaily(PLAN_SNAPSHOT_TIME_IST, async () => {
    const tomorrow = istDateString(1);
    console.log(`[scheduler] firing snapshot-plan for ${tomorrow}`);
    try {
      await snapshotPlan({ date: tomorrow });
    } catch (err) {
      console.error('[scheduler] snapshot-plan failed:', err instanceof Error ? err.message : err);
    }
  });

  // Xn fallback at 04:00 D0 — only captures if plan_snapshots is still empty
  // for today (i.e., the 23:30 D-1 run was missed).
  scheduleDaily(PLAN_FALLBACK_TIME_IST, async () => {
    const today = istDateString(0);
    try {
      await snapshotPlan({ date: today, onlyIfMissing: true });
    } catch (err) {
      console.error('[scheduler] snapshot-plan (04:00 fallback) failed:', err instanceof Error ? err.message : err);
    }
  });

  // T-30 polls. Each fires 30 min before its slot; records Xa + Ba for that slot.
  for (const slot of MORNING_BUCKETS) {
    const pollClock = pollTimeForSlot(slot);
    scheduleDaily(pollClock, async () => {
      const today = istDateString(0);
      console.log(`[scheduler] firing T-30 poll at ${pollClock} for slot ${today}@${slot}`);
      try {
        await pollAvailability({ date: today, pollTime: slot });
      } catch (err) {
        console.error(`[scheduler] poll ${slot} failed:`, err instanceof Error ? err.message : err);
      }
    });
  }

  const pollClocks = MORNING_BUCKETS.map(pollTimeForSlot);
  console.log(`[scheduler] started — bn@${BN_SNAPSHOT_TIME_IST}, plan@${PLAN_SNAPSHOT_TIME_IST} (fallback @${PLAN_FALLBACK_TIME_IST}), T-30 polls=[${pollClocks.join(', ')}] (all IST)`);
}

/**
 * Registers a job that fires every day at the given HH:MM IST. The first fire
 * is computed via setTimeout; subsequent fires use setInterval(24h).
 */
function scheduleDaily(hhmm: string, fn: () => Promise<void> | void): void {
  const delay = msUntilIstTime(hhmm);
  setTimeout(() => {
    runSafely(fn);
    setInterval(() => runSafely(fn), 24 * 60 * 60 * 1000);
  }, delay);
}

function runSafely(fn: () => Promise<void> | void): void {
  Promise.resolve()
    .then(fn)
    .catch(err => console.error('[scheduler] job threw:', err instanceof Error ? err.message : err));
}
