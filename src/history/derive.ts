// Combined Demand Loss (CDL) — v1 — Sh ignored.
//
// Per slot t:
//   Xn(t) = count of roster medics (is_active && !is_off) at D-1 23:30 / 04:00 D0
//   Sn(t) = Xn(t)                                                       (invariant)
//   Bn(t) = bookings captured at D-1 23:00                              (denominator for Ca)
//   Xa(t) = count of medics present at T-30 min poll for slot t
//   Ba(t) = bookings observed at T-30 min poll for slot t
//   Ca(t) = max(0, Bn(t) - Ba(t))                                       (cancellations)
//   Sr(t) = max(0, Xn(t) - Xa(t))                                       (shrinkage)
//   CDL(t)= max(0, Ba(t) - Xa(t))                                       (demand loss)
//
// One medic = one pickup per slot. Day totals = sum over the 9 morning slots.

import { getDb } from '../db';
import { MORNING_BUCKETS, isValidDate } from './config';
import { isMedicWorkingDay, type MedicDayState } from './shift-filter';

export interface BucketMetric {
  bucket: string;            // slot time HH:MM (06:00 ... 10:00)
  xn: number;                // plan roster (Xn) — medic head-count
  sn: number;                // slots opened = xn
  bn: number;                // bookings at 23:00 D-1
  xa: number;                // actual medics at T-30
  ba: number;                // actual bookings at T-30
  ca: number;                // cancellations = max(0, bn - ba)
  sr: number;                // shrinkage = max(0, xn - xa)
  cdl: number;               // combined demand loss = max(0, ba - xa)
  fulfilled: number;         // min(ba, xa)
  /** Medic ids in Xn (on the roster, not off). */
  planMedicIds: number[];
  /** Medic ids present at T-30 poll. */
  actualMedicIds: number[];
  /** Xn minus Xa — names for ops to call. Empty when pollMissing. */
  absentMedicIds: number[];
  absentMedicNamesAtBucket: string[];
  /** No poll row for this slot — cdl/xa unknown, reported 0. */
  pollMissing: boolean;
  /** Xa/cdl carried forward from the most recent earlier poll today (absence
   *  is typically shift-wide). Used mid-morning to project later slots. */
  projected: boolean;
}

export interface AbsentMedic {
  medicId: number;
  medicName: string;
}

export interface HubHistoryRow {
  hubId: number;
  hubName: string;
  cityName: string;
  slotsPerMedic: number;
  xn: number;                   // sum of slot Xn (equal across morning = Xn × 9? no — per-slot Xn can differ; sum here)
  xa: number;                   // avg across buckets, rounded
  bn: number;
  ba: number;
  ca: number;
  sr: number;
  cdl: number;
  fulfilled: number;
  buckets: BucketMetric[];
  absentMedics: AbsentMedic[];
  dataStatus: DataStatus;
}

export interface CityHistory {
  cityName: string;
  hubs: HubHistoryRow[];
}

export type DataStatus =
  | 'ok'                 // plan + all 9 polls + demand present
  | 'polls_incomplete'   // plan + some polls + demand
  | 'polls_missing'      // plan + zero polls  (execution loss unknown)
  | 'plan_missing'       // no plan snapshot (pre-launch or cron miss)
  | 'reconstructed_plan' // plan is backfilled, not live-at-2330
  | 'day_in_progress';   // demand not finalised yet (today)

interface PlanRow {
  hub_id: number;
  medic_id: number;
  medic_name: string;
  shift_tags_json: string;
  is_off: number;
  is_active: number;
  is_camp_duty: number;
  slots_per_medic: number;
  source: string;
}

interface PollRow {
  hub_id: number;
  poll_time: string;
  medic_id: number;
  medic_name: string;
  shift_tags_json: string;
  is_off: number;
  is_active: number;
  is_camp_duty: number;
  slots_per_medic: number;
}

interface DemandRow {
  hub_id: number;
  time_bucket: string;
  count: number;
}

interface HubDimRow {
  hub_id: number;
  hub_name: string;
  city_name: string;
  slots_per_medic: number;
}

export interface DemandPollPoint {
  hub_id: number;
  time_bucket: string;
  poll_time: string;
  count: number;
}

