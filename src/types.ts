// Scheduler API response types

export interface Hub {
  id: number;
  name: string;
  specialist_count: number;
  is_active: boolean;
  city_id: number;
  zone_id: number;
  servicing_lab_id: number;
}

export interface ShiftCalendarDay {
  calendar_date: string;
  shift_tags: Record<string, boolean>; // legacy "available" tags — DO NOT use for rostering
  is_off: boolean;
  // Canonical per-shift roster flags (use these — shift_tags is unreliable)
  is_shift_one?: boolean;   // S1
  is_shift_two?: boolean;   // S2
  is_shift_three?: boolean; // S3
  is_shift_four?: boolean;  // S4 = P1
  is_shift_five?: boolean;  // S5 = P2
  // Camp Duty flags — medic working at a camp, NOT at this hub. Exclude from counts.
  camp_shift_tags?: { S1?: boolean; S2?: boolean; S3?: boolean };
}

export interface FieldSpecialist {
  id: number;
  name: string;
  is_active: boolean;
  is_unassigned: boolean;
  shift_tags: string;
  default_hub_id: number;
  is_pte: boolean;
  shift_calendar: ShiftCalendarDay[];
}

export interface DemandSlot {
  request_ids: string[];
  count: number;
}

export type DemandData = Record<string, DemandSlot>;

// Per-shift breakdown
export interface ShiftData {
  medics: number;       // medics on this shift
  slots: number;        // total available slots (medics × slots_per_medic)
  bookings: number;     // actual bookings in this window
  utilization: number;  // bookings / slots
  slotOuts: number;     // max(0, bookings - slots)
}

export interface HubDashboardRow {
  hubId: number;
  hubName: string;
  cityName: string;
  availableStaff: number;
  activeStaff: number;      // Working today on S1
  inactiveStaff: number;
  slotsPerMedic: number;     // 5 (30-min) or 4 (45-min)
  fasting: ShiftData;        // S1+P1 6:30–9:30 (only shift the dashboard tracks)
  fastingSlots: { time: string; count: number }[]; // actual demand time-slots in the fasting window, sorted; sums to fasting.bookings
  fastingMedicNames: string[]; // Names of active medics on fasting shift (S1+P1)
  shiftCounts: { s1: number; s2: number; s3: number; p2: number }; // working medics per shift (a medic on two shifts counts in both)
}

export interface CityDashboard {
  cityName: string;
  hubs: HubDashboardRow[];
  movements?: import('./movement-engine').MovementSuggestion[];
}

// --- Overbookings (tomorrow fasting: booked > F Medics per 15-min slot) ---

export interface OverbookedRequest {
  id: string;
  price: number | null; // null until OMS join (v1 ships without prices)
}

export interface OverbookedSlot {
  slot: string;          // "07:00"
  fMedics: number;
  booked: number;
  overbooking: number;   // max(0, booked - fMedics); always ≥ 1 in emitted rows
  requestIds: string[];  // all IDs in the slot (not only excess)
}

export interface OverbookedHub {
  hubId: number;
  hubName: string;
  fMedics: number;
  slotsOverbooked: number;
  excessOrders: number;
  slots: OverbookedSlot[];
}

export interface OverbookedCity {
  cityName: string;
  hubsOverbooked: number;
  slotsOverbooked: number;
  excessOrders: number;
  hubs: OverbookedHub[];
}

export interface OverbookingsResponse {
  date: string;
  label: string;
  fetchedAt: number;
  cacheAgeMs: number;
  summary: {
    citiesWithOverbookings: number;
    hubsOverbooked: number;
    slotsOverbooked: number;
    excessOrders: number;
  };
  cities: OverbookedCity[];
  /** Non-fatal fetch issues (city/hub API failures). Empty → trustworthy empty-state. */
  warnings: string[];
}
