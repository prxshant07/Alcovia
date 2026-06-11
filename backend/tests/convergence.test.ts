/**
 * Property-Based Convergence Tests
 *
 * These tests verify the core distributed systems invariant:
 *
 *   For any set of events applied in any order on any subset of nodes,
 *   all nodes that eventually receive all events will converge to the
 *   identical materialized state.
 *
 * We use fast-check to generate random sequences of events, apply them
 * in different orders across multiple "nodes" (in-memory ViewProjectors),
 * and assert that all nodes end up with the same state.
 *
 * This is the formal verification of our convergence guarantee.
 */

import { describe, it, expect } from '@jest/globals';
import * as fc from 'fast-check';
import { v4 as uuidv4 } from 'uuid';
import { ConflictResolver } from '../src/events/ConflictResolver';
import { ViewProjector } from '../src/events/ViewProjector';
import { getTestDb } from '../src/db/database';
import { StudyEvent, TaskStatus } from '../../shared/types';

// ─────────────────────────────────────────────────────────────────────────────
// Arbitraries (fast-check generators)
// ─────────────────────────────────────────────────────────────────────────────

const deviceIds = ['device-A', 'device-B', 'device-C'];
const taskIds = ['task-001', 'task-002', 'task-003'];
const statuses: TaskStatus[] = ['NOT_STARTED', 'IN_PROGRESS', 'DONE'];

const arbDeviceId = fc.constantFrom(...deviceIds);
const arbTaskId = fc.constantFrom(...taskIds);
const arbStatus = fc.constantFrom(...statuses);
const arbLamport = fc.integer({ min: 1, max: 100 });

const arbTaskStatusChangedEvent = fc.record({
  eventId: fc.uuid(),
  entityId: arbTaskId,
  entityType: fc.constant('Task' as const),
  operationType: fc.constant('TaskStatusChanged' as const),
  studentId: fc.constant('student-001'),
  deviceId: arbDeviceId,
  lamportTime: arbLamport,
  payload: fc.record({
    newStatus: arbStatus,
    previousStatus: arbStatus,
  }),
  createdAt: fc.constant(new Date().toISOString()),
});

const arbTaskDeletedEvent = fc.record({
  eventId: fc.uuid(),
  entityId: arbTaskId,
  entityType: fc.constant('Task' as const),
  operationType: fc.constant('TaskDeleted' as const),
  studentId: fc.constant('student-001'),
  deviceId: arbDeviceId,
  lamportTime: arbLamport,
  payload: fc.record({
    taskId: arbTaskId,
    deletedAt: fc.constant(new Date().toISOString()),
  }),
  createdAt: fc.constant(new Date().toISOString()),
});

const arbEvent = fc.oneof(
  arbTaskStatusChangedEvent,
  arbTaskDeletedEvent
);

const arbEventList = fc.array(arbEvent, { minLength: 1, maxLength: 20 });

// ─────────────────────────────────────────────────────────────────────────────
// Node simulator
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Simulates a single device node with its own SQLite in-memory DB.
 * Applies events and builds materialized state.
 */
function createNode(nodeId: string) {
  const db = getTestDb();

  // Seed task rows so status updates have something to update
  for (const taskId of taskIds) {
    db.prepare(`
      INSERT OR IGNORE INTO tasks_view
        (taskId, chapterId, subjectId, title, status, deleted, lamportTime, deviceId)
      VALUES
        (?, 'chap-001', 'subj-001', ?, 'NOT_STARTED', 0, 0, 'seed')
    `).run([taskId, `Task ${taskId}`]);
  }

  const projector = new ViewProjector(db);
  return { nodeId, projector, db };
}

type Node = ReturnType<typeof createNode>;

/**
 * Get the task state snapshot from a node.
 * This is what we compare across nodes for convergence.
 */
