import WebSocket from 'ws';
import { whatomateWsUrl } from './config';
import { ensureFreshAccessToken } from './whatomateAuth';

export interface NewMessagePayload {
  id: string;
  contact_id: string;
  assigned_user_id: string;
  profile_name: string;
  direction: 'incoming' | 'outgoing';
  message_type: string;
  content: { body?: string };
  created_at: string;
}

/** Fired when a transfer is created — agent_id is entirely absent from
 * the payload (not null, just missing) when it's genuinely unassigned,
 * per Whatomate's own broadcastTransferCreated. That's the exact signal
 * used to detect "new chat needs a manager to assign someone". */
export interface AgentTransferPayload {
  id: string;
  contact_id: string;
  contact_name?: string;
  phone_number?: string;
  team_id?: string;
  agent_id?: string;
  status: string;
}

/** `transfer_escalation` — sent org-wide once a transfer passes the SLA
 * escalation time without a reply. `escalation_notify_ids` are the users
 * picked under Settings > Chatbot > SLA > Escalation Notify Contacts. */
export interface TransferEscalationPayload {
  id: string;
  contact_id: string;
  contact_name?: string;
  phone_number?: string;
  escalation_level: number;
  waiting_since?: string;
  escalation_notify_ids?: string[];
  team_id?: string;
}

/** `transfer_expired` — sent when SLA auto-close ends a transfer. Carries
 * no team_id and no notify ids, unlike the escalation event. */
export interface TransferExpiredPayload {
  id: string;
  contact_id: string;
  contact_name?: string;
  phone_number?: string;
}

type MessageHandler = (type: string, payload: unknown) => void;

const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30000;
const APP_PING_INTERVAL_MS = 20000;

let backoffMs = INITIAL_BACKOFF_MS;
let socket: WebSocket | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;

function clearPingTimer(): void {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
}

/** Same protocol as the mobile app's SocketContext: no header-based auth
 * on /ws itself, auth happens via a message right after connecting, and
 * there's no ack — a rejected token just closes the connection, which
 * looks identical to a network drop and triggers the same
 * reconnect-with-a-fresh-token path either way.
 *
 * Forwards every event type (minus pong, handled internally) rather than
 * filtering to just new_message — index.ts routes by type, since it also
 * cares about the transfer events. */
export function startWhatomateSocket(onMessage: MessageHandler): void {
  connect(onMessage);
}

async function connect(onMessage: MessageHandler): Promise<void> {
  if (socket) return;

  let token: string;
  try {
    token = await ensureFreshAccessToken();
  } catch (err) {
    console.error('[ws] failed to get access token:', err instanceof Error ? err.message : err);
    scheduleReconnect(onMessage);
    return;
  }

  const ws = new WebSocket(whatomateWsUrl());
  socket = ws;

  ws.on('open', () => {
    ws.send(JSON.stringify({ type: 'auth', payload: { token } }));
    console.log('[ws] connected, auth sent');
    backoffMs = INITIAL_BACKOFF_MS;

    pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, APP_PING_INTERVAL_MS);
  });

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'pong') return;
      onMessage(msg.type, msg.payload);
    } catch (err) {
      console.error('[ws] failed to parse message:', err);
    }
  });

  ws.on('error', (err) => {
    console.error('[ws] connection error:', err.message);
  });

  ws.on('close', () => {
    console.log('[ws] connection closed, reconnecting...');
    socket = null;
    clearPingTimer();
    scheduleReconnect(onMessage);
  });
}

function scheduleReconnect(onMessage: MessageHandler): void {
  const delay = backoffMs;
  backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
  setTimeout(() => connect(onMessage), delay);
}