export interface DeriveOptions {
  date: string;
  cityFilter?: string;
  /** If true, include today's data even though demand snapshot isn't final. */
  allowInProgress?: boolean;
  /** Override demand rows (used for today's live demand before the D+1 snapshot). */
  demandOverride?: DemandRow[];
  /** Full poll-by-poll demand timeline (for computing reschedule = sum of drops). */
  demandPollsOverride?: DemandPollPoint[];
  /** Per-slot same-home savings, keyed as `${hubId}|${bucket}`.
   *  effective_bookings = bookings - sameHome. Only populated for slots where
   *  we actually found same-home groups in the sweeper sheet. */
  sameHomeOverride?: Map<string, number>;
}

export function deriveHistory(opts: DeriveOptions): CityHistory[] {
  if (!isValidDate(opts.date)) throw new Error(`Invalid date: ${opts.date}`);
  const db = getDb();

  const planRows = db.prepare(
    `SELECT hub_id, medic_id, medic_name, shift_tags_json, is_off, is_active, is_camp_duty, slots_per_medic, source
     FROM plan_snapshots WHERE date = ?`
  ).all(opts.date) as PlanRow[];

  const pollRows = db.prepare(
    `SELECT hub_id, poll_time, medic_id, medic_name, shift_tags_json, is_off, is_active, is_camp_duty, slots_per_medic
     FROM availability_polls WHERE date = ?`
  ).all(opts.date) as PollRow[];

  const demandRows = opts.demandOverride ?? (db.prepare(
    `SELECT hub_id, time_bucket, count FROM demand_snapshots WHERE date = ?`
  ).all(opts.date) as DemandRow[]);

  const hubDimRows = db.prepare(
    `SELECT hub_id, hub_name, city_name, slots_per_medic FROM hub_dim`
  ).all() as HubDimRow[];

  // Collect every hub that has ANY row for this date.
  const hubIds = new Set<number>();
  planRows.forEach(r => hubIds.add(r.hub_id));
  pollRows.forEach(r => hubIds.add(r.hub_id));
  demandRows.forEach(r => hubIds.add(r.hub_id));

  const hubDimById = new Map(hubDimRows.map(r => [r.hub_id, r]));
  const planByHub = groupBy(planRows, r => r.hub_id);
  const pollsByHub = groupBy(pollRows, r => r.hub_id);
  const demandByHub = groupBy(demandRows, r => r.hub_id);
  const demandPollsByHub = groupBy(opts.demandPollsOverride ?? [], r => r.hub_id);

  const cityMap = new Map<string, HubHistoryRow[]>();

  for (const hubId of hubIds) {
    const dim = hubDimById.get(hubId);
    if (!dim) continue;
    if (opts.cityFilter && dim.city_name !== opts.cityFilter) continue;
    if (isTestHubName(dim.hub_name)) continue; // drop Test/Demo/Dummy hubs

    const row = computeHubRow(
      dim,
      (planByHub.get(hubId) ?? []).filter(r => !isTestMedicName(r.medic_name)),
      (pollsByHub.get(hubId) ?? []).filter(r => !isTestMedicName(r.medic_name)),
      demandByHub.get(hubId) ?? [],
      demandPollsByHub.get(hubId) ?? [],
      opts
    );
    const list = cityMap.get(dim.city_name) ?? [];
    list.push(row);
    cityMap.set(dim.city_name, list);
  }

  const out: CityHistory[] = [];
  for (const [cityName, hubs] of cityMap) {
    hubs.sort(hubSortComparator);
    out.push({ cityName, hubs });
  }
  // Worst cities first — cdl desc, then name for stable order when tied.
  out.sort((a, b) => {
    const la = a.hubs.reduce((s, h) => s + h.cdl, 0);
    const lb = b.hubs.reduce((s, h) => s + h.cdl, 0);
    if (la !== lb) return lb - la;
    return a.cityName.localeCompare(b.cityName);
  });
  return out;
}

