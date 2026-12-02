import express from 'express';
import { deriveHistory } from './derive';
import { listRuns } from '../jobs/job-runs';
import { getDb } from '../db';
import { isValidDate } from './config';
import { fetchDemand } from '../scheduler-client';
import { getSameHomeForDate, sameHomeSavings, hasServiceAccount } from '../sheets-client';

interface DemandRow { hub_id: number; time_bucket: string; count: number; }

// Short-TTL cache for today's live demand fetches across all hubs.
const LIVE_DEMAND_TTL_MS = 5 * 60 * 1000;
let liveDemandCache: { date: string; fetchedAt: number; rows: DemandRow[] } | null = null;

function todayIstString(): string {
  const ist = new Date(Date.now() + (5 * 60 + 30) * 60_000);
  return ist.toISOString().split('T')[0];
}

/**
 * For today's view, bookings move as the Scheduler auto-reschedules unfulfillable
 * slots. We can't just pull current demand — we'd under-report loss. Instead, use
 * the point-in-time demand_polls table: for each bucket, prefer the snapshot taken
 * AT that bucket's poll time (loss nailed down). For buckets that haven't happened
 * yet, use the most recent poll's view of that bucket (forward-projected demand).
 * Falls back to a live API fetch (cached 5 min) when no poll rows exist yet today.
 */
/**
 * Builds a per-slot same-home savings map keyed as `${hubId}|${bucket}`.
 * Pulls request_ids from demand_polls (latest poll per bucket), intersects with
 * the same-home sheet (request_ids that share a home per the sweeper), counts
 * the savings = sum of (group_size - 1) over groups found in that slot. Only
 * applied where there is a real match in the sheet.
 */
async function buildSameHomeMap(date: string): Promise<Map<string, number> | undefined> {
  if (!hasServiceAccount()) return undefined;
  let sheet;
  try {
    sheet = await getSameHomeForDate(date);
  } catch (err) {
    console.error('[history] same-home fetch failed:', err instanceof Error ? err.message : err);
    return undefined;
  }
  if (sheet.reqToGroup.size === 0) return new Map();
  const db = getDb();
  // Prefer demand_polls (has request_ids). Take latest poll per (hub, bucket).
  const rows = db.prepare(
    `SELECT hub_id, time_bucket, poll_time, request_ids
     FROM demand_polls
     WHERE date = ? AND request_ids IS NOT NULL`
  ).all(date) as Array<{ hub_id: number; time_bucket: string; poll_time: string; request_ids: string | null }>;
  const byKey = new Map<string, { poll_time: string; ids: string[] }>();
  for (const r of rows) {
    if (!r.request_ids) continue;
    const key = `${r.hub_id}|${r.time_bucket}`;
    const existing = byKey.get(key);
    if (!existing || r.poll_time > existing.poll_time) {
      byKey.set(key, { poll_time: r.poll_time, ids: r.request_ids.split(',').map(s => s.trim()).filter(Boolean) });
    }
  }
  // Fold to MORNING_BUCKETS by normalizeToBucket (same as derive does).
  const out = new Map<string, number>();
  for (const [rawKey, v] of byKey) {
    const [hubId, timeBucket] = rawKey.split('|');
    const bucket = normalizeToMorningBucket(timeBucket);
    if (!bucket) continue;
    const savings = sameHomeSavings(v.ids, sheet);
    if (savings > 0) {
      const k = `${hubId}|${bucket}`;
      out.set(k, (out.get(k) ?? 0) + savings);
    }
  }
  return out;
}

function normalizeToMorningBucket(timeStr: string): string | null {
  const m = timeStr.match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const mm = Number(m[2]);
  const mins = h * 60 + Math.floor(mm / 30) * 30;
  if (mins < 6 * 60 || mins > 10 * 60) return null;
  const bh = Math.floor(mins / 60);
  const bm = mins % 60;
  return `${bh < 10 ? '0' + bh : bh}:${bm === 0 ? '00' : '30'}`;
}

