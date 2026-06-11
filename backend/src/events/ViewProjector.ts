import { AdaptedDatabase } from '../db/sqliteAdapter';
import {
  StudyEvent,
  FocusSession,
  Task,
  Subject,
  Chapter,
  StudentState,
  FocusSessionStartedPayload,
  FocusSessionCompletedPayload,
  FocusSessionFailedPayload,
  TaskStatusChangedPayload,
  TaskDeletedPayload,
  TaskStatus,
} from '../../../shared/types';
import { ConflictResolver } from './ConflictResolver';

/**
 * ViewProjector applies events to build/update materialized views.
 *
 * Architecture:
 * - Events are the source of truth
 * - Materialized views are derived from events
 * - Views are updated incrementally (apply new events to existing view)
 * - Views can be rebuilt from scratch by replaying all events
 *
 * This is exactly the "event sourcing + materialized view" pattern.
 */
export class ViewProjector {
  constructor(private db: AdaptedDatabase) {}

  /**
   * Apply a batch of events to update the materialized views.
   * Events must already be sorted (use ConflictResolver.sortEvents).
   * This is idempotent - replaying the same events yields the same state.
   */
  applyEvents(events: StudyEvent[]): void {
    const sorted = ConflictResolver.sortEvents(
      ConflictResolver.deduplicate(events)
    );

    const tx = this.db.transaction((evts: StudyEvent[]) => {
      for (const event of evts) {
        this.applyEvent(event);
      }
    });

    tx(sorted);
  }

  private applyEvent(event: StudyEvent): void {
    switch (event.operationType) {
      case 'SubjectCreated':
        this.applySubjectCreated(event);
        break;
      case 'ChapterCreated':
        this.applyChapterCreated(event);
        break;
      case 'TaskCreated':
        this.applyTaskCreated(event);
        break;
      case 'TaskStatusChanged':
        this.applyTaskStatusChanged(event);
        break;
      case 'TaskDeleted':
        this.applyTaskDeleted(event);
        break;
      case 'FocusSessionStarted':
        this.applyFocusSessionStarted(event);
        break;
      case 'FocusSessionCompleted':
        this.applyFocusSessionCompleted(event);
        break;
      case 'FocusSessionFailed':
        this.applyFocusSessionFailed(event);
        break;
      // FocusSessionRewarded is handled by RewardProcessor, not here
      default:
        break;
    }
  }

  private applySubjectCreated(event: StudyEvent): void {
    this.db.prepare(`
      INSERT OR IGNORE INTO subjects_view (subjectId, title, lamportTime)
      VALUES (@subjectId, @title, @lamportTime)
    `).run({
      subjectId: event.entityId,
      title: (event.payload as { title: string }).title,
      lamportTime: event.lamportTime,
    });
  }

  private applyChapterCreated(event: StudyEvent): void {
    this.db.prepare(`
      INSERT OR IGNORE INTO chapters_view (chapterId, subjectId, title, lamportTime)
      VALUES (@chapterId, @subjectId, @title, @lamportTime)
    `).run({
      chapterId: event.entityId,
      subjectId: (event.payload as { subjectId: string }).subjectId,
      title: (event.payload as { title: string }).title,
      lamportTime: event.lamportTime,
    });
  }

  private applyTaskCreated(event: StudyEvent): void {
    const p = event.payload as {
      taskId: string;
      chapterId: string;
      subjectId: string;
      title: string;
    };

    this.db.prepare(`
      INSERT OR IGNORE INTO tasks_view
        (taskId, chapterId, subjectId, title, status, deleted, lamportTime, deviceId, winningEventId)
      VALUES
        (@taskId, @chapterId, @subjectId, @title, 'NOT_STARTED', 0, @lamportTime, @deviceId, @winningEventId)
    `).run({
      taskId: event.entityId,
      chapterId: p.chapterId,
      subjectId: p.subjectId,
      title: p.title,
      lamportTime: event.lamportTime,
      deviceId: event.deviceId,
      winningEventId: event.eventId,
    });
  }

