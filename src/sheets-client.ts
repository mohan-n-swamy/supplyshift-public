import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const SA_PATH = path.join(__dirname, '..', 'data', 'service-account.json');
const SPREADSHEET_ID = process.env.GOOGLE_SHEETS_SPREADSHEET_ID || '10000000000000000000000000000000000000000000';
const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';

let cachedToken: { token: string; expiresAt: number } | null = null;

function base64url(data: Buffer | string): string {
  const buf = typeof data === 'string' ? Buffer.from(data) : data;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function getAccessToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60000) {
    return cachedToken.token;
  }

  const sa = JSON.parse(fs.readFileSync(SA_PATH, 'utf-8'));
  const now = Math.floor(Date.now() / 1000);

  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64url(JSON.stringify({
    iss: sa.client_email,
    scope: SHEETS_SCOPE,
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }));

  const signInput = `${header}.${payload}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signInput);
  const signature = base64url(signer.sign(sa.private_key));

  const jwt = `${signInput}.${signature}`;

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion: jwt,
  });

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google OAuth failed: ${res.status} ${text}`);
  }

  const data = await res.json() as { access_token: string; expires_in: number };
  cachedToken = {
    token: data.access_token,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
  return cachedToken.token;
}

async function fetchSheet(tab: string, range?: string, spreadsheetId?: string): Promise<string[][]> {
  const token = await getAccessToken();
  const tabRange = encodeURIComponent(tab + (range || ''));
  const sid = spreadsheetId || SPREADSHEET_ID;
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/${tabRange}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Sheets API error for "${tab}": ${res.status} ${text}`);
  }

  const data = await res.json() as { values?: string[][] };
  return data.values || [];
}

// --- Hub intervals from "Hub List" sheet ---

interface HubInterval {
  hubName: string;        // e.g. "Metro - Central Hub"
  interval: number;       // 30 or 45
  slotsPerMedic: number;  // 5 or 4
}

async function fetchHubIntervals(): Promise<HubInterval[]> {
  const rows = await fetchSheet('Hub List');
  // Row 0 is header: Hub Name, Hub Type
  return rows.slice(1)
    .filter(r => r[0] && r[1])
    .map(r => {
      const interval = parseInt(r[1], 10) || 30;
      return {
        hubName: r[0].trim(),
        interval,
        slotsPerMedic: interval === 45 ? 4 : 5,
      };
    });
}

// --- Movement rules from city sheets (BLR, HYD, MUM, GGN, NOA) ---

export interface MovementRule {
  hub: string;
  donors: string[];       // P0, P1, P2, ... in priority order (non-empty only)
  hmoName: string | null;
  hmoContact: string | null;
}

export interface CityMovementRules {
  city: string;
  rules: MovementRule[];
}

const CITY_TABS = ['BLR', 'HYD', 'MUM', 'GGN', 'NOA'] as const;

async function fetchMovementRules(): Promise<CityMovementRules[]> {
  const results: CityMovementRules[] = [];

  for (const city of CITY_TABS) {
    try {
      const rows = await fetchSheet(city);
      // Header: Hub, P0, P1, P2, P3, P4, P5, HMO Name, HMO Contact no.
      const rules: MovementRule[] = rows.slice(1)
        .filter(r => r[0]?.trim())
        .map(r => {
          const donors: string[] = [];
          // P0 through P5 are columns 1-6
          for (let i = 1; i <= 6; i++) {
            const val = r[i]?.trim();
            if (val) donors.push(val);
          }
          return {
            hub: r[0].trim(),
            donors,
            hmoName: r[7]?.trim() || null,
            hmoContact: r[8]?.trim() || null,
          };
        });
      results.push({ city, rules });
    } catch (err) {
      console.error(`Failed to fetch movement rules for ${city}:`, err);
      results.push({ city, rules: [] });
    }
  }

  return results;
}

// --- Cached combined fetch ---

interface SheetData {
  hubIntervals: HubInterval[];
  movementRules: CityMovementRules[];
  fetchedAt: number;
}

let sheetCache: SheetData | null = null;
const SHEET_CACHE_TTL = 30 * 60 * 1000; // 30 min

export async function getSheetData(forceRefresh = false): Promise<SheetData> {
  if (!forceRefresh && sheetCache && (Date.now() - sheetCache.fetchedAt) < SHEET_CACHE_TTL) {
    return sheetCache;
  }

  console.log('Fetching Google Sheets data...');
  const [hubIntervals, movementRules] = await Promise.all([
    fetchHubIntervals(),
    fetchMovementRules(),
  ]);

  sheetCache = { hubIntervals, movementRules, fetchedAt: Date.now() };
  console.log(`  Hub intervals: ${hubIntervals.length}, Movement rules: ${movementRules.reduce((s, c) => s + c.rules.length, 0)}`);
  return sheetCache;
}

export function hasServiceAccount(): boolean {
  return fs.existsSync(SA_PATH);
}

// --- Same-home sheet ---
//
// Each row = one Freshdesk ticket grouping N requests that share an address.
// We key on DD/MM/YYYY sampleDate to filter to a given collection date, then
// parse the requestIds cell (comma-separated) into peer sets.

const SAME_HOME_SHEET_ID = process.env.SAME_HOME_SHEET_ID || '10000000000000000000000000000000000000000001';
const SAME_HOME_TAB = process.env.SAME_HOME_SHEET_NAME || 'Same Home- Manual Assignment';

export interface SameHomeGroup {
  groupKey: string;    // "ticketId-slotTime" or similar stable id
  requestIds: string[];
  address: string;
  slotTime: string;    // HH:MM AM/PM
}

export interface SameHomeData {
  dateIso: string; // YYYY-MM-DD
  groups: SameHomeGroup[];
  reqToGroup: Map<string, string>; // requestId → groupKey
  fetchedAt: number;
}

const sameHomeCache: Map<string, SameHomeData> = new Map();
const SAME_HOME_TTL_MS = 10 * 60 * 1000;

function ddmmyyyyFromIso(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

export async function getSameHomeForDate(dateIso: string, forceRefresh = false): Promise<SameHomeData> {
  const cached = sameHomeCache.get(dateIso);
  if (!forceRefresh && cached && (Date.now() - cached.fetchedAt) < SAME_HOME_TTL_MS) {
    return cached;
  }
  const rows = await fetchSheet(SAME_HOME_TAB, undefined, SAME_HOME_SHEET_ID);
  // Columns per same_home sheets-writer:
  //   [0] serial, [1] processingTime, [2] ticketId, [3] addressMatch,
  //   [4] sampleDate DD/MM/YYYY, [5] slotTime HH:MM AM/PM, [6..] dynamic date cols
  //   (a header row on top holds DD/MM/YYYY in one of the later columns; the
  //    cell value for that date holds the comma-separated requestIds).
  const header = rows[0] || [];
  const target = ddmmyyyyFromIso(dateIso);
  // Find the column whose header matches target (search from col 6 onwards).
  let dateCol = -1;
  for (let c = 6; c < header.length; c++) {
    if ((header[c] || '').trim() === target) { dateCol = c; break; }
  }
  const groups: SameHomeGroup[] = [];
  const reqToGroup = new Map<string, string>();
  if (dateCol !== -1) {
    const rawGroups: SameHomeGroup[] = [];
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row) continue;
      const sampleDate = (row[4] || '').trim();
      if (sampleDate && sampleDate !== target) continue; // belongs to a different collection date
      const cell = (row[dateCol] || '').trim();
      if (!cell) continue;
      const ids = cell.split(',').map(s => s.trim()).filter(Boolean);
      if (ids.length <= 1) continue; // not a grouping
      const ticket = (row[2] || '').trim();
      const slot = (row[5] || '').trim();
      rawGroups.push({ groupKey: `${ticket}@${slot}`, requestIds: ids, address: (row[3] || '').trim(), slotTime: slot });
    }
    // The sweeper writes progressive tickets as more requests arrive at the
    // same address (ticket A has {x,y}, ticket B has {x,y,z}). Each ID should
    // map to its LARGEST covering group — not last-seen. Process in descending
    // size order so first-write-wins picks the widest grouping per ID.
    rawGroups.sort((a, b) => b.requestIds.length - a.requestIds.length);
    for (const g of rawGroups) {
      let isNewCover = false;
      for (const id of g.requestIds) {
        if (!reqToGroup.has(id)) { reqToGroup.set(id, g.groupKey); isNewCover = true; }
      }
      if (isNewCover) groups.push(g); // keep only the groups that actually covered IDs
    }
  }
  const data: SameHomeData = { dateIso, groups, reqToGroup, fetchedAt: Date.now() };
  sameHomeCache.set(dateIso, data);
  console.log(`[same-home] ${dateIso}: ${groups.length} groups, ${reqToGroup.size} request IDs`);
  return data;
}

/** How many same-home "savings" are in this slot's request_ids? */
export function sameHomeSavings(requestIds: string[], data: SameHomeData): number {
  if (requestIds.length === 0 || data.reqToGroup.size === 0) return 0;
  const groupCounts = new Map<string, number>();
  for (const id of requestIds) {
    const g = data.reqToGroup.get(id);
    if (g) groupCounts.set(g, (groupCounts.get(g) ?? 0) + 1);
  }
  let savings = 0;
  for (const n of groupCounts.values()) savings += (n - 1);
  return savings;
}
