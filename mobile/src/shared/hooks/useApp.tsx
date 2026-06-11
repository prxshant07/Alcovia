import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useCallback,
} from 'react';
import { v4 as uuidv4 } from 'uuid';
import { SQLiteDatabase } from 'expo-sqlite';
import {
  StudyEvent,
  StudentState,
  TaskStatus,
  FocusSessionStatus,
  EventType,
} from '../../../../shared/types';
import { LocalEventStore } from '../../shared/db/LocalEventStore';
import { LocalViewProjector } from '../../shared/db/LocalViewProjector';
import { SyncEngine, SyncState } from '../../features/sync/SyncEngine';
import {
  getLamportClock,
  incrementLamport,
  getLocalDb,
} from '../../shared/db/localDatabase';
import { getDeviceId, STUDENT_ID } from '../../shared/db/deviceIdentity';

// ─────────────────────────────────────────────────────────────────────────────
// Context types
// ─────────────────────────────────────────────────────────────────────────────

interface AppContextValue {
  state: StudentState | null;
  syncState: SyncState;
  isOnline: boolean;
  deviceId: string;
  isLoading: boolean;

  // Focus session actions
  startFocusSession(targetMinutes: number): Promise<string>;
  completeFocusSession(sessionId: string, actualMinutes: number): Promise<void>;
  failFocusSession(
    sessionId: string,
    reason: 'GIVE_UP' | 'APP_SWITCH',
    minutesCompleted: number
  ): Promise<void>;

  // Task actions
  updateTaskStatus(taskId: string, newStatus: TaskStatus, previousStatus: TaskStatus): Promise<void>;
  deleteTask(taskId: string): Promise<void>;

  // Sync control
  syncNow(): Promise<void>;
  setOnline(online: boolean): void;

  // Dev panel
  reloadState(): Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

// ─────────────────────────────────────────────────────────────────────────────
// Provider
// ─────────────────────────────────────────────────────────────────────────────

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<StudentState | null>(null);
  const [syncState, setSyncState] = useState<SyncState>({
    status: 'idle',
    lastSyncAt: null,
    pendingEventCount: 0,
    serverVersion: 0,
    lamportClock: 0,
    error: null,
  });
  const [isOnline, setIsOnline] = useState(true);
  const [deviceId, setDeviceId] = useState('');
  const [isLoading, setIsLoading] = useState(true);

  const dbRef = useRef<SQLiteDatabase | null>(null);
  const eventStoreRef = useRef<LocalEventStore | null>(null);
  const projectorRef = useRef<LocalViewProjector | null>(null);
  const syncEngineRef = useRef<SyncEngine | null>(null);
  const syncIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const initializedRef = useRef(false);

  // ── Initialize ──────────────────────────────────────────────────────────

  useEffect(() => {
    if (initializedRef.current) {
      return;
    }

    initializedRef.current = true;

    let mounted = true;

    async function init() {
      try {
        const db = await getLocalDb();
        const eventStore = new LocalEventStore(db);
        const projector = new LocalViewProjector(db);
        const syncEngine = new SyncEngine(db, eventStore, projector);

        dbRef.current = db;
        eventStoreRef.current = eventStore;
        projectorRef.current = projector;
        syncEngineRef.current = syncEngine;

        // Load device ID
        const did = await getDeviceId(db);
        if (mounted) setDeviceId(did);

        // Subscribe to sync state changes
        syncEngine.subscribe((s) => {
          if (mounted) setSyncState(s);
        });

        // Rebuild materialized state from all events (crash recovery)
        const allEvents = await eventStore.getAllEventsSorted();
        if (allEvents.length > 0) {
          await projector.applyEvents(allEvents);
        }

        const localState = await projector.buildLocalState();
        if (mounted) setState(localState);

        await syncEngine.refreshMeta();

        console.log('[AppProvider] Running initial sync');

        await syncEngine.sync();

        await refreshState();

        if (mounted) setIsLoading(false);

        // Auto-sync every 30 seconds when online
        syncIntervalRef.current = setInterval(() => {
          if (syncEngineRef.current && isOnline) {
            syncEngineRef.current.sync().then(() => {
              refreshState();
            });
          }
        }, 30000);
      } catch (err) {
        console.error('[AppProvider] Init error:', err);
        if (mounted) setIsLoading(false);
      }
    }

    init();

    return () => {
      mounted = false;

      if (syncIntervalRef.current) {
        clearInterval(syncIntervalRef.current);
      }
    };
  }, []);

