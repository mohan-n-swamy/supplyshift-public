import { CITIES, SHIFT_WINDOWS, getHubSlotCount, setHubIntervals } from './config';
import { fetchHubs, fetchSpecialists, fetchDemand } from './scheduler-client';
import { getSheetData, hasServiceAccount } from './sheets-client';
import { generateMovementSuggestions } from './movement-engine';
import type { FieldSpecialist, ShiftCalendarDay, CityDashboard, HubDashboardRow, ShiftData } from './types';

interface CacheEntry {
  data: CityDashboard[];
  fetchedAt: number;
}

const cacheByDate = new Map<string, CacheEntry>();
const CACHE_TTL = 30 * 60 * 1000;

export function getCacheAge(date: string): number | null {
  const entry = cacheByDate.get(date);
  return entry ? Date.now() - entry.fetchedAt : null;
}

function getDateString(offsetDays: number): string {
  // Use IST (UTC+5:30) for date calculation
  const now = new Date();
  const istOffset = 5.5 * 60 * 60 * 1000;
  const ist = new Date(now.getTime() + istOffset);
  ist.setDate(ist.getDate() + offsetDays);
  return ist.toISOString().split('T')[0];
}

export function getDateTabs(): Array<{ label: string; date: string }> {
  return [
    { label: 'Today', date: getDateString(0) },
    { label: 'Tomorrow', date: getDateString(1) },
    { label: 'Day After', date: getDateString(2) },
  ];
}

type MedicShift = {
  medic: FieldSpecialist;
  shiftTags: Record<string, boolean>; // canonical roster — derived from is_shift_X flags
  isOff: boolean;
  isCampDuty: boolean; // medic on Camp Duty — working elsewhere, not at this hub
};

// Map shift codes (S1..S5) → canonical is_shift_X flag from API calendar entry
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

function buildShiftData(
  medicShifts: MedicShift[],
  shifts: string[],
  slotsPerMedic: number,
  demandData: Record<string, { count: number }>,
  startTime: string,
  endTime: string
): ShiftData {
  const medics = medicShifts.filter(ms =>
    !ms.isOff && !ms.isCampDuty && ms.medic.is_active && shifts.some(s => ms.shiftTags[s])
  ).length;
  const slots = medics * slotsPerMedic;
  const bookings = sumBookingsInWindow(demandData, startTime, endTime);
  const utilization = slots > 0 ? bookings / slots : 0;
  const slotOuts = Math.max(0, bookings - slots);
  return { medics, slots, bookings, utilization, slotOuts };
}

// City name → sheet tab mapping
const CITY_TO_SHEET_TAB: Record<string, string> = {
  'Bengaluru': 'BLR',
  'Hyderabad': 'HYD',
  'Mumbai': 'MUM',
  'Noida': 'NOA',
  'Gurugram': 'GGN',
};

