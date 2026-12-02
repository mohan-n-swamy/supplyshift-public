import { computeFastingSlots } from './dashboard';
import { computeOverbookedSlots, aggregateOverbookings, summarizeCities } from './overbookings';
import { generateMovementSuggestions } from './movement-engine';
import type { HubDashboardRow } from './types';

const sampleHubs: HubDashboardRow[] = [
  {
    hubId: 101,
    hubName: 'Metro Central Hub',
    cityName: 'Bengaluru',
    availableStaff: 4,
    activeStaff: 3,
    inactiveStaff: 1,
    slotsPerMedic: 5,
    fasting: { medics: 3, slots: 15, bookings: 21, utilization: 1.4, slotOuts: 6 },
    fastingSlots: computeFastingSlots({ '06:30': { count: 6 }, '07:00': { count: 8 }, '07:30': { count: 7 } }, '06:30', '09:30'),
    fastingMedicNames: ['Alex', 'Jordan', 'Taylor'],
    shiftCounts: { s1: 3, s2: 2, s3: 1, p2: 0 },
  },
  {
    hubId: 102,
    hubName: 'Metro East Donor Hub',
    cityName: 'Bengaluru',
    availableStaff: 6,
    activeStaff: 5,
    inactiveStaff: 1,
    slotsPerMedic: 5,
    fasting: { medics: 5, slots: 25, bookings: 10, utilization: 0.4, slotOuts: 0 },
    fastingSlots: computeFastingSlots({ '07:00': { count: 5 }, '08:00': { count: 5 } }, '06:30', '09:30'),
    fastingMedicNames: ['Sam', 'Morgan', 'Casey', 'Riley', 'Jamie'],
    shiftCounts: { s1: 5, s2: 3, s3: 1, p2: 0 },
  },
];

const movements = generateMovementSuggestions(sampleHubs, {
  city: 'BLR',
  rules: [{ hub: 'Metro Central Hub', donors: ['Metro East Donor Hub'], hmoName: 'Ops Lead', hmoContact: '+1-555-0100' }],
});
const overbooked = computeOverbookedSlots(
  3,
  {
    '07:00': { count: 6, request_ids: ['REQ-1', 'REQ-2', 'REQ-3', 'REQ-4', 'REQ-5', 'REQ-6'] },
    '07:30': { count: 5, request_ids: ['REQ-7', 'REQ-8', 'REQ-9', 'REQ-10', 'REQ-11'] },
  },
  '06:30',
  '09:30',
);
const cities = aggregateOverbookings([{ hubId: 101, hubName: 'Metro Central Hub', cityName: 'Bengaluru', fMedics: 3, slots: overbooked }]);
console.log(JSON.stringify({ movements, overbookingsSummary: summarizeCities(cities), cities }, null, 2));