function computeHubRow(
  dim: HubDimRow,
  plan: PlanRow[],
  polls: PollRow[],
  demand: DemandRow[],
  demandPolls: DemandPollPoint[],
  opts: DeriveOptions
): HubHistoryRow {
  const slotsPerMedic = dim.slots_per_medic;

  // Plan: medics scheduled to work today (active AND not off). Same set for every
  // morning bucket. Shift tags ignored — a medic on the roster counts toward
  // morning plan capacity regardless of declared shift window.
  const planOnShift = plan.filter(r => isMedicWorkingDay(rowToState(r)));
  const planMedicIds = planOnShift.map(r => r.medic_id);
  const planNameById = new Map(plan.map(r => [r.medic_id, r.medic_name]));

  // Demand folded to morning 30-min buckets
  const demandByBucket = new Map<string, number>();
  for (const b of MORNING_BUCKETS) demandByBucket.set(b, 0);
  for (const row of demand) {
    const bucket = normalizeToBucket(row.time_bucket);
    if (bucket) demandByBucket.set(bucket, (demandByBucket.get(bucket) ?? 0) + row.count);
  }

  // Ba per slot = count from the T-30 poll for that slot (poll_time === bucket).
  // If the T-30 poll for this bucket hasn't fired yet (future slot), fall back
  // to the latest earlier poll's reading for this bucket (projection).
  const baByBucket = new Map<string, number>();
  for (const b of MORNING_BUCKETS) baByBucket.set(b, 0);
  const pollsByBucketForDemand = new Map<string, Array<{ poll_time: string; count: number }>>();
  for (const p of demandPolls) {
    const bucket = normalizeToBucket(p.time_bucket);
    if (!bucket) continue;
    const list = pollsByBucketForDemand.get(bucket) ?? [];
    list.push({ poll_time: p.poll_time, count: p.count });
    pollsByBucketForDemand.set(bucket, list);
  }
  for (const [bucket, list] of pollsByBucketForDemand) {
    // Prefer the row whose poll_time === bucket (the T-30 reading for this slot).
    const exact = list.find(p => p.poll_time === bucket);
    if (exact) { baByBucket.set(bucket, exact.count); continue; }
    // Otherwise latest poll_time we have (projection for a future slot).
    list.sort((a, b) => a.poll_time.localeCompare(b.poll_time));
    baByBucket.set(bucket, list[list.length - 1].count);
  }

  // Polls (Xa source) indexed by slot. poll_time in availability_polls is the
  // slot being measured (not wall-clock — scheduler stores slot).
  const pollsByBucket = new Map<string, PollRow[]>();
  for (const p of polls) {
    const list = pollsByBucket.get(p.poll_time) ?? [];
    list.push(p);
    pollsByBucket.set(p.poll_time, list);
  }

  const buckets: BucketMetric[] = [];
  let totalCdl = 0;
  let totalCa = 0;
  let totalSr = 0;
  let totalBn = 0;
  let totalBa = 0;
  let totalXa = 0;
  let totalFulfilled = 0;
  const absentIdsOverall = new Set<number>();
  // Carry forward Xa for projection when a later slot's poll hasn't run yet.
  let lastActualIds: number[] | null = null;

  for (const bucket of MORNING_BUCKETS) {
    const xn = planMedicIds.length;
    const sn = xn;
    const bn = demandByBucket.get(bucket) ?? 0;  // demand_snapshots = Bn
    const ba = baByBucket.get(bucket) ?? 0;
    const bucketPolls = pollsByBucket.get(bucket);
    const pollMissing = !bucketPolls || bucketPolls.length === 0;

    let actualIds: number[];
    let projected = false;
    if (!pollMissing) {
      actualIds = (bucketPolls ?? [])
        .filter(p => isMedicWorkingDay(rowToState(p)))
        .map(p => p.medic_id);
      lastActualIds = actualIds;
    } else if (lastActualIds) {
      actualIds = lastActualIds;
      projected = true;
    } else {
      actualIds = [];
    }
    const xa = actualIds.length;
    const haveSignal = !pollMissing || projected;

    // CDL math per V1 definition. When we have no actual signal, treat Xa = Xn
    // (best-case) so CDL falls back to a plan-ceiling floor.
    const xaForLoss = haveSignal ? xa : xn;
    const cdl = Math.max(0, ba - xaForLoss);
    const fulfilled = Math.min(ba, xaForLoss);
    // Ca only meaningful when we've observed Ba at T-30. Without a poll we
    // can't distinguish "all cancelled" from "not yet measured" — report 0.
    const baObserved = !pollMissing || projected;
    const ca = baObserved ? Math.max(0, bn - ba) : 0;
    const sr = haveSignal ? Math.max(0, xn - xa) : 0;

    const planSet = new Set(planMedicIds);
    const actualSet = new Set(actualIds);
    const absentIds = haveSignal ? [...planSet].filter(id => !actualSet.has(id)) : [];
    absentIds.forEach(id => absentIdsOverall.add(id));
    const absentNamesAtBucket = absentIds.map(id => {
      const nm = planNameById.get(id) ?? '';
      return nm ? `${nm} (${id})` : `(${id})`;
    });

    buckets.push({
      bucket,
      xn,
      sn,
      bn,
      xa: haveSignal ? xa : xn,
      ba,
      ca,
      sr,
      cdl,
      fulfilled,
      planMedicIds,
      actualMedicIds: actualIds,
      absentMedicIds: absentIds,
      absentMedicNamesAtBucket: absentNamesAtBucket,
      pollMissing,
      projected,
    });

    totalCdl += cdl;
    totalCa += ca;
    totalSr += sr;
    totalBn += bn;
    totalBa += ba;
    totalXa += haveSignal ? xa : xn;
    totalFulfilled += fulfilled;
  }

  const avgXa = Math.round(totalXa / MORNING_BUCKETS.length);

  const dataStatus = computeStatus(plan, polls, demand, opts);
  const absentMedics: AbsentMedic[] = [...absentIdsOverall]
    .map(id => ({ medicId: id, medicName: planNameById.get(id) ?? '' }))
    .filter(m => m.medicName !== '')
    .sort((a, b) => a.medicName.localeCompare(b.medicName));

  return {
    hubId: dim.hub_id,
    hubName: dim.hub_name,
    cityName: dim.city_name,
    slotsPerMedic,
    xn: planMedicIds.length * MORNING_BUCKETS.length, // total roster-slots for the morning
    xa: avgXa,
    bn: totalBn,
    ba: totalBa,
    ca: totalCa,
    sr: totalSr,
    cdl: totalCdl,
    fulfilled: totalFulfilled,
    buckets,
    absentMedics,
    dataStatus,
  };
}

