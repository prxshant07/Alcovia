/**
 * Integration Tests: Sync Protocol
 *
 * These tests spin up real in-memory SQLite databases and exercise the
 * full sync pipeline: event store → conflict resolution → view projection
 * → reward processing → response formatting.
 *
 * No mocking of database layers — these are true integration tests.
 */

import { v4 as uuidv4 } from 'uuid';
import { getTestDb } from '../src/db/database';
import { EventStore } from '../src/events/EventStore';
import { ViewProjector } from '../src/events/ViewProjector';
import { RewardProcessor } from '../src/rewards/RewardProcessor';
import { AutomationLayer } from '../src/automation/AutomationLayer';
import { ConflictResolver } from '../src/events/ConflictResolver';
import { StudyEvent, SyncRequest, SyncResponse } from '../../shared/types';
import { initAdapter } from '../src/db/sqliteAdapter';

beforeAll(async () => {
  await initAdapter();
});

// ─────────────────────────────────────────────────────────────────────────────
// Test harness: simulates the full server sync handler
// ─────────────────────────────────────────────────────────────────────────────

function createServerNode(label: string) {
  const db = getTestDb();

  // Seed student
  db.prepare(
    `INSERT OR IGNORE INTO students (studentId, coins, streak, todayFocusMinutes, lastUpdated)
     VALUES ('student-001', 0, 0, 0, datetime('now'))`
  ).run();

  const eventStore = new EventStore(db);
  const projector = new ViewProjector(db);
  const automation = new AutomationLayer(db);
  const rewardProcessor = new RewardProcessor(db, automation);

  // Seed initial tasks
  const seedEvents: StudyEvent[] = [
    makeEvent({
      eventId: `seed-task-A`,
      entityId: 'task-A',
      entityType: 'Task',
      operationType: 'TaskCreated',
      lamportTime: 1,
      payload: { taskId: 'task-A', chapterId: 'chap-1', subjectId: 'subj-1', title: 'Task A' },
    }),
    makeEvent({
      eventId: `seed-task-B`,
      entityId: 'task-B',
      entityType: 'Task',
      operationType: 'TaskCreated',
      lamportTime: 2,
      payload: { taskId: 'task-B', chapterId: 'chap-1', subjectId: 'subj-1', title: 'Task B' },
    }),
  ];
  eventStore.insertEvents(seedEvents);
  projector.applyEvents(seedEvents);

  function sync(req: SyncRequest): SyncResponse {
    const deduped = ConflictResolver.deduplicate(req.pendingEvents);
    const newVersion = eventStore.insertEvents(deduped);
    if (deduped.length > 0) projector.applyEvents(deduped);

    for (const event of deduped) {
      if (event.operationType === 'FocusSessionCompleted') {
        rewardProcessor.processCompletedSession(event);
      }
    }

    const newEvents = eventStore.getEventsSince(req.studentId, req.knownServerVersion);
    return {
      serverVersion: newVersion,
      newEvents: newEvents as StudyEvent[],
    };
  }

  return { db, eventStore, projector, rewardProcessor, sync, label };
}

