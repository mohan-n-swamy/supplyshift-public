// Configuration for Combined Demand Loss (CDL) — morning 06:00-10:00 IST.
//
// Timeline per day D:
//   D-1 23:00 IST  — snapshot Bn (bookings at close-of-night per slot)
//   D-1 23:30 IST  — snapshot Xn (plan roster); fallback at D0 04:00 if missed
//   D0 T-30 per slot — poll Xa and Ba for the upcoming slot
//     05:30 → measures slot 06:00
//     06:00 → measures slot 06:30
//     ...
//     09:30 → measures slot 10:00

export const MORNING_BUCKETS = [
  '06:00', '06:30', '07:00', '07:30', '08:00', '08:30', '09:00', '09:30', '10:00',
];

/** HH:MM of the poll clock fire that measures a given slot (T-30 min). */
export function pollTimeForSlot(slot: string): string {
  const [h, m] = slot.split(':').map(Number);
  let mins = h * 60 + m - 30;
  if (mins < 0) mins += 24 * 60;
  const hh = Math.floor(mins / 60);
  const mm = mins % 60;
  return `${hh < 10 ? '0' + hh : hh}:${mm < 10 ? '0' + mm : mm}`;
}

// Shifts that cover the 06:00-10:00 window (kept for reference; derive no
// longer filters by tag under the v1 CDL model).
export const MORNING_SHIFTS = ['S1', 'S4'];

// Cron times in IST (24h clock).
export const BN_SNAPSHOT_TIME_IST   = '23:00';   // D-1 23:00 — captures Bn for day D
export const PLAN_SNAPSHOT_TIME_IST = '23:30';   // D-1 23:30 — captures Xn for day D
export const PLAN_FALLBACK_TIME_IST = '04:00';   // D0 04:00 — fallback Xn capture

// IST timezone helpers —————————————————————————————————————————
// Cron fires in server time (usually UTC). All scheduling and date logic must
// compute IST wall clock explicitly.
const IST_OFFSET_MIN = 5 * 60 + 30;

export function nowInIst(): Date {
  const now = new Date();
  return new Date(now.getTime() + IST_OFFSET_MIN * 60_000);
}

/** YYYY-MM-DD of current IST wall-clock date. */
export function istDateString(offsetDays = 0): string {
  const ist = nowInIst();
  ist.setUTCDate(ist.getUTCDate() + offsetDays);
  return ist.toISOString().split('T')[0];
}

/** HH:MM of current IST wall-clock time. */
export function istTimeString(): string {
  const ist = nowInIst();
  return `${pad2(ist.getUTCHours())}:${pad2(ist.getUTCMinutes())}`;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Milliseconds from now until the next occurrence of hh:mm IST.
 * Always in the future.
 */
export function msUntilIstTime(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  const now = new Date();
  const ist = new Date(now.getTime() + IST_OFFSET_MIN * 60_000);
  const target = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), h, m, 0));
  if (target.getTime() <= ist.getTime()) {
    target.setUTCDate(target.getUTCDate() + 1);
  }
  return target.getTime() - ist.getTime();
}

/** Validate a YYYY-MM-DD date string. */
export function isValidDate(s: unknown): s is string {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
}

/** Validate an HH:MM time-bucket string. */
export function isValidTime(s: unknown): s is string {
  return typeof s === 'string' && /^\d{2}:\d{2}$/.test(s);
}
