import { AdaptedDatabase } from '../db/sqliteAdapter';
import { StudyEvent } from '../../../shared/types';

export interface StoredEvent extends StudyEvent {
  serverVersion: number;
  receivedAt: string;
}

/**
 * EventStore manages the immutable append-only event log on the server.
 *
 * Key invariants:
 * - eventId is globally unique (UUID from client)
 * - serverVersion is a monotonically increasing integer assigned by the server
 * - Duplicate eventIds are silently ignored (idempotent inserts)
 */
export class EventStore {
  constructor(private db: AdaptedDatabase) {}

  /**
   * Insert a batch of events. Returns the new server version.
   * Uses a transaction to ensure atomicity.
   * Duplicate events (same eventId) are silently skipped.
   */
  insertEvents(events: StudyEvent[]): number {
    if (events.length === 0) {
      return this.getCurrentVersion();
    }

    const insertTx = this.db.transaction((evts: StudyEvent[]) => {
      const insertStmt = this.db.prepare(`
        INSERT OR IGNORE INTO events
          (eventId, entityId, entityType, operationType, studentId,
           deviceId, lamportTime, payload, createdAt)
        VALUES
          (@eventId, @entityId, @entityType, @operationType, @studentId,
           @deviceId, @lamportTime, @payload, @createdAt)
      `);

      const bumpVersion = this.db.prepare(`
        UPDATE server_version SET version = version + 1 WHERE id = 1
      `);

      const getVersion = this.db.prepare(
        `SELECT version FROM server_version WHERE id = 1`
      );

      for (const evt of evts) {
        const result = insertStmt.run({
          ...evt,
          payload: JSON.stringify(evt.payload),
        });

        // Only bump version if the event was actually inserted (not a duplicate)
        if (result.changes > 0) {
          bumpVersion.run();
        }
      }

      return (getVersion.get() as { version: number }).version;
    });

    return insertTx(events) as number;
  }

  /**
   * Get all events with serverVersion > knownVersion.
   * This is the core of efficient delta sync.
   */
  getEventsSince(studentId: string, knownVersion: number): StoredEvent[] {
    // We assign server versions via rowid ordering.
    // Events with rowid > knownVersion are "new" to the client.
    const rows = this.db
      .prepare(
        `
        SELECT
          e.*,
          e.rowid AS serverVersion
        FROM events e
        WHERE e.studentId = @studentId
          AND e.rowid > @knownVersion
        ORDER BY e.rowid ASC
      `
      )
      .all({ studentId, knownVersion }) as Array<
      Omit<StoredEvent, 'payload'> & { payload: string }
    >;

    return rows.map((row) => ({
      ...row,
      payload: JSON.parse(row.payload),
    }));
  }

  /**
   * Get all events for an entity, ordered by (lamportTime, deviceId).
   * This ordering implements our conflict resolution strategy.
   */
  getEventsForEntity(entityId: string): StoredEvent[] {
    const rows = this.db
      .prepare(
        `
        SELECT e.*, e.rowid AS serverVersion
        FROM events e
        WHERE e.entityId = @entityId
        ORDER BY e.lamportTime ASC, e.deviceId ASC
      `
      )
      .all({ entityId }) as Array<
      Omit<StoredEvent, 'payload'> & { payload: string }
    >;

    return rows.map((row) => ({
      ...row,
      payload: JSON.parse(row.payload),
    }));
  }

  getCurrentVersion(): number {
    const row = this.db
      .prepare(`SELECT version FROM server_version WHERE id = 1`)
      .get() as { version: number };
    return row.version;
  }

  /**
   * Check if an event already exists (for dedup logging).
   */
  eventExists(eventId: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 FROM events WHERE eventId = @eventId`)
      .get({ eventId });
    return !!row;
  }

  /**
   * Get all events for debug purposes.
   */
  getAllEvents(studentId: string): StoredEvent[] {
    const rows = this.db
      .prepare(
        `
        SELECT e.*, e.rowid AS serverVersion
        FROM events e
        WHERE e.studentId = @studentId
        ORDER BY e.lamportTime ASC, e.deviceId ASC
      `
      )
      .all({ studentId }) as Array<
      Omit<StoredEvent, 'payload'> & { payload: string }
    >;

    return rows.map((row) => ({
      ...row,
      payload: JSON.parse(row.payload),
    }));
  }
}