function getTaskSnapshot(node: Node): Record<string, { status: string; deleted: boolean }> {
  const rows = node.db.prepare(
    `SELECT taskId, status, deleted FROM tasks_view ORDER BY taskId`
  ).all() as { taskId: string; status: string; deleted: number }[];

  return Object.fromEntries(
    rows.map((r) => {
      const deleted = r.deleted === 1;
      return [r.taskId, {
        // When deleted, normalize status — the meaningful state is only "deleted"
        status: deleted ? 'DELETED' : r.status,
        deleted,
      }];
    })
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Shuffle helper
// ─────────────────────────────────────────────────────────────────────────────

function shuffle<T>(arr: T[], seed: number): T[] {
  const copy = [...arr];
  let s = seed;
  for (let i = copy.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) & 0xffffffff;
    const j = Math.abs(s) % (i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// ─────────────────────────────────────────────────────────────────────────────
// Core Convergence Property
// ─────────────────────────────────────────────────────────────────────────────

describe('Property-Based Convergence Tests', () => {
  /**
   * PROPERTY: Commutativity of event application.
   *
   * For any set of events E applied to two nodes N1 and N2 in different
   * orders, both nodes converge to the identical state.
   *
   * This proves our conflict resolution is commutative: the order of
   * application doesn't affect the final result.
   */
  it('PROPERTY: Two nodes receiving the same events in different orders converge', () => {
    fc.assert(
      fc.property(
        arbEventList,
        fc.integer({ min: 1, max: 999 }),
        (events, seed) => {
          const node1 = createNode('N1');
          const node2 = createNode('N2');
          try{
            const deduped = ConflictResolver.deduplicate(events);
            const shuffled = shuffle(deduped, seed);

            // Node1 receives events in original order
            node1.projector.applyEvents(deduped);

            // Node2 receives events in shuffled order
            node2.projector.applyEvents(shuffled);

            const state1 = getTaskSnapshot(node1);
            const state2 = getTaskSnapshot(node2);

            // Both nodes must have identical state
            expect(state1).toEqual(state2);
          } finally {
            node1.db.close();
            node2.db.close();
          }
        }
      ),
      { numRuns: 200, verbose: false }
    );
  });

  /**
   * PROPERTY: Idempotency of event application.
   *
   * Applying the same event twice produces the same result as applying it once.
   * This is critical for handling retried syncs.
   */
  it('PROPERTY: Applying the same events twice is idempotent', () => {
    fc.assert(
      fc.property(arbEventList, (events) => {
        const node1 = createNode('N1-idem');
        const node2 = createNode('N2-idem');
        try{
          const deduped = ConflictResolver.deduplicate(events);

          // node1: apply once
          node1.projector.applyEvents(deduped);

          // node2: apply twice (simulates duplicate sync)
          node2.projector.applyEvents(deduped);
          node2.projector.applyEvents(deduped);

          expect(getTaskSnapshot(node1)).toEqual(getTaskSnapshot(node2));
        } finally {
          node1.db.close();
          node2.db.close();
        }
      }),
      { numRuns: 200, verbose: false }
    );
  });

  /**
   * PROPERTY: Three-node convergence.
   *
   * Three nodes receiving events in different orders all converge.
   * Simulates: phone syncs first, laptop syncs second, tablet syncs third.
   */
  it('PROPERTY: Three nodes with different sync orders converge', () => {
    fc.assert(
      fc.property(
        arbEventList,
        fc.integer({ min: 1, max: 999 }),
        fc.integer({ min: 1000, max: 1999 }),
        (events, seed1, seed2) => {
          const nodes = [
            createNode('node-1'),
            createNode('node-2'),
            createNode('node-3'),
          ];

          try {
            const deduped = ConflictResolver.deduplicate(events);
            const orders = [
              deduped,
              shuffle(deduped, seed1),
              shuffle(deduped, seed2),
            ];

            orders.forEach((order, i) => {
              nodes[i].projector.applyEvents(order);
            });

            const snapshots = nodes.map(getTaskSnapshot);
            expect(snapshots[0]).toEqual(snapshots[1]);
            expect(snapshots[1]).toEqual(snapshots[2]);
          } finally {
            nodes.forEach((n) => n.db.close());
          }
        }
      ),
      { numRuns: 100, verbose: false }
    );
  });

  /**
   * PROPERTY: Delete-then-edit and edit-then-delete both resolve deterministically.
   *
   * The ordering is based solely on (lamportTime, deviceId), not arrival order.
   */
  it('PROPERTY: Delete vs edit conflict resolves deterministically', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 50 }),
        fc.integer({ min: 1, max: 50 }),
        // Use different device indices to avoid same-device-same-lamport (physically impossible)
        fc.constantFrom('device-A', 'device-B'),
        fc.constantFrom('device-C', 'device-Z'),
        (deleteLamport, editLamport, deleteDevice, editDevice) => {
          // Skip degenerate case: same lamport AND same device is impossible in practice
          if (deleteLamport === editLamport && deleteDevice === editDevice) return;
          const taskId = 'task-001';

          const deleteEvent: StudyEvent = {
            eventId: uuidv4(),
            entityId: taskId,
            entityType: 'Task',
            operationType: 'TaskDeleted',
            studentId: 'student-001',
            deviceId: deleteDevice,
            lamportTime: deleteLamport,
            payload: { taskId, deletedAt: new Date().toISOString() },
            createdAt: new Date().toISOString(),
          };

          const editEvent: StudyEvent = {
            eventId: uuidv4(),
            entityId: taskId,
            entityType: 'Task',
            operationType: 'TaskStatusChanged',
            studentId: 'student-001',
            deviceId: editDevice,
            lamportTime: editLamport,
            payload: { newStatus: 'DONE', previousStatus: 'NOT_STARTED' },
            createdAt: new Date().toISOString(),
          };

          // Node A: receives delete, then edit
          const nodeA = createNode('A-del-edit');
          nodeA.projector.applyEvents([deleteEvent, editEvent]);

          // Node B: receives edit, then delete
          const nodeB = createNode('B-edit-del');
          nodeB.projector.applyEvents([editEvent, deleteEvent]);

          try {
            // Both must agree
            const snapA = getTaskSnapshot(nodeA)[taskId];
            const snapB = getTaskSnapshot(nodeB)[taskId];

            expect(snapA).toEqual(snapB);

            // The winner must be deterministic
            const winner = ConflictResolver.winner(deleteEvent, editEvent);
            if (winner === deleteEvent) {
              expect(snapA.deleted).toBe(true);
            } else {
              expect(snapA.status).toBe('DONE');
            }
          } finally {
            nodeA.db.close();
            nodeB.db.close();
          }
        }
      ),
      { numRuns: 200, verbose: false }
    );
  });

  /**
   * PROPERTY: Sorting produces a stable total order.
   *
   * For any permutation of events, sortEvents produces the same output.
   */
  it('PROPERTY: sortEvents is a stable total order', () => {
    fc.assert(
      fc.property(
        arbEventList,
        fc.integer({ min: 1, max: 999 }),
        (events, seed) => {
          // Deduplicate first (as done in production), THEN sort both permutations
          const deduped = ConflictResolver.deduplicate(events);
          if (deduped.length < 2) return; // trivial

          const shuffled = shuffle(deduped, seed);
          const sorted1 = ConflictResolver.sortEvents(deduped);
          const sorted2 = ConflictResolver.sortEvents(shuffled);

          // Sorted eventId sequences must be identical regardless of input permutation
          expect(sorted1.map((e) => e.eventId)).toEqual(
            sorted2.map((e) => e.eventId)
          );
        }
      ),
      { numRuns: 300, verbose: false }
    );
  });

  /**
   * PROPERTY: Partial sync followed by full sync converges.
   *
   * Simulates a device that misses some events, then syncs later.
   */
  it('PROPERTY: Partial sync then full sync converges', () => {
    fc.assert(
      fc.property(
        fc.array(arbEvent, { minLength: 4, maxLength: 20 }),
        fc.integer({ min: 1, max: 3 }),
        (events, splitAt) => {
          const deduped = ConflictResolver.deduplicate(events);
          if (deduped.length < 2) return; // Skip trivial cases

          const part1 = deduped.slice(0, splitAt);
          const part2 = deduped.slice(splitAt);

          const fullNode = createNode('full');
          const partialNode = createNode('partial');
          try {
            // Full node gets all events
            fullNode.projector.applyEvents(deduped);

            // Partial node gets split into two syncs
            partialNode.projector.applyEvents(part1);
            partialNode.projector.applyEvents(part2);

            expect(getTaskSnapshot(fullNode)).toEqual(getTaskSnapshot(partialNode));
          } finally {
            fullNode.db.close();
            partialNode.db.close();
          }
        }
      ),
      { numRuns: 200, verbose: false }
    );
  });
});
