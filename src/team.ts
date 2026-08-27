import axios from 'axios';
import { config } from './config';
import { ensureFreshAccessToken } from './whatomateAuth';

interface Team {
  id: string;
  name: string;
}

interface TeamMember {
  user_id: string;
  role: 'manager' | 'agent';
}

let cachedTeamId: string | null = null;
let cachedManagerUserIds: Set<string> = new Set();

async function resolveTeamId(): Promise<string | null> {
  const token = await ensureFreshAccessToken();
  const response = await axios.get(`${config.whatomateServerUrl}/api/teams`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const teams = response.data?.data?.teams as Team[] | undefined;
  const match = teams?.find(
    (t) => t.name.trim().toLowerCase() === config.teamName.trim().toLowerCase()
  );
  return match?.id ?? null;
}

async function fetchTeamManagerIds(teamId: string): Promise<Set<string>> {
  const token = await ensureFreshAccessToken();
  const response = await axios.get(`${config.whatomateServerUrl}/api/teams/${teamId}/members`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const members = response.data?.data?.members as TeamMember[] | undefined;
  return new Set((members ?? []).filter((m) => m.role === 'manager').map((m) => m.user_id));
}

/** Called once at startup and then periodically (see index.ts) — team
 * membership can change without this service restarting, so a one-time
 * fetch at boot isn't enough on its own. */
export async function refreshManagerCache(): Promise<void> {
  try {
    if (!cachedTeamId) {
      cachedTeamId = await resolveTeamId();
      if (!cachedTeamId) {
        console.error(
          `[team] could not find a team named "${config.teamName}" — check WHATOMATE_TEAM_NAME ` +
            `matches exactly, and that the service account can see it`
        );
        return;
      }
      console.log(`[team] resolved "${config.teamName}" to team id ${cachedTeamId}`);
    }
    cachedManagerUserIds = await fetchTeamManagerIds(cachedTeamId);
    console.log(`[team] refreshed manager list: ${cachedManagerUserIds.size} manager(s)`);
  } catch (err) {
    console.error(
      '[team] failed to refresh manager cache:',
      err instanceof Error ? err.message : err
    );
  }
}

export function getTeamId(): string | null {
  return cachedTeamId;
}

export function getManagerUserIds(): string[] {
  return Array.from(cachedManagerUserIds);
}
