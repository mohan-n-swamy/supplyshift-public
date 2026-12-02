import fs from 'fs';
import path from 'path';

const PROD_DB = path.join(__dirname, '..', '..', 'data', 'history.db');
const PROD_WAL = PROD_DB + '-wal';
const PROD_SHM = PROD_DB + '-shm';

for (const p of [PROD_DB, PROD_WAL, PROD_SHM]) {
  if (fs.existsSync(p)) fs.unlinkSync(p);
}

try {
  const { getDb } = require('./../db');
  const { deriveHistory } = require('./derive');

  const db = getDb();
  const DATE = '2026-04-20';
  const HUB = 100;
  const tags = JSON.stringify({ is_shift_one: true, S1: true });

  db.prepare(
    'INSERT INTO hub_dim (hub_id, hub_name, city_name, slots_per_medic, interval_mins, last_seen) VALUES (?,?,?,?,?,?)'
  ).run(HUB, 'Central Metro Hub', 'Bengaluru', 5, 30, Date.now());

  const planCols = '(date, hub_id, medic_id, medic_name, shift_tags_json, is_off, is_active, slots_per_medic, source, captured_at)';
  db.prepare(`INSERT INTO plan_snapshots ${planCols} VALUES (?,?,?,?,?,?,?,?,?,?)`).run(DATE, HUB, 1, 'Alice', tags, 0, 1, 5, 'live', Date.now());
  db.prepare(`INSERT INTO plan_snapshots ${planCols} VALUES (?,?,?,?,?,?,?,?,?,?)`).run(DATE, HUB, 2, 'Bob', tags, 0, 1, 5, 'live', Date.now());

  const buckets = ['06:00', '06:30', '07:00', '07:30', '08:00', '08:30', '09:00', '09:30', '10:00'];
  const pollCols = '(date, poll_time, hub_id, medic_id, medic_name, shift_tags_json, is_off, is_active, slots_per_medic, captured_at)';
  const insertPoll = db.prepare(`INSERT INTO availability_polls ${pollCols} VALUES (?,?,?,?,?,?,?,?,?,?)`);
  for (const b of buckets) {
    insertPoll.run(DATE, b, HUB, 1, 'Alice', tags, 0, 1, 5, Date.now());
    const bobOff = (['08:30', '09:00', '09:30', '10:00'].includes(b)) ? 1 : 0;
    insertPoll.run(DATE, b, HUB, 2, 'Bob', tags, bobOff, 1, 5, Date.now());
  }

  const demandBuckets: Array<[string, number]> = [
    ['06:00', 2], ['06:30', 2], ['07:00', 2], ['07:30', 2], ['08:00', 2],
    ['08:30', 5], ['09:00', 5], ['09:30', 5], ['10:00', 5],
  ];
  const insertDemand = db.prepare('INSERT INTO demand_snapshots VALUES (?,?,?,?,?)');
  for (const [bucket, count] of demandBuckets) {
    insertDemand.run(DATE, HUB, bucket, count, Date.now());
  }

  const demandPollsOverride = demandBuckets.map(([bucket, count]) => ({
    hub_id: HUB,
    time_bucket: bucket,
    poll_time: bucket,
    count,
  }));

  const cities = deriveHistory({ date: DATE, demandPollsOverride });
  if (cities.length !== 1) throw new Error(`expected 1 city, got ${cities.length}`);
  const hub = cities[0].hubs[0];
  if (!hub) throw new Error('no hub row');

  // 1 specialist = 1 pickup per slot:
  // 06:00..08:00: 2 present vs 2 demand -> cdl = 0
  // 08:30..10:00 (4 buckets): 1 present vs 5 demand -> cdl = 4 per bucket -> total cdl = 16
  if (hub.cdl !== 16) throw new Error(`cdl expected 16, got ${hub.cdl}`);
  if (!hub.absentMedics.some((m: any) => m.medicName === 'Bob')) {
    throw new Error(`expected Bob in absentMedics, got ${JSON.stringify(hub.absentMedics)}`);
  }
  const b0800 = hub.buckets.find((x: any) => x.bucket === '08:00')?.cdl;
  const b0830 = hub.buckets.find((x: any) => x.bucket === '08:30')?.cdl;
  if (b0800 !== 0) throw new Error(`08:00 expected 0, got ${b0800}`);
  if (b0830 !== 4) throw new Error(`08:30 expected 4, got ${b0830}`);

  console.log('ALL PASS — deriveHistory CDL & mid-shift absence attribution');
} finally {
  for (const p of [PROD_DB, PROD_WAL, PROD_SHM]) {
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
}
