import path from 'path';
import fs from 'fs';
import Database from 'better-sqlite3';

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'history.db');

let dbInstance: Database.Database | null = null;

export function getDb(): Database.Database {
  if (dbInstance) return dbInstance;
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');

  runMigrations(db);
  dbInstance = db;
  return db;
}

function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_version (
      version INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
  `);

  const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number | null };
  const current = row.v ?? 0;

  // Migration 1: initial tables. Migration 2: demand_polls for point-in-time demand.
  const migrations: Array<(d: Database.Database) => void> = [
    (d) => {
      d.exec(`
        CREATE TABLE hub_dim (
          hub_id INTEGER PRIMARY KEY,
          hub_name TEXT NOT NULL,
          city_name TEXT NOT NULL,
          slots_per_medic INTEGER NOT NULL,
          interval_mins INTEGER NOT NULL,
          last_seen INTEGER NOT NULL
        );

        CREATE TABLE plan_snapshots (
          date TEXT NOT NULL,
          hub_id INTEGER NOT NULL,
          medic_id INTEGER NOT NULL,
          medic_name TEXT NOT NULL,
          shift_tags_json TEXT NOT NULL,
          is_off INTEGER NOT NULL,
          is_active INTEGER NOT NULL,
          slots_per_medic INTEGER NOT NULL,
          source TEXT NOT NULL DEFAULT 'live',
          captured_at INTEGER NOT NULL,
          PRIMARY KEY (date, hub_id, medic_id)
        );
        CREATE INDEX idx_plan_date ON plan_snapshots (date);

        CREATE TABLE availability_polls (
          date TEXT NOT NULL,
          poll_time TEXT NOT NULL,
          hub_id INTEGER NOT NULL,
          medic_id INTEGER NOT NULL,
          medic_name TEXT NOT NULL,
          shift_tags_json TEXT NOT NULL,
          is_off INTEGER NOT NULL,
          is_active INTEGER NOT NULL,
          slots_per_medic INTEGER NOT NULL,
          captured_at INTEGER NOT NULL,
          PRIMARY KEY (date, poll_time, hub_id, medic_id)
        );
        CREATE INDEX idx_polls_date ON availability_polls (date);
        CREATE INDEX idx_polls_date_hub ON availability_polls (date, hub_id);

        CREATE TABLE demand_snapshots (
          date TEXT NOT NULL,
          hub_id INTEGER NOT NULL,
          time_bucket TEXT NOT NULL,
          count INTEGER NOT NULL,
          captured_at INTEGER NOT NULL,
          PRIMARY KEY (date, hub_id, time_bucket)
        );
        CREATE INDEX idx_demand_date ON demand_snapshots (date);

        CREATE TABLE job_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job_name TEXT NOT NULL,
          target_date TEXT NOT NULL,
          target_time TEXT,
          status TEXT NOT NULL,
          started_at INTEGER NOT NULL,
          finished_at INTEGER,
          rows_written INTEGER,
          error TEXT
        );
        CREATE INDEX idx_job_runs_date ON job_runs (target_date, job_name);
      `);
    },
    (d) => {
      d.exec(`
        CREATE TABLE demand_polls (
          date TEXT NOT NULL,
          poll_time TEXT NOT NULL,
          hub_id INTEGER NOT NULL,
          time_bucket TEXT NOT NULL,
          count INTEGER NOT NULL,
          captured_at INTEGER NOT NULL,
          PRIMARY KEY (date, poll_time, hub_id, time_bucket)
        );
        CREATE INDEX idx_demand_polls_date ON demand_polls (date);
        CREATE INDEX idx_demand_polls_date_bucket ON demand_polls (date, time_bucket);
      `);
    },
    // Migration 3: capture request_ids alongside demand so we can dedupe
    // against same-home pickups.
    (d) => {
      d.exec(`
        ALTER TABLE demand_polls ADD COLUMN request_ids TEXT;
      `);
    },
    // Migration 4: capture Camp Duty flag — medics on camp duty are working
    // elsewhere, must be excluded from roster counts. Default 0 for legacy rows.
    (d) => {
      const sql = `
        ALTER TABLE plan_snapshots ADD COLUMN is_camp_duty INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE availability_polls ADD COLUMN is_camp_duty INTEGER NOT NULL DEFAULT 0;
      `;
      d.exec(sql);
    },
  ];

  for (let v = current; v < migrations.length; v++) {
    const applyIt = db.transaction(() => {
      migrations[v](db);
      db.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)').run(v + 1, Date.now());
    });
    applyIt();
    console.log(`[db] Applied migration ${v + 1}`);
  }
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}
