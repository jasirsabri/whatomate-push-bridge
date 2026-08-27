/** Extracts a named cookie's value from a raw Set-Cookie header. Node's
 * http/axios stack (unlike React Native's) correctly delivers this as a
 * real array — one string per Set-Cookie header — so no comma-splitting
 * workaround is needed here, unlike the mobile app's version of this
 * same helper. */
export function extractCookieValue(setCookieHeader: unknown, cookieName: string): string | null {
  if (!setCookieHeader) return null;
  const entries = Array.isArray(setCookieHeader) ? setCookieHeader : [String(setCookieHeader)];

  for (const entry of entries) {
    const firstPart = entry.split(';')[0]?.trim();
    if (!firstPart) continue;
    const eqIndex = firstPart.indexOf('=');
    if (eqIndex === -1) continue;
    const name = firstPart.slice(0, eqIndex).trim();
    if (name === cookieName) {
      return firstPart.slice(eqIndex + 1).trim();
    }
  }
  return null;
}

export function decodeJwtPayload(token: string): { exp?: number; user_id?: string } | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const json = Buffer.from(parts[1], 'base64url').toString('utf-8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}
