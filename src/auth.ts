const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const GOOGLE_REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI || '';
export const ALLOWED_AUTH_DOMAIN = (process.env.ALLOWED_AUTH_DOMAIN || 'ops.example.org').replace(/^@/, '').toLowerCase();

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

export function isAllowedDomainEmail(email: string, domain: string = ALLOWED_AUTH_DOMAIN): boolean {
  return email.trim().toLowerCase().endsWith(`@${domain.replace(/^@/, '').toLowerCase()}`);
}

export function getGoogleAuthUrl(): string {
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: GOOGLE_REDIRECT_URI,
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile',
    access_type: 'offline',
    prompt: 'select_account',
  });
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

interface GoogleTokens {
  access_token: string;
  id_token: string;
  refresh_token?: string;
  expires_in: number;
}

async function exchangeCodeForTokens(code: string): Promise<GoogleTokens> {
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      redirect_uri: GOOGLE_REDIRECT_URI,
      grant_type: 'authorization_code',
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google token exchange failed: ${text.slice(0, 300)}`);
  }
  return (await res.json()) as GoogleTokens;
}

interface GoogleUserInfo {
  email: string;
  name: string;
  picture: string;
}

async function getGoogleUserInfo(accessToken: string): Promise<GoogleUserInfo> {
  const res = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error('Failed to get Google user info');
  return (await res.json()) as GoogleUserInfo;
}

export async function handleGoogleCallback(code: string): Promise<{ user: GoogleUserInfo }> {
  const tokens = await exchangeCodeForTokens(code);
  const user = await getGoogleUserInfo(tokens.access_token);
  if (!isAllowedDomainEmail(user.email)) {
    throw new Error(`Only @${ALLOWED_AUTH_DOMAIN} accounts are allowed. Got: ${user.email}`);
  }
  return { user };
}
