import axios from 'axios';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

interface ExpoTicket {
  status: 'ok' | 'error';
  message?: string;
  details?: { error?: string };
}

/** Batches all recipients into one call, per Expo's recommended pattern
 * (up to 100 per request — plenty for this app's scale). Errors are
 * logged per-recipient rather than thrown, since one bad/expired token
 * shouldn't block delivery to everyone else in the batch. */
export async function sendPushNotifications(
  tokens: string[],
  title: string,
  body: string,
  data: Record<string, unknown>
): Promise<void> {
  if (tokens.length === 0) return;

  const messages = tokens.map((to) => ({
    to,
    title,
    body,
    sound: 'default',
    data,
  }));

  try {
    const response = await axios.post(EXPO_PUSH_URL, messages, {
      headers: { 'Content-Type': 'application/json' },
    });
    const tickets = response.data?.data as ExpoTicket[] | undefined;
    tickets?.forEach((ticket, i) => {
      if (ticket.status === 'error') {
        console.error(`[push] failed to send to ${tokens[i]}:`, ticket.message);
        // "DeviceNotRegistered" means the token is permanently dead (app
        // uninstalled, etc.) — worth knowing if this shows up a lot, but
        // not cleaning it up automatically here to keep this file simple;
        // a stale token just silently fails future sends at negligible cost.
      }
    });
  } catch (err) {
    console.error('[push] Expo push API call failed:', err instanceof Error ? err.message : err);
  }
}
