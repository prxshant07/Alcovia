import { useState, useEffect, useRef, useCallback } from 'react';
import { AppState, AppStateStatus } from 'react-native';
import { useApp } from '../../shared/hooks/useApp';
import { FocusSession } from '../../../../shared/types';

const APP_SWITCH_THRESHOLD_MS = 5000; // 5 seconds

export type TimerStatus =
  | 'idle'
  | 'running'
  | 'completed'
  | 'failed_give_up'
  | 'failed_app_switch';

export interface FocusTimerState {
  status: TimerStatus;
  sessionId: string | null;
  targetMinutes: number;
  elapsedSeconds: number;
  remainingSeconds: number;
  progressPercent: number;
}

/**
 * useFocusSession manages the focus session timer lifecycle.
 *
 * CRASH RECOVERY:
 * On mount, we check if there's a RUNNING session in local state.
 * If so, we calculate elapsed time since startedAt and restore the timer.
 * If the app was backgrounded for > 5 seconds during that run, we auto-fail.
 *
 * APP-SWITCH DETECTION:
 * We subscribe to AppState changes. If the app goes to background,
 * we start a 5-second countdown. If it doesn't return in time, we fail the session.
 *
 * OFFLINE FIRST:
 * All timer events (start, complete, fail) go through the app's dispatch
 * which persists locally first. Network is irrelevant to timer operation.
 */
