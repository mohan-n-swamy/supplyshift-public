// Run: npx ts-node src/overbookings.test.ts

import {
  computeOverbookedSlots,
  aggregateOverbookings,
  summarizeCities,
  countFastingMedics,
} from './overbookings';
import type { DemandData, FieldSpecialist } from './types';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
  console.log(`OK ${msg}`);
}

const START = '06:30';
const END = '09:30';

// SC1 BRD: 6 F medics, 8 booked @ 07:00 → +2, all 8 IDs listed
{
  const demand: DemandData = {
    '07:00': {
      count: 8,
      request_ids: ['BLR1', 'BLR2', 'BLR3', 'BLR4', 'BLR5', 'BLR6', 'BLR7', 'BLR8'],
    },
    '06:30': { count: 4, request_ids: ['BLR9', 'BLR10', 'BLR11', 'BLR12'] }, // under capacity
  };
  const rows = computeOverbookedSlots(6, demand, START, END);
  assert(rows.length === 1, 'BRD: only 07:00 overbooked');
  assert(rows[0].slot === '07:00', 'BRD: slot 07:00');
  assert(rows[0].overbooking === 2, 'BRD: overbooking +2');
  assert(rows[0].booked === 8, 'BRD: booked 8');
  assert(rows[0].fMedics === 6, 'BRD: fMedics 6');
  assert(rows[0].requestIds.length === 8, 'BRD: all 8 request IDs listed');
}

// SC2: booked ≤ fMedics → no rows
{
  const demand: DemandData = {
    '07:00': { count: 6, request_ids: ['a', 'b', 'c', 'd', 'e', 'f'] },
    '07:30': { count: 3, request_ids: ['g', 'h', 'i'] },
  };
  assert(computeOverbookedSlots(6, demand, START, END).length === 0, 'no overbooking when booked ≤ fMedics');
}

// fMedics = 0, booked ≥ 1 → full booked is overbooking
{
  const demand: DemandData = {
    '08:00': { count: 2, request_ids: ['x', 'y'] },
  };
  const rows = computeOverbookedSlots(0, demand, START, END);
  assert(rows.length === 1 && rows[0].overbooking === 2, 'fMedics=0 → all booked overbooked');
}

// Outside window dropped
{
  const demand: DemandData = {
    '06:00': { count: 99, request_ids: [] },
    '10:00': { count: 99, request_ids: [] },
    '07:00': { count: 2, request_ids: ['z'] },
  };
  const rows = computeOverbookedSlots(1, demand, START, END);
  assert(rows.length === 1 && rows[0].slot === '07:00', 'window bounds exclude 06:00/10:00');
}

// Malformed time keys dropped (NaN must not leak)
{
  const demand = {
    'not-a-time': { count: 9, request_ids: [] },
    '07:00': { count: 2, request_ids: ['z'] },
  } as unknown as DemandData;
  const rows = computeOverbookedSlots(1, demand, START, END);
  assert(rows.length === 1 && rows[0].slot === '07:00', 'malformed time keys excluded');
}

// Slots sorted ascending
{
  const demand: DemandData = {
    '08:00': { count: 3, request_ids: [] },
    '06:45': { count: 3, request_ids: [] },
  };
  const rows = computeOverbookedSlots(1, demand, START, END);
  assert(rows.map(r => r.slot).join(',') === '06:45,08:00', 'slots sorted by time asc');
}

// request_ids missing → empty array, math still from count
{
  const demand = {
    '07:00': { count: 3 },
  } as unknown as DemandData;
  const rows = computeOverbookedSlots(1, demand, START, END);
  assert(rows[0].overbooking === 2 && rows[0].requestIds.length === 0, 'missing request_ids safe');
}

// SC3 aggregate rollups
{
  const cities = aggregateOverbookings([
    {
      hubId: 1, hubName: 'H-B', cityName: 'Bengaluru', fMedics: 2,
      slots: [
        { slot: '07:00', fMedics: 2, booked: 4, overbooking: 2, requestIds: [] },
        { slot: '07:30', fMedics: 2, booked: 3, overbooking: 1, requestIds: [] },
      ],
    },
    {
      hubId: 2, hubName: 'H-A', cityName: 'Bengaluru', fMedics: 1,
      slots: [
        { slot: '07:00', fMedics: 1, booked: 5, overbooking: 4, requestIds: [] },
      ],
    },
    {
      hubId: 3, hubName: 'M-1', cityName: 'Mumbai', fMedics: 3,
      slots: [
        { slot: '08:00', fMedics: 3, booked: 4, overbooking: 1, requestIds: [] },
      ],
    },
    {
      hubId: 4, hubName: 'Clean', cityName: 'Noida', fMedics: 5,
      slots: [], // must not appear
    },
  ]);

  assert(cities.length === 2, 'empty cities dropped');
  assert(cities[0].cityName === 'Bengaluru', 'cities sorted by excess desc (BLR 7 > MUM 1)');
  assert(cities[0].excessOrders === 7, 'BLR excess = 2+1+4');
  assert(cities[0].slotsOverbooked === 3, 'BLR slots = 3');
  assert(cities[0].hubsOverbooked === 2, 'BLR hubs = 2');
  assert(cities[0].hubs[0].hubName === 'H-A', 'hubs sorted by excess desc (4 > 3)');
  assert(cities[1].cityName === 'Mumbai' && cities[1].excessOrders === 1, 'MUM second');

  const sum = summarizeCities(cities);
  assert(sum.citiesWithOverbookings === 2, 'summary cities');
  assert(sum.hubsOverbooked === 3, 'summary hubs');
  assert(sum.slotsOverbooked === 4, 'summary slots');
  assert(sum.excessOrders === 8, 'summary excess');
}

// countFastingMedics: active S1/S4, not off, not camp
{
  const date = '2026-07-24';
  const medics = [
    {
      id: 1, name: 'A', is_active: true, is_unassigned: false, shift_tags: '', default_hub_id: 1, is_pte: false,
      shift_calendar: [{ calendar_date: date, shift_tags: {}, is_off: false, is_shift_one: true }],
    },
    {
      id: 2, name: 'B', is_active: true, is_unassigned: false, shift_tags: '', default_hub_id: 1, is_pte: false,
      shift_calendar: [{ calendar_date: date, shift_tags: {}, is_off: false, is_shift_four: true }],
    },
    {
      id: 3, name: 'C-off', is_active: true, is_unassigned: false, shift_tags: '', default_hub_id: 1, is_pte: false,
      shift_calendar: [{ calendar_date: date, shift_tags: {}, is_off: true, is_shift_one: true }],
    },
    {
      id: 4, name: 'D-camp', is_active: true, is_unassigned: false, shift_tags: '', default_hub_id: 1, is_pte: false,
      shift_calendar: [{ calendar_date: date, shift_tags: {}, is_off: false, is_shift_one: true, camp_shift_tags: { S1: true } }],
    },
    {
      id: 5, name: 'E-S2', is_active: true, is_unassigned: false, shift_tags: '', default_hub_id: 1, is_pte: false,
      shift_calendar: [{ calendar_date: date, shift_tags: {}, is_off: false, is_shift_two: true }],
    },
  ] as FieldSpecialist[];
  assert(countFastingMedics(medics, date, ['S1', 'S4']) === 2, 'F Medics count = 2 (A+B)');
}

console.log('\nALL PASS — overbookings');

