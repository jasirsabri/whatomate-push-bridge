import { config } from './config';
import { createServer } from './server';
import {
  startWhatomateSocket,
  NewMessagePayload,
  AgentTransferPayload,
  TransferEscalationPayload,
  TransferExpiredPayload,
} from './whatomateSocket';
import { getDevicesForUser, isDeviceAlive } from './db';
import { sendPushNotifications } from './pushSender';
import { refreshManagerCache, getTeamId, getManagerUserIds } from './team';

const MANAGER_CACHE_REFRESH_MS = 5 * 60 * 1000;

async function handleNewMessage(payload: NewMessagePayload): Promise<void> {
  console.log(
    `[bridge] new_message: contact=${payload.contact_id} direction=${payload.direction} ` +
      `assigned_user_id=${payload.assigned_user_id || '(none)'}`
  );

  if (payload.direction !== 'incoming') {
    console.log('[bridge] skipping — not an incoming message (this was our own outgoing reply)');
    return;
  }
  if (!payload.assigned_user_id) {
    console.log('[bridge] skipping — contact has no assigned agent');
    return;
  }

  const devices = getDevicesForUser(payload.assigned_user_id);
  if (devices.length === 0) {
    console.log(
      `[bridge] skipping — no registered devices for user ${payload.assigned_user_id} ` +
        `(they may never have opened the app, or push permission was never granted)`
    );
    return;
  }

  const targetTokens = devices.filter((d) => !isDeviceAlive(d)).map((d) => d.expo_push_token);

  if (targetTokens.length === 0) {
    console.log(
      `[bridge] skipping push for user ${payload.assigned_user_id} — all ${devices.length} ` +
        `of their device(s) have a recent heartbeat (app open, local notification covers it)`
    );
    return;
  }

  await sendPushNotifications(
    targetTokens,
    payload.profile_name || 'New message',
    payload.content?.body || 'New message',
    { contactId: payload.contact_id }
  );
  console.log(
    `[bridge] pushed to ${targetTokens.length} device(s) for user ${payload.assigned_user_id}`
  );
}

/** The "trigger to assign someone" alert for managers — a different
 * audience and a different purpose from handleNewMessage above, not a
 * variant of it. Fires immediately (no delay) for a brand-new,
 * unassigned transfer on our own team, or in the General queue (no team
 * at all — e.g. Technical Support), which nobody else would be told about.
 *
 * Deliberately does NOT check isDeviceAlive the way agent notifications
 * do — that check exists because the app's own local notification
 * already covers the "app is open" case for messages, but there's no
 * equivalent local, in-app alert yet for "a new item entered the queue".
 * Until that exists, push is the only mechanism there is for this event,
 * so it always fires regardless of whether a manager's app is open. */
async function handleAgentTransfer(payload: AgentTransferPayload): Promise<void> {
  console.log(
    `[bridge] agent_transfer: id=${payload.id} contact=${payload.contact_id} ` +
      `agent_id=${payload.agent_id || '(none)'} team_id=${payload.team_id || '(none)'}`
  );

  if (payload.agent_id) {
    console.log('[bridge] skipping — already has an agent assigned, not a new unassigned chat');
    return;
  }

  const teamId = getTeamId();
  if (!teamId) {
    console.log('[bridge] skipping — team not yet resolved (will retry on next cache refresh)');
    return;
  }
  // Absent team_id means the General queue, not another team.
  if (payload.team_id && payload.team_id !== teamId) {
    console.log('[bridge] skipping — this transfer belongs to a different team');
    return;
  }

  await pushQueueAlert(
    'new-chat',
    getManagerUserIds(),
    payload.team_id ? 'New chat needs an agent' : 'New General queue chat',
    contactLabel(payload)
  );
}

function contactLabel(payload: { contact_name?: string; phone_number?: string }): string {
  return payload.contact_name || payload.phone_number || 'New conversation';
}

/** Pushes to every device of the given users; tapping opens the Queue tab. */
async function pushQueueAlert(
  kind: string,
  userIds: string[],
  title: string,
  body: string
): Promise<void> {
  const tokens = [
    ...new Set(userIds.flatMap((id) => getDevicesForUser(id).map((d) => d.expo_push_token))),
  ];
  if (tokens.length === 0) {
    console.log(
      `[bridge] skipping ${kind} alert — no registered devices for ${userIds.length} recipient(s)`
    );
    return;
  }
  await sendPushNotifications(tokens, title, body, { screen: 'queue' });
  console.log(`[bridge] sent ${kind} alert to ${tokens.length} device(s)`);
}

/** Whatomate can raise level 1 and then level 2 moments later for the same
 * transfer, which would buzz everyone twice for one waiting customer. Only
 * the first event seen per transfer is pushed. Deduping by id rather than
 * "level 1 only" means a level 2 still alerts if level 1 was missed while
 * this service was disconnected. */
const MAX_REMEMBERED_ESCALATIONS = 1000;
const escalatedTransferIds = new Set<string>();

async function handleTransferEscalation(payload: TransferEscalationPayload): Promise<void> {
  console.log(
    `[bridge] transfer_escalation: id=${payload.id} contact=${payload.contact_id} ` +
      `level=${payload.escalation_level}`
  );
  if (escalatedTransferIds.has(payload.id)) {
    console.log('[bridge] skipping — already alerted for this transfer');
    return;
  }
  escalatedTransferIds.add(payload.id);
  if (escalatedTransferIds.size > MAX_REMEMBERED_ESCALATIONS) {
    // Sets iterate in insertion order, so this drops the oldest.
    escalatedTransferIds.delete(escalatedTransferIds.values().next().value!);
  }

  const waitedMs = Date.now() - Date.parse(payload.waiting_since ?? '');
  const title =
    waitedMs >= 60_000
      ? `Customer waiting ${Math.floor(waitedMs / 60_000)} min`
      : 'Customer still waiting';
  await pushQueueAlert(
    'escalation',
    payload.escalation_notify_ids ?? [],
    title,
    contactLabel(payload)
  );
}

/** Goes to the team's managers, since this event doesn't include the SLA
 * notify list. */
async function handleTransferExpired(payload: TransferExpiredPayload): Promise<void> {
  console.log(`[bridge] transfer_expired: id=${payload.id} contact=${payload.contact_id}`);
  await pushQueueAlert(
    'auto-close',
    getManagerUserIds(),
    'Chat auto-closed - please follow up',
    contactLabel(payload)
  );
}

startWhatomateSocket((type, payload) => {
  if (type === 'new_message') {
    handleNewMessage(payload as NewMessagePayload);
  } else if (type === 'agent_transfer') {
    handleAgentTransfer(payload as AgentTransferPayload);
  } else if (type === 'transfer_escalation') {
    handleTransferEscalation(payload as TransferEscalationPayload);
  } else if (type === 'transfer_expired') {
    handleTransferExpired(payload as TransferExpiredPayload);
  }
});

refreshManagerCache();
setInterval(refreshManagerCache, MANAGER_CACHE_REFRESH_MS);

const app = createServer();
app.listen(config.port, () => {
  console.log(`[bridge] HTTP server listening on port ${config.port}`);
});