export function useFocusSession() {
  const { state, startFocusSession, completeFocusSession, failFocusSession } = useApp();

  const [timerState, setTimerState] = useState<FocusTimerState>({
    status: 'idle',
    sessionId: null,
    targetMinutes: 25,
    elapsedSeconds: 0,
    remainingSeconds: 25 * 60,
    progressPercent: 0,
  });

  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const backgroundTimeRef = useRef<number | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const targetMinutesRef = useRef<number>(25);
  const startTimeRef = useRef<Date | null>(null);

  // ── Crash Recovery ────────────────────────────────────────────────────────

  useEffect(() => {
    if (!state) return;

    // Find a running session in local state
    const runningSessions = Object.values(state.focusSessions).filter(
      (s) => s.status === 'RUNNING'
    );

    if (runningSessions.length === 0) return;

    // Take the most recent running session
    const session = runningSessions.sort(
      (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
    )[0];

    const startedAt = new Date(session.startedAt);
    const now = new Date();
    const elapsedMs = now.getTime() - startedAt.getTime();
    const elapsedSec = Math.floor(elapsedMs / 1000);
    const targetSec = session.targetMinutes * 60;

    console.log(`[FocusSession] Recovering session ${session.sessionId}, elapsed=${elapsedSec}s`);

    if (elapsedSec >= targetSec) {
      // Session already completed while app was away
      const actualMinutes = Math.floor(elapsedSec / 60);
      completeFocusSession(session.sessionId, actualMinutes);
      return;
    }

    if (elapsedMs > APP_SWITCH_THRESHOLD_MS + 1000) {
      // App was away for too long — auto-fail
      console.log('[FocusSession] Auto-failing due to long background');
      failFocusSession(session.sessionId, 'APP_SWITCH', Math.floor(elapsedSec / 60));
      return;
    }

    // Restore the timer
    sessionIdRef.current = session.sessionId;
    targetMinutesRef.current = session.targetMinutes;
    startTimeRef.current = startedAt;

    setTimerState({
      status: 'running',
      sessionId: session.sessionId,
      targetMinutes: session.targetMinutes,
      elapsedSeconds: elapsedSec,
      remainingSeconds: targetSec - elapsedSec,
      progressPercent: (elapsedSec / targetSec) * 100,
    });

    startTickInterval();
  }, [state?.focusSessions]);

  // ── App State (background detection) ─────────────────────────────────────

  useEffect(() => {
    const subscription = AppState.addEventListener('change', handleAppStateChange);
    return () => subscription.remove();
  }, []);

  const handleAppStateChange = useCallback(
    (nextAppState: AppStateStatus) => {
      if (!sessionIdRef.current) return;

      if (nextAppState === 'background' || nextAppState === 'inactive') {
        backgroundTimeRef.current = Date.now();
        console.log('[FocusSession] App went to background');
      } else if (nextAppState === 'active') {
        if (backgroundTimeRef.current !== null) {
          const bgDuration = Date.now() - backgroundTimeRef.current;
          backgroundTimeRef.current = null;

          if (bgDuration > APP_SWITCH_THRESHOLD_MS) {
            console.log(`[FocusSession] App was in background for ${bgDuration}ms — failing session`);
            handleAppSwitchFail();
          } else {
            console.log(`[FocusSession] App returned within threshold (${bgDuration}ms)`);
          }
        }
      }
    },
    []
  );

  // ── Timer tick ────────────────────────────────────────────────────────────

  const startTickInterval = useCallback(() => {
    if (intervalRef.current) clearInterval(intervalRef.current);

    intervalRef.current = setInterval(() => {
      if (!startTimeRef.current || !sessionIdRef.current) return;

      const now = new Date();
      const elapsedSec = Math.floor(
        (now.getTime() - startTimeRef.current.getTime()) / 1000
      );
      const targetSec = targetMinutesRef.current * 60;
      const remainingSec = Math.max(0, targetSec - elapsedSec);
      const progress = Math.min(100, (elapsedSec / targetSec) * 100);

      setTimerState((prev) => ({
        ...prev,
        elapsedSeconds: elapsedSec,
        remainingSeconds: remainingSec,
        progressPercent: progress,
      }));

      if (remainingSec === 0) {
        handleSessionComplete();
      }
    }, 1000);
  }, []);

  // ── Session lifecycle ─────────────────────────────────────────────────────

  const start = useCallback(
    async (targetMinutes: number) => {
      const sessionId = await startFocusSession(targetMinutes);
      sessionIdRef.current = sessionId;
      targetMinutesRef.current = targetMinutes;
      startTimeRef.current = new Date();

      setTimerState({
        status: 'running',
        sessionId,
        targetMinutes,
        elapsedSeconds: 0,
        remainingSeconds: targetMinutes * 60,
        progressPercent: 0,
      });

      startTickInterval();
    },
    [startFocusSession, startTickInterval]
  );

  const handleSessionComplete = useCallback(async () => {
    if (!sessionIdRef.current) return;

    clearInterval(intervalRef.current!);

    const sessionId = sessionIdRef.current;
    const actualMinutes = targetMinutesRef.current;
    sessionIdRef.current = null;

    await completeFocusSession(sessionId, actualMinutes);

    setTimerState((prev) => ({
      ...prev,
      status: 'completed',
      elapsedSeconds: actualMinutes * 60,
      remainingSeconds: 0,
      progressPercent: 100,
    }));
  }, [completeFocusSession]);

  const giveUp = useCallback(async () => {
    if (!sessionIdRef.current || !startTimeRef.current) return;

    clearInterval(intervalRef.current!);

    const sessionId = sessionIdRef.current;
    const elapsedSec = Math.floor(
      (Date.now() - startTimeRef.current.getTime()) / 1000
    );
    const minutesCompleted = Math.floor(elapsedSec / 60);
    sessionIdRef.current = null;

    await failFocusSession(sessionId, 'GIVE_UP', minutesCompleted);

    setTimerState((prev) => ({
      ...prev,
      status: 'failed_give_up',
    }));
  }, [failFocusSession]);

  const handleAppSwitchFail = useCallback(async () => {
    if (!sessionIdRef.current || !startTimeRef.current) return;

    clearInterval(intervalRef.current!);

    const sessionId = sessionIdRef.current;
    const elapsedSec = Math.floor(
      (Date.now() - startTimeRef.current.getTime()) / 1000
    );
    const minutesCompleted = Math.floor(elapsedSec / 60);
    sessionIdRef.current = null;

    await failFocusSession(sessionId, 'APP_SWITCH', minutesCompleted);

    setTimerState((prev) => ({
      ...prev,
      status: 'failed_app_switch',
    }));
  }, [failFocusSession]);

  const reset = useCallback(() => {
    clearInterval(intervalRef.current!);
    sessionIdRef.current = null;
    startTimeRef.current = null;

    setTimerState({
      status: 'idle',
      sessionId: null,
      targetMinutes: 25,
      elapsedSeconds: 0,
      remainingSeconds: 25 * 60,
      progressPercent: 0,
    });
  }, []);

  useEffect(() => {
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, []);

  return {
    timerState,
    start,
    giveUp,
    reset,
  };
}