type ServerNode = ReturnType<typeof createServerNode>;

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function makeEvent(overrides: Partial<StudyEvent> = {}): StudyEvent {
  return {
    eventId: uuidv4(),
    entityId: 'entity-001',
    entityType: 'Task',
    operationType: 'TaskStatusChanged',
    studentId: 'student-001',
    deviceId: 'device-A',
    lamportTime: 1,
    payload: { newStatus: 'IN_PROGRESS', previousStatus: 'NOT_STARTED' },
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeTaskStatusEvent(
  taskId: string,
  newStatus: string,
  deviceId: string,
  lamportTime: number
): StudyEvent {
  return makeEvent({
    entityId: taskId,
    operationType: 'TaskStatusChanged',
    deviceId,
    lamportTime,
    payload: { newStatus, previousStatus: 'NOT_STARTED' },
  });
}

function makeFocusCompletedEvent(
  sessionId: string,
  deviceId: string,
  lamportTime: number
): StudyEvent {
  // First seed the session view so reward processor finds it
  return makeEvent({
    entityId: sessionId,
    entityType: 'FocusSession',
    operationType: 'FocusSessionCompleted',
    deviceId,
    lamportTime,
    payload: {
      sessionId,
      actualMinutes: 25,
      completedAt: new Date().toISOString(),
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────────────

describe('Sync Integration: Basic Protocol', () => {
  let server: ServerNode;

  beforeEach(() => {
    server = createServerNode('server');
  });

  it('should accept events from a client and return delta', () => {
    const event = makeTaskStatusEvent('task-A', 'IN_PROGRESS', 'device-phone', 5);

    const response = server.sync({
      deviceId: 'device-phone',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [event],
    });

    // Should return our event + the 2 seed events
    expect(response.newEvents.length).toBeGreaterThanOrEqual(1);
    const ourEvent = response.newEvents.find((e) => e.eventId === event.eventId);
    expect(ourEvent).toBeDefined();
    expect(response.serverVersion).toBeGreaterThan(0);
  });

  it('should return only delta events since knownServerVersion', () => {
    const e1 = makeTaskStatusEvent('task-A', 'IN_PROGRESS', 'device-phone', 5);
    const e2 = makeTaskStatusEvent('task-B', 'DONE', 'device-phone', 6);

    // First sync: sends e1
    const r1 = server.sync({
      deviceId: 'device-phone',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [e1],
    });

    const v1 = r1.serverVersion;

    // Second sync: sends e2, already knows v1
    const r2 = server.sync({
      deviceId: 'device-phone',
      studentId: 'student-001',
      knownServerVersion: v1,
      pendingEvents: [e2],
    });

    // r2 should only contain events AFTER v1
    const e1InR2 = r2.newEvents.find((e) => e.eventId === e1.eventId);
    const e2InR2 = r2.newEvents.find((e) => e.eventId === e2.eventId);

    expect(e1InR2).toBeUndefined(); // Already knew e1
    expect(e2InR2).toBeDefined();   // Only sees e2
  });

  it('should handle empty pending events (poll-only sync)', () => {
    const response = server.sync({
      deviceId: 'device-phone',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [],
    });

    // Should still return existing events (the seeds)
    expect(response.newEvents.length).toBeGreaterThan(0);
  });

  it('should be idempotent: same events sent twice produce same server version delta', () => {
    const event = makeTaskStatusEvent('task-A', 'DONE', 'device-phone', 10);

    const r1 = server.sync({
      deviceId: 'device-phone',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [event],
    });

    const r2 = server.sync({
      deviceId: 'device-phone',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [event], // same event again
    });

    // Server version should not change on duplicate
    expect(r1.serverVersion).toBe(r2.serverVersion);

    // Should still only have one copy of the event
    const allEvents = server.eventStore.getAllEvents('student-001');
    const duplicates = allEvents.filter((e) => e.eventId === event.eventId);
    expect(duplicates).toHaveLength(1);
  });
});

describe('Sync Integration: Conflict Scenarios', () => {
  let server: ServerNode;

  beforeEach(() => {
    server = createServerNode('server');
  });

  it('should resolve conflicting task status changes by Lamport order', () => {
    const phoneEvent = makeTaskStatusEvent('task-A', 'DONE', 'device-phone', 5);
    const laptopEvent = makeTaskStatusEvent('task-A', 'IN_PROGRESS', 'device-laptop', 10);

    // Phone syncs first
    server.sync({
      deviceId: 'device-phone',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [phoneEvent],
    });

    // Laptop syncs later (higher lamport)
    server.sync({
      deviceId: 'device-laptop',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [laptopEvent],
    });

    const state = server.projector.buildStudentState('student-001');
    // laptop (lamport=10) beats phone (lamport=5)
    expect(state.tasks['task-A'].status).toBe('IN_PROGRESS');
  });

  it('should use deviceId tiebreak when Lamport clocks are equal', () => {
    const eventA = makeTaskStatusEvent('task-A', 'DONE', 'device-Z', 5);      // Z > A
    const eventB = makeTaskStatusEvent('task-A', 'IN_PROGRESS', 'device-A', 5); // loses

    server.sync({
      deviceId: 'device-Z',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [eventA],
    });

    server.sync({
      deviceId: 'device-A',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [eventB],
    });

    const state = server.projector.buildStudentState('student-001');
    // device-Z > device-A lexicographically → DONE wins
    expect(state.tasks['task-A'].status).toBe('DONE');
  });

  it('should handle delete vs edit conflict correctly', () => {
    // Edit at lamport=5, delete at lamport=10 → delete wins
    const editEvent = makeTaskStatusEvent('task-A', 'DONE', 'device-phone', 5);
    const deleteEvent = makeEvent({
      entityId: 'task-A',
      operationType: 'TaskDeleted',
      deviceId: 'device-laptop',
      lamportTime: 10,
      payload: { taskId: 'task-A', deletedAt: new Date().toISOString() },
    });

    server.sync({
      deviceId: 'device-phone',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [editEvent],
    });

    server.sync({
      deviceId: 'device-laptop',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [deleteEvent],
    });

    const state = server.projector.buildStudentState('student-001');
    expect(state.tasks['task-A'].deleted).toBe(true);
  });

  it('should handle edit vs delete conflict where edit wins', () => {
    // Delete at lamport=5, edit at lamport=10 → edit wins
    const deleteEvent = makeEvent({
      entityId: 'task-A',
      operationType: 'TaskDeleted',
      deviceId: 'device-phone',
      lamportTime: 5,
      payload: { taskId: 'task-A', deletedAt: new Date().toISOString() },
    });
    const editEvent = makeTaskStatusEvent('task-A', 'DONE', 'device-laptop', 10);

    // Arrive in reversed order to test ordering independence
    server.sync({
      deviceId: 'device-laptop',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [editEvent],
    });

    server.sync({
      deviceId: 'device-phone',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [deleteEvent],
    });

    const state = server.projector.buildStudentState('student-001');
    // Edit (lamport=10) beats delete (lamport=5)
    expect(state.tasks['task-A'].deleted).toBe(false);
    expect(state.tasks['task-A'].status).toBe('DONE');
  });
});

describe('Sync Integration: Two-Device Sync Convergence', () => {
  /**
   * Full end-to-end simulation:
   * 1. Device A and B both go offline
   * 2. Each makes independent edits
   * 3. Both sync to server
   * 4. Server returns full delta to each
   * 5. Both clients apply the delta — must converge
   */
  it('should converge two devices that edited while offline', () => {
    const server = createServerNode('server');

    // Initial state: both devices know about seed events
    const initialSync = server.sync({
      deviceId: 'device-A',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [],
    });
    const initialVersion = initialSync.serverVersion;

    // ── Both devices go OFFLINE ─────────────────────────────────────────

    // Device A marks task-A as DONE (offline)
    const deviceAEvent = makeTaskStatusEvent('task-A', 'DONE', 'device-A', 10);

    // Device B marks task-A as IN_PROGRESS (offline, lower lamport)
    const deviceBEvent = makeTaskStatusEvent('task-A', 'IN_PROGRESS', 'device-B', 7);

    // ── Device A comes back online and syncs ────────────────────────────
    const syncA = server.sync({
      deviceId: 'device-A',
      studentId: 'student-001',
      knownServerVersion: initialVersion,
      pendingEvents: [deviceAEvent],
    });

    // ── Device B comes back online and syncs ────────────────────────────
    const syncB = server.sync({
      deviceId: 'device-B',
      studentId: 'student-001',
      knownServerVersion: initialVersion,
      pendingEvents: [deviceBEvent],
    });

    // Both sync responses should contain each other's events
    const bGetsA = syncB.newEvents.find((e) => e.eventId === deviceAEvent.eventId);
    expect(bGetsA).toBeDefined();

    // After applying all received events, both devices should converge
    // Both would have seen: deviceAEvent (lamport=10) + deviceBEvent (lamport=7)
    // Winner: device-A (lamport=10 > 7) → DONE

    const serverState = server.projector.buildStudentState('student-001');
    expect(serverState.tasks['task-A'].status).toBe('DONE');
    expect(serverState.tasks['task-A'].deviceId).toBe('device-A');
  });
});

describe('Sync Integration: Reward Idempotency', () => {
  it('should grant reward exactly once for a session, even with duplicate syncs', () => {
    const server = createServerNode('server');

    // Seed the focus session in the view
    server.db.prepare(`
      INSERT OR IGNORE INTO focus_sessions_view
        (sessionId, studentId, targetMinutes, status, startedAt, actualMinutes, lamportTime, deviceId)
      VALUES
        ('session-idem-001', 'student-001', 25, 'SUCCESS', datetime('now'), 25, 5, 'device-A')
    `).run();

    const completedEvent = makeFocusCompletedEvent('session-idem-001', 'device-A', 5);

    // First sync
    server.sync({
      deviceId: 'device-A',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [completedEvent],
    });

    // Second sync (duplicate — simulates retry after network drop)
    server.sync({
      deviceId: 'device-A',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [completedEvent],
    });

    // Third sync from a different device with same event (relayed)
    server.sync({
      deviceId: 'device-B',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [completedEvent],
    });

    const student = server.db
      .prepare(`SELECT coins FROM students WHERE studentId = 'student-001'`)
      .get() as { coins: number };

    expect(student.coins).toBe(50); // Exactly one reward
  });

  it('should allow different sessions to each grant their own reward', () => {
    const server = createServerNode('server');

    for (const sessionId of ['session-multi-1', 'session-multi-2', 'session-multi-3']) {
      server.db.prepare(`
        INSERT OR IGNORE INTO focus_sessions_view
          (sessionId, studentId, targetMinutes, status, startedAt, actualMinutes, lamportTime, deviceId)
        VALUES
          (?, 'student-001', 25, 'SUCCESS', datetime('now'), 25, 1, 'device-A')
      `).run([sessionId]);

      server.sync({
        deviceId: 'device-A',
        studentId: 'student-001',
        knownServerVersion: 0,
        pendingEvents: [makeFocusCompletedEvent(sessionId, 'device-A', 1)],
      });
    }

    const student = server.db
      .prepare(`SELECT coins FROM students WHERE studentId = 'student-001'`)
      .get() as { coins: number };

    expect(student.coins).toBe(150); // 3 × 50 coins
  });
});

describe('Sync Integration: Out-of-Order Event Handling', () => {
  it('should handle events arriving out of causal order', () => {
    const server = createServerNode('server');

    // A task status update arrives BEFORE the TaskCreated event
    const statusEvent = makeTaskStatusEvent('task-NEW', 'DONE', 'device-A', 5);

    server.sync({
      deviceId: 'device-A',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [statusEvent],
    });

    // Now the TaskCreated arrives late
    const createEvent = makeEvent({
      entityId: 'task-NEW',
      operationType: 'TaskCreated',
      deviceId: 'device-A',
      lamportTime: 1,
      payload: { taskId: 'task-NEW', chapterId: 'c1', subjectId: 's1', title: 'Late Task' },
    });

    server.sync({
      deviceId: 'device-A',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: [createEvent],
    });

    // Server accepted both without crashing
    const allEvents = server.eventStore.getAllEvents('student-001');
    const ourEvents = allEvents.filter(
      (e) => e.entityId === 'task-NEW'
    );
    expect(ourEvents.length).toBe(2);
  });

  it('should handle events arriving from multiple devices simultaneously', () => {
    const server = createServerNode('server');

    const batchA = Array.from({ length: 5 }, (_, i) =>
      makeTaskStatusEvent('task-A', i % 2 === 0 ? 'DONE' : 'IN_PROGRESS', 'device-A', i + 1)
    );

    const batchB = Array.from({ length: 5 }, (_, i) =>
      makeTaskStatusEvent('task-B', i % 2 === 0 ? 'NOT_STARTED' : 'DONE', 'device-B', i + 3)
    );

    // Interleave and send together
    const mixed = [...batchA, ...batchB].sort(() => Math.random() - 0.5);

    server.sync({
      deviceId: 'device-mixed',
      studentId: 'student-001',
      knownServerVersion: 0,
      pendingEvents: mixed,
    });

    const state = server.projector.buildStudentState('student-001');
    expect(state.tasks['task-A']).toBeDefined();
    expect(state.tasks['task-B']).toBeDefined();
  });
});
// Minimal shim to allow running in non-jest environments or TS-aware runners.
// If running under Jest, the global beforeAll will be used instead; this
// local definition simply invokes the provided async callback.
function beforeAll(fn: () => Promise<void>) {
  // Ensure we return the promise so callers can await it.
  return fn();
}

