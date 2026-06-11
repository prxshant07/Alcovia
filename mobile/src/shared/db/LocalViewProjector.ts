import { SQLiteDatabase } from 'expo-sqlite';
import {
  StudyEvent,
  FocusSessionStartedPayload,
  FocusSessionCompletedPayload,
  FocusSessionFailedPayload,
  TaskStatusChangedPayload,
  TaskDeletedPayload,
  StudentState,
  FocusSession,
  Task,
  Subject,
  Chapter,
} from '../../../../shared/types';

type DbTask = Omit<Task, 'deleted'> & {
  deleted: number;
};

/**
 * LocalViewProjector applies events to the client's materialized views.
 *
 * Mirror of the server-side ViewProjector — IDENTICAL conflict resolution rules.
 * This is what guarantees convergence: same events + same rules = same state.
 *
 * The projector is:
 * - Idempotent: replaying the same events yields the same state
 * - Deterministic: given the same events in any order, produces the same state
 * - Offline-capable: operates entirely on local SQLite
 */
export class LocalViewProjector {
  constructor(private db: SQLiteDatabase) {}

  async applyEvents(events: StudyEvent[]): Promise<void> {
    // Sort: (lamportTime ASC, deviceId ASC) — identical to server ordering
    const sorted = [...events].sort((a, b) => {
      if (a.lamportTime !== b.lamportTime) return a.lamportTime - b.lamportTime;
      return a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0;
    });

    for (const event of sorted) {
      await this.applyEvent(event);
    }
  }

  private async applyEvent(event: StudyEvent): Promise<void> {
    switch (event.operationType) {
      case 'SubjectCreated':
        await this.applySubjectCreated(event);
        break;
      case 'ChapterCreated':
        await this.applyChapterCreated(event);
        break;
      case 'TaskCreated':
        await this.applyTaskCreated(event);
        break;
      case 'TaskStatusChanged':
        await this.applyTaskStatusChanged(event);
        break;
      case 'TaskDeleted':
        await this.applyTaskDeleted(event);
        break;
      case 'FocusSessionStarted':
        await this.applyFocusSessionStarted(event);
        break;
      case 'FocusSessionCompleted':
        await this.applyFocusSessionCompleted(event);
        break;
      case 'FocusSessionFailed':
        await this.applyFocusSessionFailed(event);
        break;
    }
  }

  private async applySubjectCreated(event: StudyEvent): Promise<void> {
    await this.db.runAsync(
      `INSERT OR IGNORE INTO local_subjects (subjectId, title, lamportTime) VALUES (?, ?, ?)`,
      [event.entityId, (event.payload as { title: string }).title, event.lamportTime]
    );
  }

  private async applyChapterCreated(event: StudyEvent): Promise<void> {
    await this.db.runAsync(
      `INSERT OR IGNORE INTO local_chapters (chapterId, subjectId, title, lamportTime) VALUES (?, ?, ?, ?)`,
      [
        event.entityId,
        (event.payload as { subjectId: string }).subjectId,
        (event.payload as { title: string }).title,
        event.lamportTime,
      ]
    );
  }

  private async applyTaskCreated(event: StudyEvent): Promise<void> {
    const p = event.payload as { taskId: string; chapterId: string; subjectId: string; title: string };
    await this.db.runAsync(
      `INSERT OR IGNORE INTO local_tasks
        (taskId, chapterId, subjectId, title, status, deleted, lamportTime, deviceId)
       VALUES (?, ?, ?, ?, 'NOT_STARTED', 0, ?, ?)`,
      [event.entityId, p.chapterId, p.subjectId, p.title, event.lamportTime, event.deviceId]
    );
  }

  private async applyTaskStatusChanged(event: StudyEvent): Promise<void> {
    const p = event.payload as unknown as TaskStatusChangedPayload;

    const existing = await this.db.getFirstAsync<{
      lamportTime: number;
      deviceId: string;
      deleted: number;
    }>(`SELECT lamportTime, deviceId, deleted FROM local_tasks WHERE taskId = ?`, [event.entityId]);

    if (!existing) return;

    if (!this.incomingWins(existing.lamportTime, existing.deviceId, event)) return;

    await this.db.runAsync(
      `UPDATE local_tasks SET status = ?, lamportTime = ?, deviceId = ?, deleted = 0 WHERE taskId = ?`,
      [p.newStatus, event.lamportTime, event.deviceId, event.entityId]
    );
  }

  private async applyTaskDeleted(event: StudyEvent): Promise<void> {
    const p = event.payload as unknown as TaskDeletedPayload;

    const existing = await this.db.getFirstAsync<{
      lamportTime: number;
      deviceId: string;
    }>(`SELECT lamportTime, deviceId FROM local_tasks WHERE taskId = ?`, [event.entityId]);

    if (!existing) {
      // Create tombstone
      await this.db.runAsync(
        `INSERT OR IGNORE INTO local_tasks
          (taskId, chapterId, subjectId, title, status, deleted, deletedAt, lamportTime, deviceId)
         VALUES (?, '', '', '[deleted]', 'NOT_STARTED', 1, ?, ?, ?)`,
        [event.entityId, p.deletedAt, event.lamportTime, event.deviceId]
      );
      return;
    }

    if (!this.incomingWins(existing.lamportTime, existing.deviceId, event)) return;

    await this.db.runAsync(
      `UPDATE local_tasks SET deleted = 1, deletedAt = ?, lamportTime = ?, deviceId = ? WHERE taskId = ?`,
      [p.deletedAt, event.lamportTime, event.deviceId, event.entityId]
    );
  }

