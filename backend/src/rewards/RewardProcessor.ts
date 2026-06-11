import { AdaptedDatabase } from '../db/sqliteAdapter';
import { StudyEvent, FocusSessionCompletedPayload, RewardResult } from '../../../shared/types';
import { AutomationLayer } from '../automation/AutomationLayer';

const COINS_PER_SESSION = 50;

/**
 * RewardProcessor grants rewards for completed focus sessions.
 *
 * IDEMPOTENCY GUARANTEE:
 * The processed_sessions table acts as an idempotency key store.
 * We use a database transaction with an INSERT OR IGNORE pattern:
 *
 *   BEGIN TRANSACTION
 *     SELECT 1 FROM processed_sessions WHERE sessionId = ?
 *     IF NOT EXISTS:
 *       INSERT INTO processed_sessions ...
 *       UPDATE students SET coins = coins + 50 ...
 *       Calculate streak
 *   COMMIT
 *
 * If the same sessionId arrives twice (retry, duplicate sync, replay),
 * the second call finds the existing row and returns alreadyProcessed=true.
 * The coins are NEVER double-counted.
 *
 * STREAK CALCULATION:
 * We derive streak from the history of processed sessions, not by
 * incrementing blindly. This prevents replay errors.
 */
export class RewardProcessor {
  constructor(
    private db: AdaptedDatabase,
    private automation: AutomationLayer
  ) {}

  /**
   * Process a FocusSessionCompleted event.
   * Returns whether it was already processed and the reward amounts.
   */
  processCompletedSession(event: StudyEvent): RewardResult {
    const result = this.db.transaction((db: AdaptedDatabase): RewardResult => {
      // Check idempotency: has this session already been rewarded?
      const existing = db
        .prepare(
          `SELECT coinsAwarded, streak FROM processed_sessions WHERE sessionId = @sessionId`
        )
        .get({ sessionId: event.entityId }) as
        | { coinsAwarded: number; streak: number }
        | undefined;

      if (existing) {
        // Already processed - return cached result without any mutation
        const student = db
          .prepare(`SELECT coins FROM students WHERE studentId = @studentId`)
          .get({ studentId: event.studentId }) as { coins: number } | undefined;

        return {
          alreadyProcessed: true,
          coinsAwarded: 0,
          newStreak: existing.streak,
          newTotalCoins: student?.coins ?? 0,
        };
      }

      // Calculate new streak from history (derive, don't increment blindly)
      const newStreak = this.calculateStreak(event.studentId, event.entityId);

      // Get actual minutes from the session view
      const session = db
        .prepare(
          `SELECT actualMinutes FROM focus_sessions_view WHERE sessionId = @sessionId`
        )
        .get({ sessionId: event.entityId }) as { actualMinutes: number } | undefined;

      const actualMinutes = session?.actualMinutes ?? 0;

      // Mark session as processed (idempotency key)
      db.prepare(`
        INSERT INTO processed_sessions (sessionId, studentId, processedAt, coinsAwarded, streak)
        VALUES (@sessionId, @studentId, @processedAt, @coinsAwarded, @streak)
      `).run({
        sessionId: event.entityId,
        studentId: event.studentId,
        processedAt: new Date().toISOString(),
        coinsAwarded: COINS_PER_SESSION,
        streak: newStreak,
      });

      // Update student coins and streak atomically
      db.prepare(`
        INSERT INTO students (studentId, coins, streak, todayFocusMinutes, lastUpdated)
        VALUES (@studentId, @coins, @streak, @focusMinutes, @now)
        ON CONFLICT(studentId) DO UPDATE SET
          coins = coins + @coins,
          streak = @streak,
          todayFocusMinutes = todayFocusMinutes + @focusMinutes,
          lastUpdated = @now
      `).run({
        studentId: event.studentId,
        coins: COINS_PER_SESSION,
        streak: newStreak,
        focusMinutes: actualMinutes,
        now: new Date().toISOString(),
      });

      const student = db
        .prepare(`SELECT coins FROM students WHERE studentId = @studentId`)
        .get({ studentId: event.studentId }) as { coins: number };

      return {
        alreadyProcessed: false,
        coinsAwarded: COINS_PER_SESSION,
        newStreak,
        newTotalCoins: student.coins,
      };
    })(this.db) as RewardResult;

    // Fire automation webhook AFTER transaction commits (if newly processed)
    if (!result.alreadyProcessed) {
      this.automation.fireRewardWebhook({
        eventId: event.eventId,
        sessionId: event.entityId,
        studentId: event.studentId,
        streak: result.newStreak,
        coinsAwarded: result.coinsAwarded,
      }).catch((err) => {
        // Non-fatal: n8n webhook failure doesn't undo the reward
        console.error('[RewardProcessor] Automation webhook failed:', err);
      });
    }

    return result;
  }

  /**
   * Calculate streak from session history.
   *
   * Algorithm:
   * 1. Get all processed sessions ordered by date
   * 2. Group by calendar day
   * 3. Count consecutive days ending today (or yesterday)
   *
   * The newSessionId is the session being processed now —
   * we include it in the calculation.
   */
  private calculateStreak(studentId: string, newSessionId: string): number {
    // Get all previously processed sessions for this student
    const sessions = this.db
      .prepare(
        `
        SELECT processedAt FROM processed_sessions
        WHERE studentId = @studentId
        ORDER BY processedAt ASC
      `
      )
      .all({ studentId }) as { processedAt: string }[];

    // Add the current session (being processed right now)
    const allDates = [
      ...sessions.map((s) => s.processedAt),
      new Date().toISOString(),
    ];

    // Get unique calendar days
    const days = new Set(allDates.map((d) => d.substring(0, 10)));
    const sortedDays = Array.from(days).sort();

    if (sortedDays.length === 0) return 1;

    // Count consecutive days ending at the most recent day
    let streak = 1;
    for (let i = sortedDays.length - 1; i > 0; i--) {
      const current = new Date(sortedDays[i]);
      const previous = new Date(sortedDays[i - 1]);
      const diffDays = Math.round(
        (current.getTime() - previous.getTime()) / (1000 * 60 * 60 * 24)
      );

      if (diffDays === 1) {
        streak++;
      } else {
        break; // Gap in streak
      }
    }

    return streak;
  }

  /**
   * Check if a session has already been processed.
   */
  isProcessed(sessionId: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 FROM processed_sessions WHERE sessionId = @sessionId`)
      .get({ sessionId });
    return !!row;
  }
}
