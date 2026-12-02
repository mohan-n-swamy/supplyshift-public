import { getDb } from '../db';

export type JobStatus = 'running' | 'success' | 'error' | 'skipped';

export interface StartJobArgs {
  jobName: string;
  targetDate: string;
  targetTime?: string | null;
}

export function startJob(args: StartJobArgs): number {
  const db = getDb();
  const info = db.prepare(
    `INSERT INTO job_runs (job_name, target_date, target_time, status, started_at)
     VALUES (?, ?, ?, 'running', ?)`
  ).run(args.jobName, args.targetDate, args.targetTime ?? null, Date.now());
  return Number(info.lastInsertRowid);
}

export function finishJob(id: number, rowsWritten: number): void {
  getDb().prepare(
    `UPDATE job_runs SET status='success', finished_at=?, rows_written=? WHERE id=?`
  ).run(Date.now(), rowsWritten, id);
}

export function failJob(id: number, error: string): void {
  getDb().prepare(
    `UPDATE job_runs SET status='error', finished_at=?, error=? WHERE id=?`
  ).run(Date.now(), error.slice(0, 2000), id);
}

export function skipJob(args: StartJobArgs, reason: string): void {
  getDb().prepare(
    `INSERT INTO job_runs (job_name, target_date, target_time, status, started_at, finished_at, error)
     VALUES (?, ?, ?, 'skipped', ?, ?, ?)`
  ).run(args.jobName, args.targetDate, args.targetTime ?? null, Date.now(), Date.now(), reason.slice(0, 2000));
}

/**
 * Checks if a job is currently running. Stale running rows (started_at older than
 * STALE_LOCK_TIMEOUT_MS) are reset to 'error' status to prevent indefinite locks.
 */
export function isJobRunning(jobName: string, staleLockTimeoutMs: number = 3600000): boolean {
  const db = getDb();
  const now = Date.now();
  const staleThreshold = now - staleLockTimeoutMs;

  // Reset stale running rows to error status
  db.prepare(
    `UPDATE job_runs SET status='error', finished_at=?, error=?
     WHERE job_name=? AND status='running' AND started_at < ?`
  ).run(now, 'Stale lock (timeout)', jobName, staleThreshold);

  // Check if any non-stale running row exists
  const row = db.prepare(
    `SELECT id FROM job_runs WHERE job_name=? AND status='running' AND started_at >= ? LIMIT 1`
  ).get(jobName, staleThreshold);
  return !!row;
}

export function listRuns(targetDate: string): Array<{
  job_name: string;
  target_time: string | null;
  status: string;
  started_at: number;
  finished_at: number | null;
  rows_written: number | null;
  error: string | null;
}> {
  return getDb().prepare(
    `SELECT job_name, target_time, status, started_at, finished_at, rows_written, error
     FROM job_runs WHERE target_date = ? ORDER BY started_at DESC`
  ).all(targetDate) as any;
}