  private applyTaskStatusChanged(event: StudyEvent): void {
    const p = event.payload as unknown as TaskStatusChangedPayload;

    // Pure LWW with 3-way tiebreak: (lamportTime DESC, deviceId DESC, eventId DESC)
    // This guarantees a strict total order even when lamport+deviceId are equal.
    const existing = this.db.prepare(
      `SELECT lamportTime, deviceId, winningEventId FROM tasks_view WHERE taskId = @taskId`
    ).get({ taskId: event.entityId }) as
      | { lamportTime: number; deviceId: string; winningEventId: string }
      | undefined;

    if (!existing) return; // Task doesn't exist yet, ignore

    const currentWins = this.currentViewWins(
      existing.lamportTime,
      existing.deviceId,
      existing.winningEventId,
      event.lamportTime,
      event.deviceId,
      event.eventId
    );

    if (!currentWins) {
      this.db.prepare(`
        UPDATE tasks_view
        SET status = @status, lamportTime = @lamportTime, deviceId = @deviceId,
            deleted = 0, winningEventId = @winningEventId
        WHERE taskId = @taskId
      `).run({
        taskId: event.entityId,
        status: p.newStatus,
        lamportTime: event.lamportTime,
        deviceId: event.deviceId,
        winningEventId: event.eventId,
      });
    }
  }

  private applyTaskDeleted(event: StudyEvent): void {
    const p = event.payload as unknown as TaskDeletedPayload;

    const existing = this.db.prepare(
      `SELECT lamportTime, deviceId, winningEventId FROM tasks_view WHERE taskId = @taskId`
    ).get({ taskId: event.entityId }) as
      | { lamportTime: number; deviceId: string; winningEventId: string }
      | undefined;

    if (!existing) {
      // Task might not exist yet on this node - create tombstone
      this.db.prepare(`
        INSERT OR IGNORE INTO tasks_view
          (taskId, chapterId, subjectId, title, status, deleted, deletedAt,
           lamportTime, deviceId, winningEventId)
        VALUES
          (@taskId, '', '', '[deleted]', 'NOT_STARTED', 1, @deletedAt,
           @lamportTime, @deviceId, @winningEventId)
      `).run({
        taskId: event.entityId,
        deletedAt: p.deletedAt,
        lamportTime: event.lamportTime,
        deviceId: event.deviceId,
        winningEventId: event.eventId,
      });
      return;
    }

    const currentWins = this.currentViewWins(
      existing.lamportTime,
      existing.deviceId,
      existing.winningEventId,
      event.lamportTime,
      event.deviceId,
      event.eventId
    );

    if (!currentWins) {
      this.db.prepare(`
        UPDATE tasks_view
        SET deleted = 1, deletedAt = @deletedAt, lamportTime = @lamportTime,
            deviceId = @deviceId, winningEventId = @winningEventId
        WHERE taskId = @taskId
      `).run({
        taskId: event.entityId,
        deletedAt: p.deletedAt,
        lamportTime: event.lamportTime,
        deviceId: event.deviceId,
        winningEventId: event.eventId,
      });
    }
  }

  private applyFocusSessionStarted(event: StudyEvent): void {
    const p = event.payload as unknown as FocusSessionStartedPayload;

    this.db.prepare(`
      INSERT OR IGNORE INTO focus_sessions_view
        (sessionId, studentId, targetMinutes, status, startedAt, lamportTime, deviceId)
      VALUES
        (@sessionId, @studentId, @targetMinutes, 'RUNNING', @startedAt, @lamportTime, @deviceId)
    `).run({
      sessionId: event.entityId,
      studentId: event.studentId,
      targetMinutes: p.targetMinutes,
      startedAt: p.startedAt,
      lamportTime: event.lamportTime,
      deviceId: event.deviceId,
    });
  }

  private applyFocusSessionCompleted(event: StudyEvent): void {
    const p = event.payload as unknown as FocusSessionCompletedPayload;

    const existing = this.db.prepare(
      `SELECT status, lamportTime, deviceId FROM focus_sessions_view WHERE sessionId = @sessionId`
    ).get({ sessionId: event.entityId }) as
      | { status: string; lamportTime: number; deviceId: string }
      | undefined;

    if (!existing) return;

    // Session can only transition to terminal state once
    if (existing.status !== 'RUNNING') {
      const currentWins = this.currentViewWins(
        existing.lamportTime,
        existing.deviceId,
        '', // focus sessions don't track winningEventId
        event.lamportTime,
        event.deviceId,
        event.eventId
      );
      if (currentWins) return;
    }

    this.db.prepare(`
      UPDATE focus_sessions_view
      SET status = 'SUCCESS',
          completedAt = @completedAt,
          actualMinutes = @actualMinutes,
          lamportTime = @lamportTime,
          deviceId = @deviceId
      WHERE sessionId = @sessionId
    `).run({
      sessionId: event.entityId,
      completedAt: p.completedAt,
      actualMinutes: p.actualMinutes,
      lamportTime: event.lamportTime,
      deviceId: event.deviceId,
    });
  }