async function buildTodayDemand(date: string): Promise<DemandRow[]> {
  const db = getDb();
  const polled = db.prepare(
    `SELECT hub_id, time_bucket, poll_time, count FROM demand_polls WHERE date = ?`
  ).all(date) as Array<{ hub_id: number; time_bucket: string; poll_time: string; count: number }>;

  if (polled.length > 0) {
    // Pick row with largest poll_time AT or BEFORE time_bucket if any, else
    // largest poll_time overall (forward-projection for future buckets).
    const bestPerBucket = new Map<string, { poll_time: string; count: number }>();
    for (const r of polled) {
      const key = `${r.hub_id}|${r.time_bucket}`;
      const atOrBefore = r.poll_time <= r.time_bucket;
      const current = bestPerBucket.get(key);
      if (!current) { bestPerBucket.set(key, r); continue; }
      const currentAtOrBefore = current.poll_time <= r.time_bucket;
      // Prefer rows polled at-or-before the bucket (final for that slot).
      if (atOrBefore && !currentAtOrBefore) { bestPerBucket.set(key, r); continue; }
      if (atOrBefore === currentAtOrBefore && r.poll_time > current.poll_time) { bestPerBucket.set(key, r); }
    }
    const out: DemandRow[] = [];
    for (const [key, v] of bestPerBucket) {
      const [hub_id, time_bucket] = key.split('|');
      out.push({ hub_id: Number(hub_id), time_bucket, count: v.count });
    }
    return out;
  }

  // No polls yet today — fall back to a cached live fetch so the user sees
  // something. This is the 06:00-IST-exactly window.
  if (liveDemandCache && liveDemandCache.date === date && Date.now() - liveDemandCache.fetchedAt < LIVE_DEMAND_TTL_MS) {
    return liveDemandCache.rows;
  }
  const hubs = db.prepare('SELECT DISTINCT hub_id FROM plan_snapshots WHERE date = ?').all(date) as Array<{ hub_id: number }>;
  const out: DemandRow[] = [];
  for (const { hub_id } of hubs) {
    try {
      const d = await fetchDemand(hub_id, date);
      for (const [time_bucket, slot] of Object.entries(d)) {
        if (slot && typeof slot.count === 'number' && slot.count > 0) {
          out.push({ hub_id, time_bucket, count: slot.count });
        }
      }
    } catch (err) {
      console.error(`[history/live-demand] hub ${hub_id} failed:`, err instanceof Error ? err.message : err);
    }
  }
  liveDemandCache = { date, fetchedAt: Date.now(), rows: out };
  return out;
}

