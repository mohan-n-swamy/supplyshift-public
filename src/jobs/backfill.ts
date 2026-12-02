// First-deploy backfill for up to N days. Only fills demand_snapshots and
// plan_snapshots labelled as 'reconstructed' — polls cannot be reconstructed.
//
// Triggers only when plan_snapshots table is empty. Subsequent boots are no-ops.

import { getDb } from '../db';
import { snapshotPlan } from './snapshot-plan';
import { snapshotDemand } from './snapshot-demand';
import { istDateString } from '../history/config';

export async function runBackfill(days: number): Promise<void> {
  const db = getDb();
  const existing = (db.prepare('SELECT COUNT(*) AS n FROM plan_snapshots').get() as { n: number }).n;
  if (existing > 0) {
    console.log('[backfill] plan_snapshots not empty — skipping backfill');
    return;
  }
  console.log(`[backfill] seeding last ${days} days of plan (reconstructed) + demand`);

  for (let offset = 1; offset <= days; offset++) {
    const date = istDateString(-offset);
    try {
      await snapshotPlan({ date, source: 'reconstructed' });
    } catch (err) {
      console.error(`[backfill] plan ${date} failed:`, err instanceof Error ? err.message : err);
    }
    try {
      await snapshotDemand({ date });
    } catch (err) {
      console.error(`[backfill] demand ${date} failed:`, err instanceof Error ? err.message : err);
    }
  }
  console.log('[backfill] done');
}