  private applyFocusSessionFailed(event: StudyEvent): void {
    const p = event.payload as unknown as FocusSessionFailedPayload;

    const existing = this.db.prepare(
      `SELECT status, lamportTime, deviceId FROM focus_sessions_view WHERE sessionId = @sessionId`
    ).get({ sessionId: event.entityId }) as
      | { status: string; lamportTime: number; deviceId: string }
      | undefined;

    if (!existing) return;

    if (existing.status !== 'RUNNING') {
      const currentWins = this.currentViewWins(
        existing.lamportTime,
        existing.deviceId,
        '',
        event.lamportTime,
        event.deviceId,
        event.eventId
      );
      if (currentWins) return;
    }

    const statusMap: Record<string, string> = {
      GIVE_UP: 'FAILED_GIVE_UP',
      APP_SWITCH: 'FAILED_APP_SWITCH',
    };

    this.db.prepare(`
      UPDATE focus_sessions_view
      SET status = @status,
          failedAt = @failedAt,
          failureReason = @reason,
          actualMinutes = @actualMinutes,
          lamportTime = @lamportTime,
          deviceId = @deviceId
      WHERE sessionId = @sessionId
    `).run({
      sessionId: event.entityId,
      status: statusMap[p.reason] || 'FAILED_GIVE_UP',
      failedAt: p.failedAt,
      reason: p.reason,
      actualMinutes: p.minutesCompleted,
      lamportTime: event.lamportTime,
      deviceId: event.deviceId,
    });
  }

  /**
   * Determines whether the current view state beats the incoming event.
   *
   * 3-way tiebreak: (lamportTime DESC, deviceId DESC, eventId DESC)
   * - lamportTime: logical clock (causal ordering)
   * - deviceId: stable lexicographic tiebreak for concurrent events
   * - eventId: UUID tiebreak for the pathological case where same device
   *   produces two events with the same lamport clock (physically impossible
   *   in production, but must be handled for formal convergence proof)
   *
   * Returns true if the existing view state wins (incoming event is ignored).
   */
  private currentViewWins(
    existingLamport: number,
    existingDeviceId: string,
    existingEventId: string,
    newLamport: number,
    newDeviceId: string,
    newEventId: string
  ): boolean {
    if (existingLamport !== newLamport) {
      return existingLamport > newLamport;
    }
    if (existingDeviceId !== newDeviceId) {
      return existingDeviceId > newDeviceId;
    }
    // Final tiebreak: lexicographically larger eventId wins
    return existingEventId >= newEventId;
  }

  private getWinningEventForEntity(
    entityId: string,
    operationType: string
  ): StudyEvent | null {
    const row = this.db.prepare(`
      SELECT * FROM events
      WHERE entityId = @entityId AND operationType = @operationType
      ORDER BY lamportTime DESC, deviceId DESC
      LIMIT 1
    `).get({ entityId, operationType }) as
      | (Omit<StudyEvent, 'payload'> & { payload: string })
      | undefined;

    if (!row) return null;
    return { ...row, payload: JSON.parse(row.payload) };
  }

  /**
   * Build the complete server-side student state for a given student.
   */
  buildStudentState(studentId: string): StudentState {
    const student = this.db.prepare(
      `SELECT * FROM students WHERE studentId = @studentId`
    ).get({ studentId }) as
      | { coins: number; streak: number; todayFocusMinutes: number }
      | undefined;

    const sessions = this.db.prepare(
      `SELECT * FROM focus_sessions_view WHERE studentId = @studentId`
    ).all({ studentId }) as FocusSession[];

    const tasks = this.db.prepare(
      `SELECT * FROM tasks_view`
    ).all() as Task[];

    const subjects = this.db.prepare(
      `SELECT * FROM subjects_view`
    ).all() as Subject[];

    const chapters = this.db.prepare(
      `SELECT * FROM chapters_view`
    ).all() as Chapter[];

    return {
      studentId,
      coins: student?.coins ?? 0,
      streak: student?.streak ?? 0,
      todayFocusMinutes: student?.todayFocusMinutes ?? 0,
      focusSessions: Object.fromEntries(sessions.map((s) => [s.sessionId, s])),
      // Coerce SQLite integer (0/1) to boolean for `deleted` field
      tasks: Object.fromEntries(
        tasks.map((t) => [t.taskId, { ...t, deleted: Boolean((t as unknown as { deleted: number | boolean }).deleted) }])
      ),
      subjects: Object.fromEntries(subjects.map((s) => [s.subjectId, s])),
      chapters: Object.fromEntries(chapters.map((c) => [c.chapterId, c])),
    };
  }
}