export function createHistoryRouter(requireAuth: (req: express.Request, res: express.Response) => unknown | null): express.Router {
  const router = express.Router();

  // Single-day history (plan vs actual, city → hub → buckets)
  router.get('/', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const date = String(req.query.date ?? '');
    if (!isValidDate(date)) {
      res.status(400).json({ error: 'Invalid date. Expected YYYY-MM-DD.' });
      return;
    }
    const city = typeof req.query.city === 'string' ? req.query.city : undefined;
    try {
      // Today: assemble demand from demand_polls (point-in-time) with fallback to
      // a live API fetch. Final demand_snapshots only exist at D+1 00:30.
      const isToday = date === todayIstString();
      const demandOverride = isToday ? await buildTodayDemand(date) : undefined;
      // Full poll timeline so derive can compute reschedule = sum of drops.
      const demandPollsOverride = isToday
        ? (getDb().prepare(
            `SELECT hub_id, poll_time, time_bucket, count FROM demand_polls WHERE date = ?`
          ).all(date) as Array<{ hub_id: number; poll_time: string; time_bucket: string; count: number }>)
        : undefined;
      const sameHomeOverride = await buildSameHomeMap(date);
      const data = deriveHistory({
        date,
        cityFilter: city,
        demandOverride,
        demandPollsOverride,
        sameHomeOverride,
        allowInProgress: !!demandOverride,
      });
      res.json({ date, data, live: !!demandOverride });
    } catch (err) {
      console.error('[history] derive failed:', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Range rollup. groupBy=day (default), hub, or city.
  router.get('/range', (req, res) => {
    if (!requireAuth(req, res)) return;
    const from = String(req.query.from ?? '');
    const to = String(req.query.to ?? '');
    const groupBy = (req.query.groupBy as string) || 'day';
    if (!isValidDate(from) || !isValidDate(to)) {
      res.status(400).json({ error: 'Invalid from/to. Expected YYYY-MM-DD.' });
      return;
    }
    if (from > to) {
      res.status(400).json({ error: '`from` must be <= `to`' });
      return;
    }
    if (!['day', 'hub', 'city'].includes(groupBy)) {
      res.status(400).json({ error: 'Invalid groupBy. One of: day, hub, city.' });
      return;
    }

    try {
      const dates = enumerateDates(from, to);
      const allCities = dates.map(d => ({ date: d, cities: deriveHistory({ date: d }) }));

      if (groupBy === 'day') {
        const rows = allCities.map(({ date, cities }) => {
          let bn = 0, ba = 0, ca = 0, sr = 0, cdl = 0, fulfilled = 0;
          for (const c of cities) for (const h of c.hubs) {
            bn += h.bn; ba += h.ba; ca += h.ca; sr += h.sr; cdl += h.cdl;
            fulfilled += h.fulfilled;
          }
          return { date, bn, ba, ca, sr, cdl, fulfilled };
        });
        res.json({ from, to, groupBy, rows });
        return;
      }

      type RollupKey = string;
      const byKey = new Map<RollupKey, {
        key: RollupKey;
        label: string;
        cityName?: string;
        hubId?: number;
        daysWithData: number;
        bn: number; ba: number; ca: number; sr: number; cdl: number; fulfilled: number;
      }>();

      for (const { cities } of allCities) {
        const seenKeys = new Set<RollupKey>();
        for (const c of cities) {
          for (const h of c.hubs) {
            const key = groupBy === 'hub' ? `${h.hubId}` : c.cityName;
            const label = groupBy === 'hub' ? h.hubName : c.cityName;
            let row = byKey.get(key);
            if (!row) {
              row = {
                key, label,
                cityName: c.cityName,
                hubId: groupBy === 'hub' ? h.hubId : undefined,
                daysWithData: 0,
                bn: 0, ba: 0, ca: 0, sr: 0, cdl: 0, fulfilled: 0,
              };
              byKey.set(key, row);
            }
            row.bn += h.bn; row.ba += h.ba; row.ca += h.ca; row.sr += h.sr;
            row.cdl += h.cdl; row.fulfilled += h.fulfilled;
            seenKeys.add(key);
          }
        }
        for (const k of seenKeys) {
          const r = byKey.get(k)!;
          r.daysWithData++;
        }
      }

      const rows = [...byKey.values()].sort((a, b) => {
        if (a.cdl !== b.cdl) return b.cdl - a.cdl;
        return a.label.localeCompare(b.label);
      });
      res.json({ from, to, groupBy, rows });
    } catch (err) {
      console.error('[history] range failed:', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Per-medic reliability across a date range.
  // Planned = distinct dates where medic is on S1/P1, is_off=0, and not camp-duty in plan_snapshots.
  // Present = planned dates where at least one poll has is_off=0, not camp-duty, and on-shift.
  router.get('/medics', (req, res) => {
    if (!requireAuth(req, res)) return;
    const from = String(req.query.from ?? '');
    const to = String(req.query.to ?? '');
    const cityFilter = typeof req.query.city === 'string' ? req.query.city : undefined;
    if (!isValidDate(from) || !isValidDate(to)) {
      res.status(400).json({ error: 'Invalid from/to. Expected YYYY-MM-DD.' });
      return;
    }
    if (from > to) {
      res.status(400).json({ error: '`from` must be <= `to`' });
      return;
    }

    try {
      const db = getDb();
      // Plan: medics with S1 or P1 (S4) flag and is_off=0, not camp-duty on given date.
      const planSql = `
        SELECT p.medic_id, p.medic_name, p.date, p.hub_id, h.city_name, h.hub_name
        FROM plan_snapshots p
        LEFT JOIN hub_dim h ON h.hub_id = p.hub_id
        WHERE p.date BETWEEN ? AND ?
          AND p.is_off = 0 AND p.is_active = 1 AND p.is_camp_duty = 0
          AND (json_extract(p.shift_tags_json, '$.S1') = 1 OR json_extract(p.shift_tags_json, '$.S4') = 1)
      `;
      const planned = db.prepare(planSql).all(from, to) as Array<{
        medic_id: number; medic_name: string; date: string; hub_id: number;
        city_name: string; hub_name: string;
      }>;

      // Present: for each (medic, date) in plan, was there any poll with is_off=0, not camp-duty, on-shift?
      const pollSql = `
        SELECT medic_id, date, poll_time, is_off, is_camp_duty, shift_tags_json
        FROM availability_polls
        WHERE date BETWEEN ? AND ?
      `;
      const polls = db.prepare(pollSql).all(from, to) as Array<{
        medic_id: number; date: string; poll_time: string;
        is_off: number; is_camp_duty: number; shift_tags_json: string;
      }>;

      // Index polls by (medic_id|date) → was present in any on-shift poll?
      const presentSet = new Set<string>();
      const partialSet = new Set<string>();  // polled but went off at some bucket
      const presenceBuckets = new Map<string, Set<string>>();  // medic|date → buckets present
      for (const p of polls) {
        const key = `${p.medic_id}|${p.date}`;
        let tags: Record<string, boolean> = {};
        try { tags = JSON.parse(p.shift_tags_json) || {}; } catch { /* ignore */ }
        const onShift = (tags.S1 || tags.S4) && p.is_off === 0 && p.is_camp_duty === 0;
        if (onShift) {
          presentSet.add(key);
          const s = presenceBuckets.get(key) ?? new Set<string>();
          s.add(p.poll_time);
          presenceBuckets.set(key, s);
        } else if (tags.S1 || tags.S4) {
          // planned but off at this bucket
          partialSet.add(key);
        }
      }

      // Aggregate per medic
      const byMedic = new Map<number, {
        medicId: number;
        medicName: string;
        hubsWorked: Set<string>;
        cityCounts: Map<string, number>;
        plannedDates: Set<string>;
        presentDates: Set<string>;
        partialDates: Set<string>;
        missedDates: string[];
      }>();

      for (const row of planned) {
        if (cityFilter && row.city_name !== cityFilter) continue;
        let m = byMedic.get(row.medic_id);
        if (!m) {
          m = {
            medicId: row.medic_id,
            medicName: row.medic_name,
            hubsWorked: new Set<string>(),
            cityCounts: new Map<string, number>(),
            plannedDates: new Set<string>(),
            presentDates: new Set<string>(),
            partialDates: new Set<string>(),
            missedDates: [],
          };
          byMedic.set(row.medic_id, m);
        }
        m.hubsWorked.add(row.hub_name);
        m.cityCounts.set(row.city_name, (m.cityCounts.get(row.city_name) ?? 0) + 1);
        m.plannedDates.add(row.date);
        const key = `${row.medic_id}|${row.date}`;
        if (presentSet.has(key)) m.presentDates.add(row.date);
        if (partialSet.has(key) && presentSet.has(key)) m.partialDates.add(row.date);
      }

      const out = [...byMedic.values()].map(m => {
        const plannedDays = m.plannedDates.size;
        const presentDays = m.presentDates.size;
        const missedDays = plannedDays - presentDays;
        const partialDays = m.partialDates.size;
        const reliability = plannedDays === 0 ? null : presentDays / plannedDays;
        const missedList = [...m.plannedDates].filter(d => !m.presentDates.has(d)).sort();
        const primaryCity = mostCommonCity(m.cityCounts);
        return {
          medicId: m.medicId,
          medicName: m.medicName,
          primaryCity,
          hubs: [...m.hubsWorked].sort(),
          plannedDays,
          presentDays,
          missedDays,
          partialDays,
          reliability,
          missedDates: missedList,
        };
      }).sort((a, b) => {
        if (a.missedDays !== b.missedDays) return b.missedDays - a.missedDays;
        if ((a.reliability ?? 1) !== (b.reliability ?? 1)) return (a.reliability ?? 1) - (b.reliability ?? 1);
        return a.medicName.localeCompare(b.medicName);
      });

      res.json({ from, to, cityFilter: cityFilter ?? null, rows: out });
    } catch (err) {
      console.error('[history] medics failed:', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Data-completeness status — which jobs ran for a date, counts per table
  router.get('/status', (req, res) => {
    if (!requireAuth(req, res)) return;
    const date = String(req.query.date ?? '');
    if (!isValidDate(date)) {
      res.status(400).json({ error: 'Invalid date. Expected YYYY-MM-DD.' });
      return;
    }
    try {
      const db = getDb();
      const planCount = (db.prepare('SELECT COUNT(*) AS n FROM plan_snapshots WHERE date=?').get(date) as { n: number }).n;
      const pollCount = (db.prepare('SELECT COUNT(DISTINCT poll_time) AS n FROM availability_polls WHERE date=?').get(date) as { n: number }).n;
      const demandCount = (db.prepare('SELECT COUNT(*) AS n FROM demand_snapshots WHERE date=?').get(date) as { n: number }).n;
      const runs = listRuns(date);
      res.json({ date, planCount, pollBucketsPresent: pollCount, demandCount, runs });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  return router;
}

function mostCommonCity(counts: Map<string, number>): string | null {
  let best: string | null = null;
  let bestCount = 0;
  for (const [k, v] of counts) {
    if (v > bestCount) { best = k; bestCount = v; }
  }
  return best;
}

function enumerateDates(from: string, to: string): string[] {
  const out: string[] = [];
  let cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (cursor <= end) {
    out.push(cursor.toISOString().split('T')[0]);
    cursor = new Date(cursor.getTime() + 24 * 60 * 60 * 1000);
  }
  return out;
}
