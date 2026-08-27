import axios from 'axios';
import { config } from './config';
import { extractCookieValue, decodeJwtPayload } from './cookies';

let accessToken: string | null = null;
let refreshToken: string | null = null;

export function getCurrentAccessToken(): string | null {
  return accessToken;
}

export async function login(): Promise<void> {
  const response = await axios.post(
    `${config.whatomateServerUrl}/api/auth/login`,
    { email: config.serviceEmail, password: config.servicePassword },
    { withCredentials: false }
  );

  const setCookie = response.headers['set-cookie'];
  const access = extractCookieValue(setCookie, 'whm_access');
  const refresh = extractCookieValue(setCookie, 'whm_refresh');

  if (!access || !refresh) {
    throw new Error(
      'Login succeeded but tokens were not found in Set-Cookie — unexpected on Node, ' +
        'where (unlike the mobile app) both cookies should always be present.'
    );
  }

  accessToken = access;
  refreshToken = refresh;
  console.log('[auth] Logged in as', config.serviceEmail);
}

async function refresh(): Promise<boolean> {
  if (!refreshToken) return false;
  try {
    const response = await axios.post(
      `${config.whatomateServerUrl}/api/auth/refresh`,
      { refresh_token: refreshToken },
      { withCredentials: false }
    );
    const setCookie = response.headers['set-cookie'];
    const newAccess = extractCookieValue(setCookie, 'whm_access');
    const newRefresh = extractCookieValue(setCookie, 'whm_refresh');
    if (!newAccess || !newRefresh) return false;
    accessToken = newAccess;
    refreshToken = newRefresh;
    console.log('[auth] Refreshed access token');
    return true;
  } catch (err) {
    console.error('[auth] Refresh failed:', err instanceof Error ? err.message : err);
    return false;
  }
}

/** Returns a definitely-not-about-to-expire access token, logging in fresh
 * or refreshing first if needed. Call this before every reconnect. */
export async function ensureFreshAccessToken(): Promise<string> {
  if (!accessToken) {
    await login();
    return accessToken!;
  }

  const claims = decodeJwtPayload(accessToken);
  const nowSeconds = Date.now() / 1000;
  const expiringSoon = !claims?.exp || claims.exp - nowSeconds < 30;

  if (!expiringSoon) return accessToken;

  const refreshed = await refresh();
  if (!refreshed) {
    // Refresh token itself expired/invalid — only real recovery is a
    // fresh login (fine for a service account with a long-lived password,
    // unlike an interactive user session).
    await login();
  }
  return accessToken!;
}