function computeStatus(
  plan: PlanRow[],
  polls: PollRow[],
  demand: DemandRow[],
  opts: DeriveOptions
): DataStatus {
  if (plan.length === 0) return 'plan_missing';
  const pollBucketCount = new Set(polls.map(p => p.poll_time)).size;
  const isToday = opts.date === todayIst();
  if (isToday && demand.length === 0 && !opts.allowInProgress) return 'day_in_progress';
  if (pollBucketCount === 0) return 'polls_missing';
  if (plan.some(r => r.source === 'reconstructed')) return 'reconstructed_plan';
  if (pollBucketCount < MORNING_BUCKETS.length) return 'polls_incomplete';
  return 'ok';
}

function todayIst(): string {
  const ist = new Date(Date.now() + (5 * 60 + 30) * 60_000);
  return ist.toISOString().split('T')[0];
}

function hubSortComparator(a: HubHistoryRow, b: HubHistoryRow): number {
  if (a.cdl !== b.cdl) return b.cdl - a.cdl;
  return a.hubName.localeCompare(b.hubName);
}

const TEST_NAME_RE = /\b(test|testing|dummy|demo|sample|qa)\b/i;
function isTestHubName(name: string): boolean {
  return TEST_NAME_RE.test(name || '');
}
function isTestMedicName(name: string): boolean {
  return TEST_NAME_RE.test(name || '');
}

function groupBy<T, K>(items: T[], keyOf: (t: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const item of items) {
    const k = keyOf(item);
    const list = out.get(k) ?? [];
    list.push(item);
    out.set(k, list);
  }
  return out;
}

function rowToState(row: { shift_tags_json: string; is_off: number; is_active: number; is_camp_duty?: number }): MedicDayState {
  return {
    shiftTags: safeParseTags(row.shift_tags_json),
    isOff: row.is_off === 1,
    isActive: row.is_active === 1,
    isCampDuty: row.is_camp_duty === 1,
  };
}

function safeParseTags(json: string): Record<string, boolean> {
  try {
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeToBucket(timeStr: string): string | null {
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
