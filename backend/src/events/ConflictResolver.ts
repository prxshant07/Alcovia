import { StudyEvent, TASK_STATUS_ORDER, TaskStatus } from '../../../shared/types';

/**
 * ConflictResolver implements the deterministic last-write-wins strategy.
 *
 * ORDERING RULES (same on client and server - ensures convergence):
 *   1. Higher Lamport timestamp wins
 *   2. Tie-break: lexicographically larger deviceId wins
 *
 * This is a total order over all events, which guarantees that all
 * devices applying the same set of events will arrive at the same state.
 *
 * FORMAL PROOF OF CONVERGENCE:
 * See DECISIONS.md §7 for the full proof.
 * Short version: the ordering is a strict total order (irreflexive,
 * asymmetric, transitive), so for any two conflicting events, exactly
 * one wins. Since all nodes use the same ordering, they all pick the
 * same winner.
 */
export class ConflictResolver {
  /**
   * Compare two events. Returns:
   *   -1 if a < b (b wins)
   *    1 if a > b (a wins)
   *    0 if equal (same event, should never happen for distinct events)
   *
   * 3-way tiebreak: (lamportTime DESC, deviceId DESC, eventId DESC)
   * This defines a strict total order over all events, which is the
   * mathematical foundation of our convergence guarantee.
   */
  static compare(a: StudyEvent, b: StudyEvent): number {
    if (a.lamportTime !== b.lamportTime) {
      return a.lamportTime > b.lamportTime ? 1 : -1;
    }
    // Tie-break 1: lexicographically larger deviceId wins
    if (a.deviceId !== b.deviceId) {
      return a.deviceId > b.deviceId ? 1 : -1;
    }
    // Tie-break 2: lexicographically larger eventId wins
    // (handles the degenerate case of same device + same lamport clock,
    //  which is physically impossible in production but needed for formal proof)
    if (a.eventId !== b.eventId) {
      return a.eventId > b.eventId ? 1 : -1;
    }
    return 0;
  }

  /**
   * Given two events affecting the same entity, return the winning event.
   */
  static winner(a: StudyEvent, b: StudyEvent): StudyEvent {
    return ConflictResolver.compare(a, b) >= 0 ? a : b;
  }

  /**
   * Resolve a task status conflict.
   * Returns the status from the winning event.
   */
  static resolveTaskStatus(events: StudyEvent[]): TaskStatus | null {
    const statusEvents = events.filter(
      (e) => e.operationType === 'TaskStatusChanged'
    );
    if (statusEvents.length === 0) return null;

    const winner = statusEvents.reduce((prev, curr) =>
      ConflictResolver.compare(curr, prev) > 0 ? curr : prev
    );

    return (winner.payload as { newStatus: TaskStatus }).newStatus;
  }

  /**
   * Resolve delete vs edit conflict using tombstone semantics.
   *
   * TOMBSTONE RULE:
   * A TaskDeleted event is just another event in the ordering.
   * If the delete event has a higher Lamport timestamp than the
   * last edit, the entity is deleted. Otherwise, the edit wins.
   *
   * This means deletion is NOT automatically "stronger" than editing —
   * it follows the same causal ordering rules.
   */
  static isDeleted(events: StudyEvent[]): boolean {
    if (events.length === 0) return false;

    const allRelevant = events.filter(
      (e) =>
        e.operationType === 'TaskDeleted' ||
        e.operationType === 'TaskStatusChanged'
    );

    if (allRelevant.length === 0) return false;

    // Find the winning event in causal order
    const winner = allRelevant.reduce((prev, curr) =>
      ConflictResolver.compare(curr, prev) > 0 ? curr : prev
    );

    return winner.operationType === 'TaskDeleted';
  }

  /**
   * Sort events into a deterministic total order.
   * Uses the same 3-way tiebreak as compare(): (lamportTime ASC, deviceId ASC, eventId ASC).
   * Lower values sort first (ascending = apply older events before newer ones).
   */
  static sortEvents(events: StudyEvent[]): StudyEvent[] {
    return [...events].sort((a, b) => ConflictResolver.compare(a, b));
  }

  /**
   * Deduplicate events by eventId (handle replays/retries).
   */
  static deduplicate(events: StudyEvent[]): StudyEvent[] {
    const seen = new Set<string>();
    return events.filter((e) => {
      if (seen.has(e.eventId)) return false;
      seen.add(e.eventId);
      return true;
    });
  }
}
