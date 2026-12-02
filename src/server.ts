import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { PORT } from './config';
import { setToken, getTokenInfo } from './scheduler-client';
import { getDashboardData, getCacheAge, getDateTabs } from './dashboard';
import { getOverbookingsData, getOverbookingsCacheAge } from './overbookings';
import { getGoogleAuthUrl, handleGoogleCallback } from './auth';
import { getDb } from './db';
import { startScheduler } from './jobs/scheduler';
import { createHistoryRouter } from './history/routes';
import { runBackfill } from './jobs/backfill';

const app = express();
app.use(express.json());

// --- Shared scheduler token (persisted to disk) ---
const DATA_DIR = path.join(__dirname, '..', 'data');
const TOKEN_FILE = path.join(DATA_DIR, 'scheduler-token.json');

interface StoredToken {
  jwt: string;
  setBy: string; // email of whoever pasted it
  setAt: number;
}

function loadStoredToken(): StoredToken | null {
  try {
    if (fs.existsSync(TOKEN_FILE)) {
      const data = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf-8')) as StoredToken;
      if (data.jwt) {
        setToken(data.jwt);
        return data;
      }
    }
  } catch { /* ignore corrupt file */ }
  return null;
}

function saveToken(jwt: string, email: string): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const stored: StoredToken = { jwt, setBy: email, setAt: Date.now() };
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(stored));
  setToken(jwt);
}

function clearStoredToken(): void {
  try { fs.unlinkSync(TOKEN_FILE); } catch { /* ok */ }
}

// Load token on startup
const storedToken = loadStoredToken();
if (storedToken) {
  console.log(`Loaded scheduler token (set by ${storedToken.setBy} at ${new Date(storedToken.setAt).toISOString()})`);
}

// --- Sessions (in-memory, for Google auth only) ---
interface Session {
  user: { email: string; name: string; picture: string };
}

const sessions = new Map<string, Session>();

function getSessionId(req: express.Request): string | undefined {
  const cookie = req.headers.cookie;
  if (!cookie) return undefined;
  const match = cookie.split(';').map(s => s.trim()).find(s => s.startsWith('sid='));
  return match?.split('=')[1];
}

function getSession(req: express.Request): Session | undefined {
  const sid = getSessionId(req);
  if (!sid) return undefined;
  return sessions.get(sid);
}

function requireAuth(req: express.Request, res: express.Response): Session | null {
  const session = getSession(req);
  if (!session) {
    res.status(401).json({ error: 'Not authenticated', loginUrl: '/api/auth/login' });
    return null;
  }
  return session;
}

// Serve static files
app.use(express.static(path.join(__dirname, '..', 'public')));

// Auth: start Google login
app.get('/api/auth/login', (_req, res) => {
  res.redirect(getGoogleAuthUrl());
});

// Auth: Google OAuth callback
app.get('/api/auth/callback', async (req, res) => {
  const code = req.query.code as string;
  if (!code) {
    res.status(400).send('Missing auth code');
    return;
  }

  try {
    const result = await handleGoogleCallback(code);
    const sid = crypto.randomBytes(32).toString('hex');
    sessions.set(sid, { user: result.user });

    const isSecure = process.env.NODE_ENV === 'production';
    res.setHeader('Set-Cookie',
      `sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${isSecure ? '; Secure' : ''}`
    );
    res.redirect('/');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('Auth error:', message);
    // Domain restriction errors return 403, other errors return 500
    const status = message.startsWith('Only @') ? 403 : 500;
    res.status(status).send('Login failed: ' + message);
  }
});

// Auth: check session + token status
app.get('/api/auth/me', (req, res) => {
  const session = getSession(req);
  if (!session) {
    res.json({ authenticated: false });
    return;
  }
  const stored = loadStoredToken();
  res.json({
    authenticated: true,
    user: session.user,
    hasSchedulerToken: !!stored,
    tokenSetBy: stored?.setBy,
    tokenAge: stored ? Math.round((Date.now() - stored.setAt) / 3600000 * 10) / 10 : null,
  });
});

// Auth: logout
app.post('/api/auth/logout', (req, res) => {
  const sid = getSessionId(req);
  if (sid) sessions.delete(sid);
  res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0');
  res.json({ ok: true });
});

