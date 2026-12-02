// Overbookings pure compute + live fetch.
// Spec: overbooking = max(0, booked_in_slot − f_medics) per 15-min fasting slot.
// Capacity = F Medics headcount (1 order per medic per slot) — NOT medics×slots_per_medic.

import { CITIES, SHIFT_WINDOWS } from './config';
import { fetchHubs, fetchSpecialists, fetchDemand } from './scheduler-client';
import type {
  DemandData,
  DemandSlot,
  FieldSpecialist,
  ShiftCalendarDay,
  OverbookedSlot,
  OverbookedHub,
  OverbookedCity,
  OverbookingsResponse,
} from './types';

export interface OverbookingsCacheEntry {
  data: OverbookingsResponse;
  fetchedAt: number;
}

const cacheByDate = new Map<string, OverbookingsCacheEntry>();
const CACHE_TTL = 30 * 60 * 1000;

export function getOverbookingsCacheAge(date: string): number | null {
  const entry = cacheByDate.get(date);
  return entry ? Date.now() - entry.fetchedAt : null;
}

function parseTimeToMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

function deriveCanonicalShiftTags(dayCal: ShiftCalendarDay | undefined): Record<string, boolean> {
  if (!dayCal) return {};
  return {
    S1: !!dayCal.is_shift_one,
    S2: !!dayCal.is_shift_two,
    S3: !!dayCal.is_shift_three,
    S4: !!dayCal.is_shift_four,
    S5: !!dayCal.is_shift_five,
  };
}

function isOnCampDuty(dayCal: ShiftCalendarDay | undefined): boolean {
  const c = dayCal?.camp_shift_tags;
  if (!c) return false;
  return !!(c.S1 || c.S2 || c.S3);
}

/** Count active fasting medics (S1+P1/S4) — same definition as Hub Details F Medics. */
export function countFastingMedics(medics: FieldSpecialist[], date: string, fastingShifts: string[]): number {
  let n = 0;
  for (const m of medics) {
    if (!m.is_active) continue;
    const dayCal = m.shift_calendar?.find((c: ShiftCalendarDay) => c.calendar_date === date);
    if (!dayCal || dayCal.is_off) continue;
    if (isOnCampDuty(dayCal)) continue;
    const tags = deriveCanonicalShiftTags(dayCal);
    if (fastingShifts.some(s => tags[s])) n++;
  }
  return n;
}

/**
 * Per-slot overbooking rows for one hub.
 * Emits a row only when booked > fMedics. Lists ALL request IDs in the slot.
 * Overbooking math uses slot.count; request_ids may lag count (API inconsistency).
 */
export function computeOverbookedSlots(
  fMedics: number,
  demand: DemandData,
  startTime: string,
  endTime: string,
): OverbookedSlot[] {
  const start = parseTimeToMinutes(startTime);
  const end = parseTimeToMinutes(endTime);

  const rows: OverbookedSlot[] = [];
  for (const [time, raw] of Object.entries(demand)) {
    const slot = normalizeDemandSlot(raw);
    const mins = parseTimeToMinutes(time);
    // NaN fails both comparisons in JS — would leak garbage keys into rows
    if (!Number.isFinite(mins) || mins < start || mins > end) continue;
    const booked = slot.count;
    const overbooking = Math.max(0, booked - fMedics);
    if (overbooking < 1) continue;
    rows.push({
      slot: time,
      fMedics,
      booked,
      overbooking,
      requestIds: slot.request_ids,
    });
  }
  rows.sort((a, b) => parseTimeToMinutes(a.slot) - parseTimeToMinutes(b.slot));
  return rows;
}

function normalizeDemandSlot(raw: DemandSlot | { count: number; request_ids?: string[] } | undefined): DemandSlot {
  if (!raw || typeof raw.count !== 'number') {
    return { count: 0, request_ids: [] };
  }
  const ids = Array.isArray(raw.request_ids) ? raw.request_ids.map(String) : [];
  return { count: raw.count, request_ids: ids };
}

