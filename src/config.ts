import 'dotenv/config';

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const config = {
  whatomateServerUrl: required('WHATOMATE_SERVER_URL').replace(/\/+$/, ''),
  serviceEmail: required('WHATOMATE_SERVICE_EMAIL'),
  servicePassword: required('WHATOMATE_SERVICE_PASSWORD'),
  port: parseInt(process.env.PORT ?? '3001', 10),
  dbPath: process.env.DB_PATH ?? './data/tokens.db',
  // A device counts as "alive" (app open, local notification already
  // covering it) if its heartbeat arrived within this window. Wider than
  // the app's own heartbeat interval to tolerate one missed beat before
  // treating the device as backgrounded.
  heartbeatStaleAfterMs: parseInt(process.env.HEARTBEAT_STALE_AFTER_MS ?? '45000', 10),
  // Same team the app itself is scoped to (see the app's Settings screen)
  // — used to find which managers should get "new chat needs an agent"
  // alerts. Matches the app's own default so this doesn't need touching
  // for the common case.
  teamName: process.env.WHATOMATE_TEAM_NAME ?? 'Sales Team',
};

export function whatomateWsUrl(): string {
  return config.whatomateServerUrl.replace(/^http/, 'ws') + '/ws';
}