// Scheduler token: paste and store (shared across all users)
app.post('/api/token', (req, res) => {
  const session = requireAuth(req, res);
  if (!session) return;

  const { token } = req.body;
  if (!token || typeof token !== 'string') {
    res.status(400).json({ error: 'Token is required' });
    return;
  }
  const trimmed = token.trim();
  // Validate: must look like a JWT (base64url segments) with no non-ASCII chars
  if (!/^[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+$/.test(trimmed)) {
    res.status(400).json({ error: 'Invalid token format. Must be a JWT (starts with eyJ...).' });
    return;
  }
  saveToken(trimmed, session.user.email);
  res.json({ ok: true, info: getTokenInfo() });
});

app.get('/api/token', (req, res) => {
  const stored = loadStoredToken();
  if (!stored) {
    res.json({ hasToken: false });
    return;
  }
  res.json({ hasToken: true, ...getTokenInfo(), setBy: stored.setBy });
});

// Date tabs
app.get('/api/dates', (_req, res) => {
  res.json(getDateTabs());
});

// Dashboard data (requires auth + scheduler token)
app.get('/api/dashboard', async (req, res) => {
  const session = requireAuth(req, res);
  if (!session) return;

  const stored = loadStoredToken();
  if (!stored) {
    res.status(403).json({ error: 'NEED_TOKEN', message: 'Scheduler token not set. Please paste your token.' });
    return;
  }
  // Auto-expire tokens older than 24 hours
  const tokenAgeHours = (Date.now() - stored.setAt) / 3600000;
  if (tokenAgeHours > 24) {
    clearStoredToken();
    res.status(401).json({ error: 'TOKEN_EXPIRED', message: 'Token is over 24 hours old. Please paste a new token.' });
    return;
  }

  try {
    const forceRefresh = req.query.refresh === 'true';
    const date = (req.query.date as string) || getDateTabs()[0].date;
    const data = await getDashboardData(date, forceRefresh);
    const cacheAge = getCacheAge(date);
    res.json({ date, data, cacheAgeMs: cacheAge, fetchedAt: cacheAge ? Date.now() - cacheAge : null });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message === 'TOKEN_EXPIRED') {
      clearStoredToken();
      res.status(401).json({ error: 'TOKEN_EXPIRED', message: 'Scheduler token expired. Please paste a new token.' });
      return;
    }
    // Detect invalid token errors (e.g. non-ASCII chars causing ByteString failures)
    if (message.includes('ByteString') || message.includes('is not a legal HTTP header')) {
      console.error('Invalid token detected, clearing:', message);
      clearStoredToken();
      res.status(401).json({ error: 'TOKEN_INVALID', message: 'Stored token is invalid. Please paste a new token.' });
      return;
    }
    console.error('Dashboard error:', message);
    res.status(500).json({ error: message });
  }
});

// Overbookings (today/tomorrow fasting: per-slot booked > F Medics). Same auth + token gates as dashboard.
app.get('/api/overbookings', async (req, res) => {
  const session = requireAuth(req, res);
  if (!session) return;

  const stored = loadStoredToken();
  if (!stored) {
    res.status(403).json({ error: 'NEED_TOKEN', message: 'Scheduler token not set. Please paste your token.' });
    return;
  }
  const tokenAgeHours = (Date.now() - stored.setAt) / 3600000;
  if (tokenAgeHours > 24) {
    clearStoredToken();
    res.status(401).json({ error: 'TOKEN_EXPIRED', message: 'Token is over 24 hours old. Please paste a new token.' });
    return;
  }

  try {
    const forceRefresh = req.query.refresh === 'true';
    // Default = today IST (date tabs[0], matching the UI's default D0 view); API accepts explicit date.
    const date = (req.query.date as string) || getDateTabs()[0].date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      res.status(400).json({ error: 'Invalid date. Expected YYYY-MM-DD.' });
      return;
    }
    const data = await getOverbookingsData(date, forceRefresh);
    const cacheAge = getOverbookingsCacheAge(date);
    res.json({
      ...data,
      cacheAgeMs: cacheAge,
      fetchedAt: cacheAge != null ? Date.now() - cacheAge : data.fetchedAt,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message === 'TOKEN_EXPIRED') {
      clearStoredToken();
      res.status(401).json({ error: 'TOKEN_EXPIRED', message: 'Scheduler token expired. Please paste a new token.' });
      return;
    }
    if (message.startsWith('Invalid date:')) {
      res.status(400).json({ error: message });
      return;
    }
    if (message.includes('ByteString') || message.includes('is not a legal HTTP header')) {
      console.error('Invalid token detected, clearing:', message);
      clearStoredToken();
      res.status(401).json({ error: 'TOKEN_INVALID', message: 'Stored token is invalid. Please paste a new token.' });
      return;
    }
    console.error('Overbookings error:', message);
    res.status(500).json({ error: message });
  }
});

// Mount history routes (requires auth, no scheduler token check — reads from local DB)
app.use('/api/history', createHistoryRouter((req, res) => requireAuth(req, res)));

app.listen(PORT, () => {
  console.log(`SupplyShift dashboard running on http://localhost:${PORT}`);

  if (process.env.HISTORY_ENABLED === 'false') {
    console.log('[history] disabled via HISTORY_ENABLED=false');
    return;
  }
  // Initialise DB + scheduler. Backfill runs async after listen so boot isn't blocked.
  try {
    getDb();
    startScheduler();
    const backfillDays = parseInt(process.env.HISTORY_BACKFILL_DAYS || '3', 10);
    if (backfillDays > 0) {
      runBackfill(backfillDays).catch(err =>
        console.error('[history] backfill failed:', err instanceof Error ? err.message : err)
      );
    }
  } catch (err) {
    console.error('[history] init failed:', err instanceof Error ? err.message : err);
  }
});