/** Aggregate hub results → cities; drop empty cities/hubs; sort by excess desc. */
export function aggregateOverbookings(
  hubResults: Array<{
    hubId: number;
    hubName: string;
    cityName: string;
    fMedics: number;
    slots: OverbookedSlot[];
  }>,
): OverbookedCity[] {
  const byCity = new Map<string, OverbookedHub[]>();

  for (const h of hubResults) {
    if (!h.slots.length) continue;
    const excessOrders = h.slots.reduce((a, s) => a + s.overbooking, 0);
    const hub: OverbookedHub = {
      hubId: h.hubId,
      hubName: h.hubName,
      fMedics: h.fMedics,
      slotsOverbooked: h.slots.length,
      excessOrders,
      slots: h.slots,
    };
    const list = byCity.get(h.cityName) || [];
    list.push(hub);
    byCity.set(h.cityName, list);
  }

  const cities: OverbookedCity[] = [];
  for (const [cityName, hubs] of byCity) {
    hubs.sort((a, b) => b.excessOrders - a.excessOrders || a.hubName.localeCompare(b.hubName));
    cities.push({
      cityName,
      hubsOverbooked: hubs.length,
      slotsOverbooked: hubs.reduce((a, h) => a + h.slotsOverbooked, 0),
      excessOrders: hubs.reduce((a, h) => a + h.excessOrders, 0),
      hubs,
    });
  }
  cities.sort((a, b) => b.excessOrders - a.excessOrders || a.cityName.localeCompare(b.cityName));
  return cities;
}

export function summarizeCities(cities: OverbookedCity[]): OverbookingsResponse['summary'] {
  return {
    citiesWithOverbookings: cities.length,
    hubsOverbooked: cities.reduce((a, c) => a + c.hubsOverbooked, 0),
    slotsOverbooked: cities.reduce((a, c) => a + c.slotsOverbooked, 0),
    excessOrders: cities.reduce((a, c) => a + c.excessOrders, 0),
  };
}

function isTokenError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message === 'TOKEN_EXPIRED';
}

function isValidDateParam(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date);
}

export async function getOverbookingsData(date: string, forceRefresh = false): Promise<OverbookingsResponse> {
  if (!isValidDateParam(date)) {
    throw new Error(`Invalid date: ${date}`);
  }

  const cached = cacheByDate.get(date);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL) {
    return cached.data;
  }

  const fasting = SHIFT_WINDOWS.fasting;
  const warnings: string[] = [];
  const hubResults: Array<{
    hubId: number;
    hubName: string;
    cityName: string;
    fMedics: number;
    slots: OverbookedSlot[];
  }> = [];

  for (const cityName of CITIES) {
    try {
      const hubs = await fetchHubs(cityName);
      const activeHubs = hubs.filter(h => h.is_active);
      for (const hub of activeHubs) {
        // Sandbox Hub filtered in live UI; keep consistent for overbookings list
        if (hub.name.toLowerCase().includes('sandbox-hub')) continue;

        let medics: FieldSpecialist[] = [];
        let demand: DemandData = {};
        let medicOk = true;
        let demandOk = true;

        try {
          medics = await fetchSpecialists(cityName, [hub.id], date);
        } catch (err) {
          if (isTokenError(err)) throw err;
          medicOk = false;
          warnings.push(`${hub.name}: medic roster fetch failed`);
          console.error(`[overbookings] fetchSpecialists(${hub.id}) failed:`, err instanceof Error ? err.message : err);
        }

        try {
          demand = await fetchDemand(hub.id, date);
        } catch (err) {
          if (isTokenError(err)) throw err;
          demandOk = false;
          warnings.push(`${hub.name}: demand fetch failed`);
          console.error(`[overbookings] fetchDemand(${hub.id}) failed:`, err instanceof Error ? err.message : err);
        }

        // Don't invent overbookings from missing roster, or hide demand from missing demand API.
        // Skip hub entirely when either fetch failed (warning already recorded).
        if (!medicOk || !demandOk) continue;

        const fMedics = countFastingMedics(medics, date, fasting.shifts);
        const slots = computeOverbookedSlots(fMedics, demand, fasting.startTime, fasting.endTime);
        hubResults.push({
          hubId: hub.id,
          hubName: hub.name,
          cityName,
          fMedics,
          slots,
        });
      }
    } catch (err) {
      if (isTokenError(err)) throw err;
      const message = err instanceof Error ? err.message : String(err);
      warnings.push(`${cityName}: city fetch failed (${message.slice(0, 80)})`);
      console.error(`[overbookings] Failed city ${cityName}:`, message);
    }
  }

  const cities = aggregateOverbookings(hubResults);
  const response: OverbookingsResponse = {
    date,
    label: `Overbookings for ${date}`,
    fetchedAt: Date.now(),
    cacheAgeMs: 0,
    summary: summarizeCities(cities),
    cities,
    warnings,
  };

  // Do not cache partial/failed pulls — ops would see sticky false "no overbookings"
  if (warnings.length === 0) {
    cacheByDate.set(date, { data: response, fetchedAt: response.fetchedAt });
  }
  return response;
}

