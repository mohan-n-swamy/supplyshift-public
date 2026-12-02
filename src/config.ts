export const CITIES = ['Bengaluru', 'Hyderabad', 'Mumbai', 'Noida', 'Gurugram'] as const;

// Shift time windows
export const SHIFT_WINDOWS = {
  fasting: {
    label: 'Fasting (6:30–9:30)',
    startTime: '06:30',
    endTime: '09:30',
    shifts: ['S1', 'S4'], // S4 = P1 in API
  },
  s1NonFasting: {
    label: 'S1 Non-Fasting (9:30–14:30)',
    startTime: '09:30',
    endTime: '14:30',
    shifts: ['S1', 'S4'],
  },
  s2: {
    label: 'S2 (14:30–22:30)',
    startTime: '14:30',
    endTime: '22:30',
    shifts: ['S2'],
  },
  s3: {
    label: 'S3 (22:30–6:30)',
    startTime: '22:30',
    endTime: '06:30',
    shifts: ['S3'],
  },
};

// Slot counts per hub interval
// 30 min hubs: 5 slots in 6:30–9:30
// 45 min hubs: 4 slots in 6:30–9:30
const SLOTS_BY_INTERVAL: Record<number, number> = {
  30: 5,
  45: 4,
};

// Hub slot intervals — loaded from Google Sheets "Hub List" tab at runtime.
// This hardcoded map is the fallback if sheets are unavailable.
const HUB_INTERVALS_BY_NAME: Record<string, number> = {};

// Populated from Google Sheets at startup
export function setHubIntervals(intervals: Array<{ hubName: string; interval: number }>): void {
  for (const { hubName, interval } of intervals) {
    HUB_INTERVALS_BY_NAME[hubName.toLowerCase().trim()] = interval;
  }
  console.log(`  Hub intervals loaded: ${intervals.length} hubs`);
}

// City-level defaults for hubs not in the mapping
// HYD and MUM are all 45 min; BLR and NOIDA are mostly 30 min
const CITY_DEFAULT_INTERVAL: Record<string, number> = {
  'Bengaluru': 30,
  'Hyderabad': 45,
  'Mumbai': 45,
  'Noida': 30,
  'Gurugram': 45,
};

const DEFAULT_SLOT_INTERVAL = 30;

function getHubSlotIntervalByName(hubName: string, cityName?: string): number {
  const normalized = hubName.toLowerCase().trim();
  const mapped = HUB_INTERVALS_BY_NAME[normalized];
  if (mapped) return mapped;

  // Fall back to city default
  if (cityName && CITY_DEFAULT_INTERVAL[cityName]) {
    return CITY_DEFAULT_INTERVAL[cityName];
  }

  return DEFAULT_SLOT_INTERVAL;
}

export function getHubSlotCount(hubName: string, cityName?: string): number {
  const interval = getHubSlotIntervalByName(hubName, cityName);
  return SLOTS_BY_INTERVAL[interval] ?? SLOTS_BY_INTERVAL[30];
}

export const API_BASE = process.env.SCHEDULER_API_URL || 'https://scheduler-api.ops.example.org';
export const PORT = parseInt(process.env.PORT || '3800', 10);
