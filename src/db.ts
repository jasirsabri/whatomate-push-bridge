import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { config } from './config';

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });

export const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS devices (
    expo_push_token TEXT PRIMARY KEY,
    whatomate_user_id TEXT NOT NULL,
    registered_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_heartbeat_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_devices_user ON devices(whatomate_user_id);
`);

export interface DeviceRow {
  expo_push_token: string;
  whatomate_user_id: string;
  registered_at: string;
  last_heartbeat_at: string | null;
}

export function registerDevice(userId: string, expoPushToken: string): void {
  db.prepare(
    `INSERT INTO devices (expo_push_token, whatomate_user_id, registered_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(expo_push_token) DO UPDATE SET whatomate_user_id = excluded.whatomate_user_id`
  ).run(expoPushToken, userId);
}

export function unregisterDevice(expoPushToken: string): void {
  db.prepare(`DELETE FROM devices WHERE expo_push_token = ?`).run(expoPushToken);
}

export function recordHeartbeat(expoPushToken: string): void {
  db.prepare(
    `UPDATE devices SET last_heartbeat_at = datetime('now') WHERE expo_push_token = ?`
  ).run(expoPushToken);
}

export function getDevicesForUser(userId: string): DeviceRow[] {
  return db.prepare(`SELECT * FROM devices WHERE whatomate_user_id = ?`).all(userId) as DeviceRow[];
}

/** A device is "alive" (app open) if its heartbeat is recent — the app's
 * own local notification already covers this case with smarter
 * suppression than we can do server-side, so we skip pushing to it. */
export function isDeviceAlive(row: DeviceRow): boolean {
  if (!row.last_heartbeat_at) return false;
  const lastBeat = new Date(row.last_heartbeat_at + 'Z').getTime(); // SQLite datetime() is UTC
  return Date.now() - lastBeat < config.heartbeatStaleAfterMs;
}
