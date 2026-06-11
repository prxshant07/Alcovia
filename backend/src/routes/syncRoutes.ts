import { Router, Request, Response } from 'express';
import { SyncRequest, SyncResponse, StudyEvent } from '../../../shared/types';
import { EventStore } from '../events/EventStore';
import { ViewProjector } from '../events/ViewProjector';
import { ConflictResolver } from '../events/ConflictResolver';
import { RewardProcessor } from '../rewards/RewardProcessor';

/**
 * SyncRouter handles the core sync protocol.
 *
 * POST /sync
 *
 * Protocol:
 * 1. Client sends: { deviceId, studentId, knownServerVersion, pendingEvents[] }
 * 2. Server inserts pendingEvents (idempotent - duplicates ignored)
 * 3. Server projects new events onto materialized views
 * 4. Server processes any newly completed sessions (idempotent rewards)
 * 5. Server returns all events since knownServerVersion
 *
 * This is operation-based replication. We never exchange full state,
 * only the delta since the client's last known version.
 *
 * IDEMPOTENCY: Safe to call multiple times. Duplicate events are ignored.
 * PARTIAL SYNC: If interrupted, client can retry with same knownServerVersion.
 */
export function createSyncRouter(
  eventStore: EventStore,
  projector: ViewProjector,
  rewardProcessor: RewardProcessor
): Router {
  const router = Router();

  router.post('/', async (req: Request, res: Response) => {
    try {
      const body = req.body as SyncRequest;

      if (!body.deviceId || !body.studentId) {
        res.status(400).json({ error: 'deviceId and studentId are required' });
        return;
      }

      const {
        deviceId,
        studentId,
        knownServerVersion,
        pendingEvents = [],
      } = body;

      console.log(
        `[Sync] deviceId=${deviceId} knownVersion=${knownServerVersion} pendingEvents=${pendingEvents.length}`
      );

      // ── Step 1: Validate and deduplicate incoming events ─────────────────
      const validatedEvents = validateEvents(pendingEvents, studentId);
      const dedupedEvents = ConflictResolver.deduplicate(validatedEvents);

      // ── Step 2: Insert events into the event store ─────────────────────
      // INSERT OR IGNORE handles duplicates gracefully
      const newServerVersion = eventStore.insertEvents(dedupedEvents);

      // ── Step 3: Project events onto materialized views ─────────────────
      if (dedupedEvents.length > 0) {
        projector.applyEvents(dedupedEvents);
      }

      // ── Step 4: Process rewards for newly completed sessions ────────────
      for (const event of dedupedEvents) {
        if (event.operationType === 'FocusSessionCompleted') {
          const result = rewardProcessor.processCompletedSession(event);
          if (!result.alreadyProcessed) {
            console.log(
              `[Sync] Rewarded session ${event.entityId}: +${result.coinsAwarded} coins, streak=${result.newStreak}`
            );
          }
        }
      }

      // ── Step 5: Return delta events to client ──────────────────────────
      // Only events the client hasn't seen yet (since their knownServerVersion)
      const newEvents = eventStore.getEventsSince(
        studentId,
        knownServerVersion
      );

      const response: SyncResponse = {
        serverVersion: newServerVersion,
        newEvents: newEvents.map(stripServerFields),
      };

      console.log(
        `[Sync] Returning ${newEvents.length} new events, serverVersion=${newServerVersion}`
      );

      res.json(response);
    } catch (err) {
      console.error('[Sync] Error:', err);
      res.status(500).json({ error: 'Internal sync error' });
    }
  });

  return router;
}

/**
 * Validate events coming from the client.
 * Only allows events belonging to the correct student.
 */
function validateEvents(
  events: StudyEvent[],
  studentId: string
): StudyEvent[] {
  return events.filter((e) => {
    if (!e.eventId || !e.entityId || !e.operationType) {
      console.warn('[Sync] Dropping malformed event:', e);
      return false;
    }
    if (e.studentId !== studentId) {
      console.warn(`[Sync] Dropping event with wrong studentId: ${e.studentId}`);
      return false;
    }
    return true;
  });
}

/**
 * Strip server-only fields before returning to client.
 */
function stripServerFields(event: StudyEvent & { serverVersion?: number; receivedAt?: string }): StudyEvent {
  const { serverVersion: _sv, receivedAt: _ra, ...rest } = event as StudyEvent & {
    serverVersion?: number;
    receivedAt?: string;
  };
  return rest;
}
