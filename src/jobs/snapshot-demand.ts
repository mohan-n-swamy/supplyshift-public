// Captures final demand for each hub for a date. Only buckets in 06:00-10:00
// are persisted. Run at D+1 00:30 IST.

import { getDb } from '../db';
import { fetchAllHubsWithMedics, fetchAllDemand } from './fetch-all';
import { startJob, finishJob, failJob, skipJob, isJobRunning } from './job-runs';
import { MORNING_BUCKETS, isValidDate } from '../history/config';

const JOB = 'snapshot-demand';

export interface SnapshotDemandOptions {
  date: string;
}

function bucketWithinMorning(timeStr: string): boolean {
  // time_bucket values from the API look like "06:30", "07:15" etc. We accept
  // any timestamp at or after 06:00 and before 10:01 so 15-min granular keys
  // (e.g. "07:15") still get captured.
  if (!/^\d{2}:\d{2}$/.test(timeStr)) return false;
  const [h, m] = timeStr.split(':').map(Number);
  const mins = h * 60 + m;
  return mins >= 6 * 60 && mins <= 10 * 60;
}

export async function snapshotDemand(opts: SnapshotDemandOptions): Promise<number> {
  if (!isValidDate(opts.date)) throw new Error(`Invalid date: ${opts.date}`);
  if (isJobRunning(JOB)) {
    skipJob({ jobName: JOB, targetDate: opts.date }, 'previous snapshot-demand still running');
    return 0;
  }

  const runId = startJob({ jobName: JOB, targetDate: opts.date });
  try {
    const hubs = await fetchAllHubsWithMedics(opts.date);
    const demandByHub = await fetchAllDemand(hubs, opts.date);
    const db = getDb();

    const insertDemand = db.prepare(
      `INSERT OR REPLACE INTO demand_snapshots (date, hub_id, time_bucket, count, captured_at)
       VALUES (?, ?, ?, ?, ?)`
    );

    const now = Date.now();
    let written = 0;
    const write = db.transaction(() => {
      for (const [hubId, demand] of demandByHub) {
        for (const [timeStr, slot] of Object.entries(demand)) {
          if (!bucketWithinMorning(timeStr)) continue;
          insertDemand.run(opts.date, hubId, timeStr, slot.count, now);
          written++;
        }
      }
    });
    write();

    finishJob(runId, written);
    console.log(`[${JOB}] date=${opts.date} hubs_with_demand=${demandByHub.size} rows=${written}`);
    return written;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    failJob(runId, message);
    throw err;
  }
}

// Fold demand counts into MORNING_BUCKETS half-hour windows.
// A booking at "07:15" counts against the 07:00 bucket (30-min window).
export function foldDemandToBuckets(
  raw: Array<{ time_bucket: string; count: number }>
): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(MORNING_BUCKETS.map(b => [b, 0]));
  for (const row of raw) {
    const bucket = normalizeToBucket(row.time_bucket);
    if (bucket && bucket in out) out[bucket] += row.count;
  }
  return out;
}

function normalizeToBucket(timeStr: string): string | null {
  const m = timeStr.match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const mm = Number(m[2]);
  // round DOWN to nearest 30 min
  const mins = h * 60 + Math.floor(mm / 30) * 30;
  if (mins < 6 * 60 || mins > 10 * 60) return null;
  const bh = Math.floor(mins / 60);
  const bm = mins % 60;
  return `${bh < 10 ? '0' + bh : bh}:${bm === 0 ? '00' : '30'}`;
}

// CLI ————————————————————————————————————————————————————————————————
if (require.main === module) {
  const { loadJobBootstrap } = require('./bootstrap');
  loadJobBootstrap();
  (async () => {
    const args = process.argv.slice(2);
    const date = args.find(a => a.startsWith('--date='))?.split('=')[1];
    if (!date) {
      console.error('Usage: snapshot-demand --date=YYYY-MM-DD');
      process.exit(1);
    }
    try {
      const n = await snapshotDemand({ date });
      console.log(`Wrote ${n} rows.`);
      process.exit(0);
    } catch (err) {
      console.error('Failed:', err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  })();
}
