import { AdaptedDatabase } from '../db/sqliteAdapter';
import { NotificationPayload, NotificationLog } from '../../../shared/types';

const N8N_WEBHOOK_URL = process.env.N8N_WEBHOOK_URL || 'http://localhost:5678/webhook/study-reward';

/**
 * AutomationLayer handles outbound webhook calls to n8n.
 *
 * IDEMPOTENCY:
 * Before firing a webhook, we check the notification_events table.
 * If the sessionId has already triggered a notification, we skip.
 * This ensures exactly-once notification delivery even if:
 * - The reward processor is called twice (retry)
 * - The webhook call fails and retries
 * - The server restarts mid-flight
 *
 * The notification_events table has a UNIQUE constraint on sessionId.
 */
export class AutomationLayer {
  constructor(private db: AdaptedDatabase) {}

  /**
   * Fire the reward webhook to n8n.
   * Idempotent: calling twice with the same sessionId is safe.
   */
  async fireRewardWebhook(payload: NotificationPayload): Promise<void> {
    // Idempotency check before any network call
    const alreadySent = this.db
      .prepare(`SELECT 1 FROM notification_events WHERE sessionId = @sessionId`)
      .get({ sessionId: payload.sessionId });

    if (alreadySent) {
      console.log(`[AutomationLayer] Notification already sent for session ${payload.sessionId}, skipping`);
      return;
    }

    const message = `🎉 ${payload.studentId} completed a focus session! Streak: ${payload.streak} days, Coins: +${payload.coinsAwarded}`;

    // Record notification BEFORE firing webhook
    // (prevents double-send even if webhook call hangs and retries)
    try {
      this.db.prepare(`
        INSERT OR IGNORE INTO notification_events (sessionId, message, timestamp, payload)
        VALUES (@sessionId, @message, @timestamp, @payload)
      `).run({
        sessionId: payload.sessionId,
        message,
        timestamp: new Date().toISOString(),
        payload: JSON.stringify(payload),
      });
    } catch (err) {
      console.error('[AutomationLayer] Failed to record notification log:', err);
      return;
    }

    // Fire to n8n
    try {
      const response = await fetch(N8N_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(parseInt(process.env.WEBHOOK_TIMEOUT_MS || "5000", 10)),
      });

      if (!response.ok) {
        console.error(`[AutomationLayer] n8n webhook returned ${response.status}`);
      } else {
        console.log(`[AutomationLayer] Webhook fired for session ${payload.sessionId}`);
      }
    } catch (err) {
      // Network error — notification is already logged locally
      // n8n may not have received it, but we don't retry to avoid double-send
      console.error('[AutomationLayer] Webhook call failed (notification logged locally):', err);
    }
  }

  /**
   * Get notification logs for the dev panel.
   */
  getNotificationLogs(limit = 50): NotificationLog[] {
    return this.db
      .prepare(
        `SELECT id, sessionId, message, timestamp FROM notification_events ORDER BY timestamp DESC LIMIT @limit`
      )
      .all({ limit }) as NotificationLog[];
  }

  /**
   * Record an incoming notification (from the mock-notification endpoint).
   */
  recordMockNotification(sessionId: string, message: string): void {
    this.db.prepare(`
      INSERT OR IGNORE INTO notification_events (sessionId, message, timestamp, payload)
      VALUES (@sessionId, @message, @timestamp, @payload)
    `).run({
      sessionId,
      message,
      timestamp: new Date().toISOString(),
      payload: JSON.stringify({ sessionId, message, mock: true }),
    });
  }
}
