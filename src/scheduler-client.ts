import { API_BASE } from './config';
import type { Hub, FieldSpecialist, DemandData } from './types';

let jwtToken = process.env.SCHEDULER_JWT || '';
let tokenSetAt = Date.now();

export function setToken(token: string): void {
  jwtToken = token;
  tokenSetAt = Date.now();
}

export function getTokenInfo(): { token: string; setAt: number; ageHours: number } {
  const ageMs = Date.now() - tokenSetAt;
  return {
    token: jwtToken ? `${jwtToken.slice(0, 20)}...` : '(not set)',
    setAt: tokenSetAt,
    ageHours: Math.round(ageMs / 3600000 * 10) / 10,
  };
}

async function apiFetch<T>(path: string): Promise<T> {
  if (!jwtToken) throw new Error('No JWT token set. Please set a token via the dashboard.');

  const url = `${API_BASE}${path}`;
  const res = await fetch(url, {
    headers: {
      'Authorization': `Bearer ${jwtToken}`,
      'Content-Type': 'application/json',
    },
  });

  if (res.status === 401 || res.status === 403) {
    throw new Error('TOKEN_EXPIRED');
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`API ${res.status}: ${path} — ${text.slice(0, 200)}`);
  }

  const data = (await res.json()) as { result: T };
  return data.result;
}

export async function fetchHubs(cityName: string): Promise<Hub[]> {
  const encoded = encodeURIComponent(cityName);
  return apiFetch<Hub[]>(
    `/api/v1/hub/${encoded}/list/?city_name=${encoded}&new=true&limit=10000&offset=0`
  );
}

export async function fetchSpecialists(
  cityName: string,
  hubIds: number[],
  date: string // YYYY-MM-DD
): Promise<FieldSpecialist[]> {
  const encoded = encodeURIComponent(cityName);
  const hubParam = hubIds.map(id => `hub_ids=${id}`).join('&');
  let allMedics: FieldSpecialist[] = [];
  let offset = 0;
  const limit = 300;

  while (true) {
    const batch = await apiFetch<FieldSpecialist[]>(
      `/api/v1/specialist/shift/list/?start_date=${date}&end_date=${date}&city_name=${encoded}&${hubParam}&limit=${limit}&offset=${offset}&new=true`
    );
    allMedics = allMedics.concat(batch);
    if (batch.length < limit) break;
    offset += limit;
  }

  return allMedics;
}

export async function fetchDemand(hubId: number, date: string): Promise<DemandData> {
  return apiFetch<DemandData>(
    `/api/v1/task/demand?hub_id=${hubId}&request_date=${date}`
  );
}
