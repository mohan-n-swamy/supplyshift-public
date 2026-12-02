// Shared fetch routine: pull live medic state (and optionally demand) for every
// active hub across all cities. Used by plan, poll, and demand jobs.

import { CITIES, getHubSlotCount } from '../config';
import { fetchHubs, fetchSpecialists, fetchDemand } from '../scheduler-client';
import { getSheetData, hasServiceAccount } from '../sheets-client';
import { setHubIntervals } from '../config';
import type { FieldSpecialist, Hub, DemandData } from '../types';

export interface HubWithMedics {
  hub: Hub;
  cityName: string;
  slotsPerMedic: number;
  medics: FieldSpecialist[];
}

export async function loadSheetIntervals(forceRefresh = false): Promise<void> {
  if (!hasServiceAccount()) return;
  try {
    const sheetData = await getSheetData(forceRefresh);
    setHubIntervals(sheetData.hubIntervals);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[jobs] Failed to load Google Sheets data:', message);
  }
}

/** Fetches medics for every active hub across all cities, for a given date. */
export async function fetchAllHubsWithMedics(date: string): Promise<HubWithMedics[]> {
  const results: HubWithMedics[] = [];
  for (const cityName of CITIES) {
    let hubs: Hub[];
    try {
      hubs = await fetchHubs(cityName);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'TOKEN_EXPIRED') throw err;
      console.error(`[jobs] fetchHubs(${cityName}) failed:`, message);
      continue;
    }
    const activeHubs = hubs.filter(h => h.is_active);
    for (const hub of activeHubs) {
      try {
        const medics = await fetchSpecialists(cityName, [hub.id], date);
        results.push({
          hub,
          cityName,
          slotsPerMedic: getHubSlotCount(hub.name, cityName),
          medics,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message === 'TOKEN_EXPIRED') throw err;
        console.error(`[jobs] fetchSpecialists(${cityName}/${hub.name}) failed:`, message);
      }
    }
  }
  return results;
}

/** Fetches demand per hub for a date. Returns a map: hub_id -> time_bucket -> count. */
export async function fetchAllDemand(
  hubs: HubWithMedics[],
  date: string
): Promise<Map<number, DemandData>> {
  const out = new Map<number, DemandData>();
  for (const { hub } of hubs) {
    try {
      const d = await fetchDemand(hub.id, date);
      out.set(hub.id, d);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'TOKEN_EXPIRED') throw err;
      console.error(`[jobs] fetchDemand(${hub.id}) failed:`, message);
    }
  }
  return out;
}
