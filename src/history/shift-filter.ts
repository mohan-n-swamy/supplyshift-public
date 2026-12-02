// Shared helper for deciding whether a medic is on a given shift for a given date.
// Used by both the live dashboard (so existing behavior stays identical) and the
// new plan-vs-actual derive layer.

import type { FieldSpecialist, ShiftCalendarDay } from '../types';

export interface MedicDayState {
  shiftTags: Record<string, boolean>; // canonical roster derived from is_shift_X flags
  isOff: boolean;        // default true when calendar entry missing
  isActive: boolean;
  isCampDuty: boolean;   // medic on Camp Duty — working elsewhere, exclude from this hub's roster
}

// Canonical per-shift booleans from API's flat is_shift_X flags.
// The legacy `cal.shift_tags` map represents "available shifts", not "rostered" —
// e.g. a medic with cal.shift_tags.S4=true may have is_shift_four=false meaning
// they're NOT actually doing P1 today. Always use is_shift_X for accuracy.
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

export function medicDayState(medic: FieldSpecialist, date: string): MedicDayState {
  const dayCal = medic.shift_calendar?.find((c: ShiftCalendarDay) => c.calendar_date === date);
  return {
    shiftTags: deriveCanonicalShiftTags(dayCal),
    isOff: dayCal?.is_off ?? true,
    isActive: medic.is_active,
    isCampDuty: isOnCampDuty(dayCal),
  };
}

/**
 * True if the medic is considered "on" any of the given shift tags at THIS hub.
 * Excludes off + camp-duty medics.
 */
export function isMedicOnShift(state: MedicDayState, shifts: string[]): boolean {
  if (!state.isActive || state.isOff || state.isCampDuty) return false;
  return shifts.some(s => state.shiftTags[s]);
}

/**
 * True if the medic is on the working roster for the day at THIS hub: active in
 * the system, not marked off, and not on Camp Duty (which means working elsewhere).
 * Ignores shift_tags — used for plan-vs-actual capacity.
 */
export function isMedicWorkingDay(state: MedicDayState): boolean {
  return state.isActive && !state.isOff && !state.isCampDuty;
}
