# Whatomate Push Bridge

A small always-on service that makes push notifications work for the
Whatomate Agent App. Whatomate itself has no push mechanism — this
service holds its own persistent WebSocket connection to Whatomate,
watches for new incoming messages, and calls Expo's push API to actually
deliver a notification when the relevant agent's app isn't already open.

## Why this exists, and why it's a separate service

The mobile app already gets live updates while it's open, via its own
WebSocket connection — that's Phase 2 of the app itself. But nothing can
wake the app up or notify someone once it's backgrounded or killed,
because Whatomate has no way to push anything on its own. Something has
to stay connected and watching at all times, independent of whether any
phone has the app open — that's this service.

It's deliberately kept separate from Whatomate's own `docker-compose.yml`
rather than added to it, so there's zero risk of an issue here ever
affecting the actual Whatomate deployment. That said, running this on the
*same* physical/VM server as Whatomate itself is perfectly fine — it
talks to Whatomate over the same public URL any other client would use
(`WHATOMATE_SERVER_URL`), not container-to-container networking, so
there's no coupling either way. Just give it its own port/subdomain and
its own compose stack, same as documented below.

## How it works

1. Logs into Whatomate with its own dedicated service account (see
   `.env.example`) and holds a persistent WebSocket connection — same
   protocol the mobile app uses (`src/context/SocketContext.tsx` there),
   reimplemented here since this needed its own connection anyway. Unlike
   the mobile app, this runs on Node, which correctly receives Whatomate's
   `Set-Cookie` header as a real array — so unlike the app, this service
   gets a genuine, working refresh token and doesn't need the "just extend
   the access token expiry" workaround the app relies on.
2. Also resolves the configured team name to an ID and keeps a cache of
   which of that team's members are managers (`role: 'manager'`),
   refreshed every 5 minutes so a membership change doesn't need a
   restart to take effect (`src/team.ts`).
3. Four event types drive the alerts:
   - **`new_message`** → the agent it's assigned to, phrased like an
     actual incoming message (same as the app's own foreground
     notification). Skipped if that agent's device has a recent
     heartbeat — their local, in-app notification already covers it.
   - **`agent_transfer`** with no `agent_id` on the payload (Whatomate
     omits the field entirely, rather than sending null, when a transfer
     is genuinely unassigned) → *every* manager on the configured team,
     phrased as "New chat needs an agent" rather than a message preview.
     Fires immediately, and — unlike the agent case — always pushes
     regardless of whether a manager's app is open, since there's no
     equivalent local/in-app alert yet for a new queue item to defer to.
     A transfer with no `team_id` either is in the General queue (e.g.
     Technical Support) and goes to the same managers, as "New General
     queue chat". Transfers for any other team are ignored.
   - **`transfer_escalation`** → the users chosen in Whatomate under
     Settings > Chatbot > SLA > Escalation Notify Contacts, as "Customer
     waiting N min". One alert per transfer: Whatomate can raise level 2
     moments after level 1, so later events for the same transfer are
     skipped (remembered in memory, so a restart resets this).
   - **`transfer_expired`** (SLA auto-close) → every manager on the
     configured team, as "Chat auto-closed - please follow up". The event
     doesn't include the SLA notify list or the team.

   The last two only happen when SLA tracking is enabled in Whatomate, and
   all queue alerts open the app's Queue tab when tapped.
