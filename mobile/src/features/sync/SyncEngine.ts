import { SQLiteDatabase } from 'expo-sqlite';
import {
  StudyEvent,
  SyncRequest,
  SyncResponse,
} from '../../../../shared/types';
import { LocalEventStore } from '../../shared/db/LocalEventStore';
import { LocalViewProjector } from '../../shared/db/LocalViewProjector';
import {
  getLamportClock,
  mergeLamport,
  getServerVersion,
  setServerVersion,
} from '../../shared/db/localDatabase';
import { getDeviceId, STUDENT_ID } from '../../shared/db/deviceIdentity';

const SERVER_URL = process.env.EXPO_PUBLIC_SERVER_URL || 'http://localhost:3000';
const SYNC_TIMEOUT_MS = 10000;

export type SyncStatus = 'idle' | 'syncing' | 'success' | 'error' | 'offline';

export interface SyncState {
  status: SyncStatus;
  lastSyncAt: Date | null;
  pendingEventCount: number;
  serverVersion: number;
  lamportClock: number;
  error: string | null;
}

/**
 * SyncEngine orchestrates the sync protocol between local and remote.
 *
 * Sync Flow:
 * 1. Collect all pending (unsynced) local events
 * 2. POST /sync with { deviceId, knownServerVersion, pendingEvents }
 * 3. On success:
 *    a. Mark local events as synced
 *    b. Store remote events locally
 *    c. Apply remote events to local materialized views (merge)
 *    d. Update Lamport clock: max(local, max(remote lamports)) + 1
 *    e. Update known server version
 * 4. On error: keep pending events, retry later
 *
 * OFFLINE BEHAVIOR:
 * - sync() silently fails if network is unavailable
 * - All local events remain pending until next successful sync
 * - No user-visible error for transient network failures
 */
export class SyncEngine {
  private listeners: Set<(state: SyncState) => void> = new Set();
  private _state: SyncState = {
    status: 'idle',
    lastSyncAt: null,
    pendingEventCount: 0,
    serverVersion: 0,
    lamportClock: 0,
    error: null,
  };

  constructor(
    private db: SQLiteDatabase,
    private eventStore: LocalEventStore,
    private projector: LocalViewProjector
  ) {}

  get state(): SyncState {
    return this._state;
  }

  subscribe(listener: (state: SyncState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener(this._state);
    }
  }

  private setState(update: Partial<SyncState>): void {
    this._state = { ...this._state, ...update };
    this.notify();
  }

  /**
   * Refresh sync metadata from DB (for UI display).
   */
  async refreshMeta(): Promise<void> {
    const [pendingCount, serverVersion, lamportClock] = await Promise.all([
      this.eventStore.getPendingCount(),
      getServerVersion(this.db),
      getLamportClock(this.db),
    ]);
    this.setState({ pendingEventCount: pendingCount, serverVersion, lamportClock });
  }

  /**
   * Perform a full sync cycle.
   * Safe to call multiple times; idempotent on the server side.
   */
  async sync(): Promise<boolean> {
    if (this._state.status === 'syncing') return false;

    this.setState({ status: 'syncing', error: null });

    try {
      const [deviceId, pendingEvents, knownServerVersion] = await Promise.all([
        getDeviceId(this.db),
        this.eventStore.getPendingEvents(),
        getServerVersion(this.db),
      ]);

      const request: SyncRequest = {
        deviceId,
        studentId: STUDENT_ID,
        knownServerVersion,
        pendingEvents,
      };

      console.log(
        `[SyncEngine] Syncing: ${pendingEvents.length} pending events, knownVersion=${knownServerVersion}`
      );

      const response = await this.fetchWithTimeout<SyncResponse>(
        `${SERVER_URL}/sync`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        },
        SYNC_TIMEOUT_MS
      );

      if (!response) {
        this.setState({ status: 'offline', error: 'Network unavailable' });
        return false;
      }

      // ── Process successful sync response ─────────────────────────────

      // 1. Mark our local events as synced
      await this.eventStore.markSynced(pendingEvents.map((e) => e.eventId));

      // 2. Filter out events we already have (dedup)
      const existingIds = new Set(
        (await this.db.getAllAsync<{ eventId: string }>(
          `SELECT eventId FROM local_events`
        )).map((r) => r.eventId)
      );

      const trueNewEvents = response.newEvents.filter(
        (e) => !existingIds.has(e.eventId)
      );

      // 3. Store remote events locally
      await this.eventStore.storeRemoteEvents(trueNewEvents);

      // 4. Apply remote events to local materialized views
      if (trueNewEvents.length > 0) {
        await this.projector.applyEvents(trueNewEvents);
      }

      // 5. Update Lamport clock: merge with max remote lamport
      if (response.newEvents.length > 0) {
        const maxRemoteLamport = Math.max(
          ...response.newEvents.map((e) => e.lamportTime)
        );
        await mergeLamport(this.db, maxRemoteLamport);
      }

      // 6. Update known server version
      await setServerVersion(this.db, response.serverVersion);

      const [newPendingCount, newLamport] = await Promise.all([
        this.eventStore.getPendingCount(),
        getLamportClock(this.db),
      ]);

      this.setState({
        status: 'success',
        lastSyncAt: new Date(),
        pendingEventCount: newPendingCount,
        serverVersion: response.serverVersion,
        lamportClock: newLamport,
        error: null,
      });

      console.log(
        `[SyncEngine] Sync success: ${trueNewEvents.length} new events received, serverVersion=${response.serverVersion}`
      );

      return true;
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Sync failed';
      console.error('[SyncEngine] Sync error:', error);
      this.setState({ status: 'error', error });
      return false;
    }
  }

  private async fetchWithTimeout<T>(
    url: string,
    options: RequestInit,
    timeout: number
  ): Promise<T | null> {
    try {
      const controller = new AbortController();
      const id = setTimeout(() => controller.abort(), timeout);

      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      });

      clearTimeout(id);

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      return await response.json() as T;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        console.warn('[SyncEngine] Request timed out');
        return null;
      }
      if (
        err instanceof TypeError &&
        (err.message.includes('Network request failed') ||
          err.message.includes('fetch'))
      ) {
        return null; // Offline
      }
      throw err;
    }
  }
}
