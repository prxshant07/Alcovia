import { SQLiteDatabase } from 'expo-sqlite';
import { StudyEvent } from '../../../../shared/types';

/**
 * LocalEventStore manages the client-side event log.
 *
 * All events are persisted here BEFORE being applied to the UI state.
 * Events start with synced=0 and are marked synced=1 after a successful sync.
 *
 * On crash/restart, we replay all events to rebuild materialized state.
 */
export class LocalEventStore {
  constructor(private db: SQLiteDatabase) {}

  /**
   * Persist a local event.
   * Called immediately when user performs any action (offline-first).
   */
  async appendEvent(event: StudyEvent): Promise<void> {
    await this.db.runAsync(
      `INSERT OR IGNORE INTO local_events
        (eventId, entityId, entityType, operationType, studentId,
         deviceId, lamportTime, payload, createdAt, synced)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      [
        event.eventId,
        event.entityId,
        event.entityType,
        event.operationType,
        event.studentId,
        event.deviceId,
        event.lamportTime,
        JSON.stringify(event.payload),
        event.createdAt,
      ]
    );
  }

  /**
   * Get all events that have NOT been synced to the server yet.
   * These are sent in the next sync call.
   */
  async getPendingEvents(): Promise<StudyEvent[]> {
    const rows = await this.db.getAllAsync<
      Omit<StudyEvent, 'payload'> & { payload: string }
    >(
      `SELECT * FROM local_events WHERE synced = 0 ORDER BY lamportTime ASC, deviceId ASC`
    );
    return rows.map((r) => ({ ...r, payload: JSON.parse(r.payload) }));
  }

  /**
   * Mark events as synced after a successful server sync.
   */
  async markSynced(eventIds: string[]): Promise<void> {
    if (eventIds.length === 0) return;
    const placeholders = eventIds.map(() => '?').join(',');
    await this.db.runAsync(
      `UPDATE local_events SET synced = 1 WHERE eventId IN (${placeholders})`,
      eventIds
    );
  }

  /**
   * Store events received from server (remote events from other devices).
   * These are marked as already-synced.
   */
  async storeRemoteEvents(events: StudyEvent[]): Promise<void> {
    for (const event of events) {
      await this.db.runAsync(
        `INSERT OR IGNORE INTO local_events
          (eventId, entityId, entityType, operationType, studentId,
           deviceId, lamportTime, payload, createdAt, synced)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [
          event.eventId,
          event.entityId,
          event.entityType,
          event.operationType,
          event.studentId,
          event.deviceId,
          event.lamportTime,
          JSON.stringify(event.payload),
          event.createdAt,
        ]
      );
    }
  }

  /**
   * Get ALL events ordered by (lamportTime, deviceId).
   * Used for rebuilding materialized state after crash/restart.
   */
  async getAllEventsSorted(): Promise<StudyEvent[]> {
    const rows = await this.db.getAllAsync<
      Omit<StudyEvent, 'payload'> & { payload: string }
    >(
      `SELECT * FROM local_events ORDER BY lamportTime ASC, deviceId ASC`
    );
    return rows.map((r) => ({ ...r, payload: JSON.parse(r.payload) }));
  }

  /**
   * Get count of pending (unsynced) events.
   */
  async getPendingCount(): Promise<number> {
    const row = await this.db.getFirstAsync<{ count: number }>(
      `SELECT COUNT(*) as count FROM local_events WHERE synced = 0`
    );
    return row?.count ?? 0;
  }
}