4. For everything else, calls Expo's push API
   (`https://exp.host/--/api/v2/push/send`) — Expo relays it through
   Firebase Cloud Messaging to the actual device. This is why **no
   Firebase project of your own is needed to self-host this service**:
   the token registered in `/register` is an Expo push token (minted by
   the app against its own EAS project), not a raw FCM token, so Expo's
   infrastructure — not this service, and not you — is what actually
   talks to Firebase. Point this at your own Whatomate instance and the
   app's Settings at this service's URL, and that's the whole
   dependency. (Expo's push API doesn't require proving ownership of a
   token to send to it by default — see its "Enhanced Security" option
   if that's a concern for your deployment. This service's own endpoints
   below are already gated on real Whatomate auth, though, so an
   unregistered caller can't get a token into the system this way.)

## Compatibility

Like the mobile app, this was verified against Whatomate's actual
behavior (its own `/api/me`, `agent_transfer`/`new_message` WebSocket
events) rather than assumed from docs — there's no clean version string
to pin this against, so see the
[main app's README](https://github.com/jasirsabri/whatomate-agent-app#compatibility--self-hosting)
for the specific behaviors this was checked against.

## Setup

### 1. Create a dedicated Whatomate account for this service

A plain agent-level account is enough — no special permissions needed,
since the WebSocket broadcasts to any authenticated connection regardless
of role. Don't reuse a real person's login.

### 2. Configure

```bash
cp .env.example .env
```
Fill in `WHATOMATE_SERVICE_EMAIL` / `WHATOMATE_SERVICE_PASSWORD` with that
account's credentials, and confirm `WHATOMATE_SERVER_URL` matches your
instance.

### 3. Build and run

```bash
docker compose up -d --build
```

Check it came up cleanly:
```bash
docker compose logs -f push-bridge
```
You should see `[auth] Logged in as ...` and `[ws] connected, auth sent`.
If not, the error will usually say exactly why (wrong credentials, can't
reach the server, etc.).

### 4. Put it behind Nginx with its own subdomain

Same pattern as the main Whatomate deployment — a new subdomain (e.g.
`push.your-domain.com`), reverse-proxied to `127.0.0.1:3001`, with Let's
Encrypt via Certbot. This service only needs to be reachable by the
mobile app, not the public internet at large, but a real domain + TLS is
still the right way to expose it (same reasoning as Whatomate itself).
Runs equally well on the same server as Whatomate itself or a separate
one — see the note in "Why this exists" above.

Once that's set up, `https://push.your-domain.com/health` should return
`{"status":"ok"}`.

## Storage

A single SQLite file (`./data/tokens.db`, mounted as a Docker volume so it
survives container restarts) — just a table mapping each device's Expo
push token to which Whatomate user it belongs to, plus a last-heartbeat
timestamp. No Postgres or Redis needed; the data here is small enough
(one row per device) that SQLite is the right amount of infrastructure,
not an under-powered choice.

## Endpoints

All three below require `Authorization: Bearer <the agent's own Whatomate
access token>` — validated by asking Whatomate's own `/api/me` who it
belongs to, rather than reimplementing token verification here.

- `POST /register` — `{ "expo_push_token": "..." }`. Called once the app
  has a push token and the person is signed in.
- `POST /unregister` — same body. Called on sign-out, so a signed-out
  device stops receiving notifications meant for whoever's no longer
  using it.
- `POST /heartbeat` — same body. Called periodically while the app is
  open and its own socket is connected — see "How it works" above for
  why this exists.
- `GET /health` — no auth, just confirms the service is up.

## Known limitations

- **"Manager" here means team role, not the app's actual permission
  check.** The app's own Queue tab is gated on the `Transfers: Write` org
  permission (see the main app's `useCanManageQueue`), but this service
  decides who to alert using team *role* (`role: 'manager'` on team
  membership) instead — a different, separate concept that just usually
  lines up with it in practice. If someone is a team "manager" without
  also having `Transfers: Write`, they'd get a notification that opens a
  Queue tab their account doesn't actually have — this hasn't been
  device-tested. Doing it "properly" would mean checking each team
  member's actual permission individually (more API calls, more
  complexity); team role was the pragmatic choice for a first version.
- **No retry/dead-letter handling for failed pushes** — if Expo's API
  call fails outright (network issue, Expo's service down), that
  notification is just lost, not queued for retry. Acceptable for a
  first version; the in-app WebSocket + local notification already
  covers the case where the app is open, so this only affects the
  backgrounded/killed case during a genuine outage.
- **No cleanup of dead tokens** — if a token comes back
  `DeviceNotRegistered` from Expo (app uninstalled, etc.), it's logged
  but not removed from the database. Harmless (just a wasted API call
  each time), not correctness-affecting.