  private async applyFocusSessionStarted(event: StudyEvent): Promise<void> {
    const p = event.payload as unknown as FocusSessionStartedPayload;
    await this.db.runAsync(
      `INSERT OR IGNORE INTO local_focus_sessions
        (sessionId, studentId, targetMinutes, status, startedAt, lamportTime, deviceId)
       VALUES (?, ?, ?, 'RUNNING', ?, ?, ?)`,
      [event.entityId, event.studentId, p.targetMinutes, p.startedAt, event.lamportTime, event.deviceId]
    );
  }

  private async applyFocusSessionCompleted(event: StudyEvent): Promise<void> {
    const p = event.payload as unknown as FocusSessionCompletedPayload;

    const existing = await this.db.getFirstAsync<{
      status: string;
      lamportTime: number;
      deviceId: string;
    }>(`SELECT status, lamportTime, deviceId FROM local_focus_sessions WHERE sessionId = ?`, [
      event.entityId,
    ]);

    if (!existing) return;

    if (existing.status !== 'RUNNING') {
      if (!this.incomingWins(existing.lamportTime, existing.deviceId, event)) return;
    }

    await this.db.runAsync(
      `UPDATE local_focus_sessions
       SET status = 'SUCCESS', completedAt = ?, actualMinutes = ?, lamportTime = ?, deviceId = ?
       WHERE sessionId = ?`,
      [p.completedAt, p.actualMinutes, event.lamportTime, event.deviceId, event.entityId]
    );

    // Update local coins and streak optimistically
    await this.db.runAsync(
      `UPDATE local_student SET coins = coins + 50, todayFocusMinutes = todayFocusMinutes + ? WHERE studentId = ?`,
      [p.actualMinutes, event.studentId]
    );
  }

  private async applyFocusSessionFailed(event: StudyEvent): Promise<void> {
    const p = event.payload as unknown as FocusSessionFailedPayload;

    const existing = await this.db.getFirstAsync<{
      status: string;
      lamportTime: number;
      deviceId: string;
    }>(`SELECT status, lamportTime, deviceId FROM local_focus_sessions WHERE sessionId = ?`, [
      event.entityId,
    ]);

    if (!existing) return;

    if (existing.status !== 'RUNNING') {
      if (!this.incomingWins(existing.lamportTime, existing.deviceId, event)) return;
    }

    const statusMap: Record<string, string> = {
      GIVE_UP: 'FAILED_GIVE_UP',
      APP_SWITCH: 'FAILED_APP_SWITCH',
    };

    await this.db.runAsync(
      `UPDATE local_focus_sessions
       SET status = ?, failedAt = ?, failureReason = ?, actualMinutes = ?, lamportTime = ?, deviceId = ?
       WHERE sessionId = ?`,
      [
        statusMap[p.reason] || 'FAILED_GIVE_UP',
        p.failedAt,
        p.reason,
        p.minutesCompleted,
        event.lamportTime,
        event.deviceId,
        event.entityId,
      ]
    );
  }

  /**
   * Conflict resolution: does the incoming event beat the current view state?
   * Identical rule to server: higher lamport wins, then larger deviceId wins.
   */
  private incomingWins(
    existingLamport: number,
    existingDeviceId: string,
    incoming: StudyEvent
  ): boolean {
    if (incoming.lamportTime !== existingLamport) {
      return incoming.lamportTime > existingLamport;
    }
    return incoming.deviceId > existingDeviceId;
  }

  /**
   * Build complete materialized state from local SQLite.
   */
  async buildLocalState(): Promise<StudentState> {
    const student = await this.db.getFirstAsync<{
      coins: number;
      streak: number;
      todayFocusMinutes: number;
    }>(`SELECT coins, streak, todayFocusMinutes FROM local_student WHERE studentId = 'student-001'`);

    const sessions = await this.db.getAllAsync<FocusSession>(
      `SELECT * FROM local_focus_sessions`
    );

    const tasks = await this.db.getAllAsync<DbTask>(
      `SELECT * FROM local_tasks`
    );

    const subjects = await this.db.getAllAsync<Subject>(
      `SELECT * FROM local_subjects`
    );

    const chapters = await this.db.getAllAsync<Chapter>(
      `SELECT * FROM local_chapters`
    );

    return {
      studentId: 'student-001',
      coins: student?.coins ?? 0,
      streak: student?.streak ?? 0,
      todayFocusMinutes: student?.todayFocusMinutes ?? 0,
      focusSessions: Object.fromEntries(sessions.map((s) => [s.sessionId, s])),
      tasks: Object.fromEntries(
        tasks.map((t) => [t.taskId, { ...t, deleted: t.deleted === 1 }])
      ),
      subjects: Object.fromEntries(subjects.map((s) => [s.subjectId, s])),
      chapters: Object.fromEntries(chapters.map((c) => [c.chapterId, c])),
    };
  }
}
