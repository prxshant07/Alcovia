import { v4 as uuidv4 } from 'uuid';
import { SQLiteDatabase } from 'expo-sqlite';

/**
 * DeviceIdentity manages the persistent device identifier.
 *
 * The deviceId is:
 * - Generated once on first app launch
 * - Stored in SQLite (survives app restarts)
 * - Used in every event to identify the originating device
 * - Used as the tiebreaker in Lamport clock conflict resolution
 *
 * We intentionally do NOT use the platform device ID because:
 * - It requires permissions
 * - It changes on some devices
 * - We want to support multiple "devices" in testing
 */

let _cachedDeviceId: string | null = null;

export async function getDeviceId(db: SQLiteDatabase): Promise<string> {
  if (_cachedDeviceId) return _cachedDeviceId;

  const row = await db.getFirstAsync<{ value: string }>(
    `SELECT value FROM sync_metadata WHERE key = 'deviceId'`
  );

  if (row?.value) {
    _cachedDeviceId = row.value;
    return row.value;
  }

  // First time: generate and persist
  const newId = `device-${uuidv4().substring(0, 8)}`;
  await db.runAsync(
    `INSERT OR REPLACE INTO sync_metadata (key, value) VALUES ('deviceId', ?)`,
    [newId]
  );
  _cachedDeviceId = newId;
  return newId;
}

/**
 * For testing: override the device ID (e.g. to simulate "device-A" and "device-B")
 */
export async function setDeviceId(db: SQLiteDatabase, deviceId: string): Promise<void> {
  await db.runAsync(
    `INSERT OR REPLACE INTO sync_metadata (key, value) VALUES ('deviceId', ?)`,
    [deviceId]
  );
  _cachedDeviceId = deviceId;
}

export const STUDENT_ID = 'student-001';
