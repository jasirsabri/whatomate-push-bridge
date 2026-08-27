import { config } from './config';
import { createServer } from './server';
import { startWhatomateSocket, NewMessagePayload, AgentTransferPayload } from './whatomateSocket';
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
 * unassigned transfer on our own team.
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
  if (payload.team_id !== teamId) {
    console.log('[bridge] skipping — this transfer belongs to a different team');
    return;
  }

  const managerIds = getManagerUserIds();
  if (managerIds.length === 0) {
    console.log('[bridge] skipping — no managers found for this team');
    return;
  }

  const allTokens = managerIds.flatMap((id) =>
    getDevicesForUser(id).map((d) => d.expo_push_token)
  );
  if (allTokens.length === 0) {
    console.log('[bridge] skipping — no registered devices for any manager on this team');
    return;
  }

  await sendPushNotifications(
    allTokens,
    'New chat needs an agent',
    payload.contact_name || payload.phone_number || 'New conversation',
    { screen: 'queue' }
  );
  console.log(`[bridge] pushed new-chat alert to ${allTokens.length} manager device(s)`);
}

startWhatomateSocket((type, payload) => {
  if (type === 'new_message') {
    handleNewMessage(payload as NewMessagePayload);
  } else if (type === 'agent_transfer') {
    handleAgentTransfer(payload as AgentTransferPayload);
  }
});

refreshManagerCache();
setInterval(refreshManagerCache, MANAGER_CACHE_REFRESH_MS);

const app = createServer();
app.listen(config.port, () => {
  console.log(`[bridge] HTTP server listening on port ${config.port}`);
});
