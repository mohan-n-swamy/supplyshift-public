// Load env + persisted scheduler JWT for CLI-invoked jobs.
// The in-process scheduler (server.ts) already loads the token on boot, but
// direct CLI runs of snapshot-plan / poll-availability / snapshot-demand start
// with a fresh module state and need the token wired up before fetching.

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { setToken } from '../scheduler-client';

const DATA_DIR = path.join(process.cwd(), 'data');
const TOKEN_FILE = path.join(DATA_DIR, 'scheduler-token.json');

export function loadJobBootstrap(): void {
  if (process.env.SCHEDULER_JWT) return;
  try {
    if (!fs.existsSync(TOKEN_FILE)) return;
    const parsed = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf-8')) as { jwt?: string };
    if (parsed.jwt) setToken(parsed.jwt);
  } catch (err) {
    console.warn('[bootstrap] failed to load scheduler token:', err instanceof Error ? err.message : err);
  }
}