  // ── Helpers ──────────────────────────────────────────────────────────────

  const refreshState = useCallback(async () => {
    if (!projectorRef.current) return;
    const newState = await projectorRef.current.buildLocalState();
    setState(newState);
    if (syncEngineRef.current) {
      await syncEngineRef.current.refreshMeta();
    }
  }, []);

  /**
   * Core event dispatch function.
   *
   * 1. Generate event with current Lamport clock
   * 2. Persist to local event store
   * 3. Apply to local materialized view (immediate UI update)
   * 4. Refresh React state
   */
  const dispatch = useCallback(
    async (
      entityId: string,
      entityType: StudyEvent['entityType'],
      operationType: EventType,
      payload: Record<string, unknown>
    ): Promise<StudyEvent> => {
      if (!dbRef.current || !eventStoreRef.current || !projectorRef.current) {
        throw new Error('App not initialized');
      }

      const db = dbRef.current;
      const lamportTime = await incrementLamport(db);
      const did = await getDeviceId(db);

      const event: StudyEvent = {
        eventId: uuidv4(),
        entityId,
        entityType,
        operationType,
        studentId: STUDENT_ID,
        deviceId: did,
        lamportTime,
        payload,
        createdAt: new Date().toISOString(),
      };

      // 1. Persist locally (offline-first: this ALWAYS succeeds)
      await eventStoreRef.current.appendEvent(event);

      // 2. Apply to local materialized view (immediate UI update)
      await projectorRef.current.applyEvents([event]);

      // 3. Refresh React state
      await refreshState();

      return event;
    },
    [refreshState]
  );

  // ── Focus Session Actions ─────────────────────────────────────────────────

  const startFocusSession = useCallback(
    async (targetMinutes: number): Promise<string> => {
      const sessionId = uuidv4();
      await dispatch(sessionId, 'FocusSession', 'FocusSessionStarted', {
        sessionId,
        targetMinutes,
        startedAt: new Date().toISOString(),
      });
      return sessionId;
    },
    [dispatch]
  );

  const completeFocusSession = useCallback(
    async (sessionId: string, actualMinutes: number): Promise<void> => {
      await dispatch(sessionId, 'FocusSession', 'FocusSessionCompleted', {
        sessionId,
        actualMinutes,
        completedAt: new Date().toISOString(),
      });
    },
    [dispatch]
  );

  const failFocusSession = useCallback(
    async (
      sessionId: string,
      reason: 'GIVE_UP' | 'APP_SWITCH',
      minutesCompleted: number
    ): Promise<void> => {
      await dispatch(sessionId, 'FocusSession', 'FocusSessionFailed', {
        sessionId,
        reason,
        failedAt: new Date().toISOString(),
        minutesCompleted,
      });
    },
    [dispatch]
  );

  // ── Task Actions ─────────────────────────────────────────────────────────

  const updateTaskStatus = useCallback(
    async (taskId: string, newStatus: TaskStatus, previousStatus: TaskStatus): Promise<void> => {
      await dispatch(taskId, 'Task', 'TaskStatusChanged', {
        taskId,
        newStatus,
        previousStatus,
      });
    },
    [dispatch]
  );

  const deleteTask = useCallback(
    async (taskId: string): Promise<void> => {
      await dispatch(taskId, 'Task', 'TaskDeleted', {
        taskId,
        deletedAt: new Date().toISOString(),
      });
    },
    [dispatch]
  );

  // ── Sync Controls ─────────────────────────────────────────────────────────

  const syncNow = useCallback(async (): Promise<void> => {
    if (!syncEngineRef.current || !isOnline) return;
    await syncEngineRef.current.sync();
    await refreshState();
  }, [isOnline, refreshState]);

  const setOnline = useCallback((online: boolean): void => {
    setIsOnline(online);
    if (online && syncEngineRef.current) {
      // Auto-sync when coming back online
      syncEngineRef.current.sync().then(() => refreshState());
    }
  }, [refreshState]);

  const reloadState = useCallback(async (): Promise<void> => {
    await refreshState();
  }, [refreshState]);

  // ── Context value ─────────────────────────────────────────────────────────

  const value: AppContextValue = {
    state,
    syncState,
    isOnline,
    deviceId,
    isLoading,
    startFocusSession,
    completeFocusSession,
    failFocusSession,
    updateTaskStatus,
    deleteTask,
    syncNow,
    setOnline,
    reloadState,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
