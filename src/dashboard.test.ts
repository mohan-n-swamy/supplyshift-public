// Smoke test for computeFastingSlots — passes through actual scheduler demand
// times within the fasting window (no derived grid; arbitrary cadence incl. 6:45).
// Run: ts-node src/dashboard.test.ts  (throws on failure, prints OK on pass)

import { computeFastingSlots } from './dashboard';

const START = '06:30';
const END = '09:30';

function check(actual: { time: string; count: number }[], expected: [string, number][], label: string): void {
  const a = actual.map(x => `${x.time}=${x.count}`).join(',');
  const e = expected.map(([t, c]) => `${t}=${c}`).join(',');
  if (a !== e) throw new Error(`${label}: expected [${e}], got [${a}]`);
  console.log(`OK ${label} → [${a}]`);
}

// 1. BRD example (30-min hub): only times that exist are returned, sorted, summing to Booked 16.
check(computeFastingSlots({ '07:00': { count: 7 }, '06:30': { count: 5 }, '07:30': { count: 4 } }, START, END),
  [['06:30', 5], ['07:00', 7], ['07:30', 4]], 'BRD example (sorted, pass-through)');

// 2. 45-min hub cadence with a 6:45 slot — passed through verbatim (the bug this rework fixes).
check(computeFastingSlots({ '06:30': { count: 3 }, '06:45': { count: 2 }, '07:15': { count: 4 }, '08:45': { count: 1 } }, START, END),
  [['06:30', 3], ['06:45', 2], ['07:15', 4], ['08:45', 1]], '45-min hub keeps 6:45 / 7:15 / 8:45');

// 3. Window bounds inclusive: 06:30 and 09:30 included; outside (06:00, 10:00) dropped.
check(computeFastingSlots({ '06:00': { count: 9 }, '06:30': { count: 1 }, '09:30': { count: 2 }, '10:00': { count: 5 } }, START, END),
  [['06:30', 1], ['09:30', 2]], 'window bounds inclusive, outside dropped');

// 4. Slot-wise total must equal the fasting-window booking sum (reconciliation invariant).
const demand = { '06:30': { count: 5 }, '06:45': { count: 3 }, '08:15': { count: 2 }, '11:00': { count: 9 } };
const slots = computeFastingSlots(demand, START, END);
const sum = slots.reduce((a, b) => a + b.count, 0);
if (sum !== 10) throw new Error(`reconcile: expected in-window sum 10, got ${sum}`);
console.log(`OK reconciles to in-window Booked → ${sum}`);

// 5. Empty demand ⇒ no columns.
check(computeFastingSlots({}, START, END), [], 'empty demand');

console.log('\nALL PASS — computeFastingSlots');