export async function getDashboardData(date: string, forceRefresh = false): Promise<CityDashboard[]> {
  const cached = cacheByDate.get(date);
  if (!forceRefresh && cached && (Date.now() - cached.fetchedAt) < CACHE_TTL) {
    return cached.data;
  }

  // Load hub intervals + movement rules from Google Sheets
  let sheetData: Awaited<ReturnType<typeof getSheetData>> | null = null;
  if (hasServiceAccount()) {
    try {
      sheetData = await getSheetData(forceRefresh);
      setHubIntervals(sheetData.hubIntervals);
    } catch (err) {
      console.error('Failed to load Google Sheets data:', err);
    }
  }

  const dashboards: CityDashboard[] = [];

  for (const cityName of CITIES) {
    try {
      const hubs = await fetchHubs(cityName);
      const activeHubs = hubs.filter(h => h.is_active);
      if (activeHubs.length === 0) {
        dashboards.push({ cityName, hubs: [] });
        continue;
      }

      const hubRows: HubDashboardRow[] = [];

      for (const hub of activeHubs) {
        // Fetch medics per hub — API returns medics assigned to work at this hub,
        // regardless of their default_hub_id (home hub)
        const hubMedics = await fetchSpecialists(cityName, [hub.id], date);

        const medicShifts: MedicShift[] = hubMedics.map(m => {
          const dayCal = m.shift_calendar?.find((c: ShiftCalendarDay) => c.calendar_date === date);
          // Canonical per-shift booleans from is_shift_X flags
          // (legacy `shift_tags` map is unreliable — represents "available" not "rostered")
          const shiftTags = deriveCanonicalShiftTags(dayCal);
          const isOff = dayCal?.is_off ?? true;
          const isCampDuty = isOnCampDuty(dayCal);
          return { medic: m, shiftTags, isOff, isCampDuty };
        });

        const availableStaff = hubMedics.filter(m => m.is_active).length;
        const working = medicShifts.filter(ms => !ms.isOff && !ms.isCampDuty && ms.medic.is_active);
        const inactiveStaff = availableStaff - working.length;
        const countShift = (tag: string) => working.filter(ms => ms.shiftTags[tag]).length;
        const activeStaff = countShift('S1');
        const shiftCounts = { s1: activeStaff, s2: countShift('S2'), s3: countShift('S3'), p2: countShift('S5') }; // S5 = P2

        let demandData: Record<string, { count: number }> = {};
        try {
          demandData = await fetchDemand(hub.id, date);
        } catch { /* no demand data */ }

        const slotsPerMedic = getHubSlotCount(hub.name, cityName);

        const fastingMedicNames = medicShifts
          .filter(ms => !ms.isOff && !ms.isCampDuty && ms.medic.is_active && SHIFT_WINDOWS.fasting.shifts.some(s => ms.shiftTags[s]))
          .map(ms => ms.medic.name)
          .sort();

        const fasting = buildShiftData(medicShifts, SHIFT_WINDOWS.fasting.shifts, slotsPerMedic, demandData, SHIFT_WINDOWS.fasting.startTime, SHIFT_WINDOWS.fasting.endTime);
        const fastingSlots = computeFastingSlots(demandData, SHIFT_WINDOWS.fasting.startTime, SHIFT_WINDOWS.fasting.endTime);

        hubRows.push({
          hubId: hub.id,
          hubName: hub.name,
          cityName,
          availableStaff,
          activeStaff,
          inactiveStaff,
          slotsPerMedic,
          fasting,
          fastingSlots,
          fastingMedicNames,
          shiftCounts,
        });
      }

      hubRows.sort((a, b) => b.fasting.utilization - a.fasting.utilization);

      // Generate movement suggestions if sheet data is available
      const cityTab = CITY_TO_SHEET_TAB[cityName];
      const cityRules = sheetData?.movementRules.find(r => r.city === cityTab);
      const movements = generateMovementSuggestions(hubRows, cityRules);

      dashboards.push({ cityName, hubs: hubRows, movements });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'TOKEN_EXPIRED') throw err;
      console.error(`Failed to fetch ${cityName}:`, message);
      dashboards.push({ cityName, hubs: [] });
    }
  }

  cacheByDate.set(date, { data: dashboards, fetchedAt: Date.now() });
  return dashboards;
}

export function computeFastingSlots(
  demand: Record<string, { count: number }>,
  startTime: string,
  endTime: string,
): { time: string; count: number }[] {
  const start = parseTimeToMinutes(startTime);
  const end = parseTimeToMinutes(endTime);
  return Object.entries(demand)
    .map(([time, s]) => ({ time, count: s.count, mins: parseTimeToMinutes(time) }))
    .filter(x => x.mins >= start && x.mins <= end)
    .sort((a, b) => a.mins - b.mins)
    .map(({ time, count }) => ({ time, count }));
}

function sumBookingsInWindow(demand: Record<string, { count: number }>, startTime: string, endTime: string): number {
  const startMins = parseTimeToMinutes(startTime);
  const endMins = parseTimeToMinutes(endTime);
  let total = 0;

  const wrapsAround = endMins <= startMins;

  for (const [timeStr, slot] of Object.entries(demand)) {
    const mins = parseTimeToMinutes(timeStr);
    if (wrapsAround) {
      if (mins >= startMins || mins <= endMins) total += slot.count;
    } else {
      if (mins >= startMins && mins <= endMins) total += slot.count;
    }
  }
  return total;
}

function parseTimeToMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}
