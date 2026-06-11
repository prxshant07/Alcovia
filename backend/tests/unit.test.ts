import { ConflictResolver } from '../src/events/ConflictResolver';
import { EventStore } from '../src/events/EventStore';
import { ViewProjector } from '../src/events/ViewProjector';
import { RewardProcessor } from '../src/rewards/RewardProcessor';
import { AutomationLayer } from '../src/automation/AutomationLayer';
import { getTestDb } from '../src/db/database';
import { StudyEvent } from '../../shared/types';
import { v4 as uuidv4 } from 'uuid';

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

// ─────────────────────────────────────────────────────────────────────────────
// ConflictResolver tests
// ─────────────────────────────────────────────────────────────────────────────

describe('ConflictResolver', () => {
  describe('compare()', () => {
    it('should prefer higher Lamport timestamp', () => {
      const a = makeEvent({ lamportTime: 5, deviceId: 'device-A' });
      const b = makeEvent({ lamportTime: 10, deviceId: 'device-A' });
      expect(ConflictResolver.compare(a, b)).toBeLessThan(0);
      expect(ConflictResolver.compare(b, a)).toBeGreaterThan(0);
    });

    it('should prefer lexicographically larger deviceId on tie', () => {
      const a = makeEvent({ lamportTime: 5, deviceId: 'device-A' });
      const b = makeEvent({ lamportTime: 5, deviceId: 'device-B' });
      // device-B > device-A lexicographically → b wins
      expect(ConflictResolver.compare(a, b)).toBeLessThan(0);
      expect(ConflictResolver.compare(b, a)).toBeGreaterThan(0);
    });

    it('should return 0 only for identical events (same lamport + deviceId + eventId)', () => {
      const a = makeEvent({ eventId: 'same-id', lamportTime: 5, deviceId: 'device-X' });
      const b = makeEvent({ eventId: 'same-id', lamportTime: 5, deviceId: 'device-X' });
      expect(ConflictResolver.compare(a, b)).toBe(0);
    });

    it('should use eventId tiebreak for same lamport + deviceId with different eventIds', () => {
      const a = makeEvent({ eventId: 'aaa', lamportTime: 5, deviceId: 'device-X' });
      const b = makeEvent({ eventId: 'bbb', lamportTime: 5, deviceId: 'device-X' });
      // b has larger eventId → b wins
      expect(ConflictResolver.compare(a, b)).toBeLessThan(0);
      expect(ConflictResolver.compare(b, a)).toBeGreaterThan(0);
    });
  });

  describe('winner()', () => {
    it('should return the event with higher lamport', () => {
      const low = makeEvent({ lamportTime: 3 });
      const high = makeEvent({ lamportTime: 7 });
      expect(ConflictResolver.winner(low, high)).toBe(high);
      expect(ConflictResolver.winner(high, low)).toBe(high);
    });
  });

  describe('isDeleted()', () => {
    it('should return false if no events', () => {
      expect(ConflictResolver.isDeleted([])).toBe(false);
    });

    it('should detect deletion when delete has higher lamport', () => {
      const statusChange = makeEvent({
        operationType: 'TaskStatusChanged',
        lamportTime: 5,
        deviceId: 'device-A',
        payload: { newStatus: 'DONE', previousStatus: 'IN_PROGRESS' },
      });
      const deletion = makeEvent({
        operationType: 'TaskDeleted',
        lamportTime: 10,
        deviceId: 'device-A',
        payload: { taskId: 'task-001', deletedAt: new Date().toISOString() },
      });
      expect(ConflictResolver.isDeleted([statusChange, deletion])).toBe(true);
    });

    it('should NOT delete when status change has higher lamport than delete', () => {
      const deletion = makeEvent({
        operationType: 'TaskDeleted',
        lamportTime: 5,
        deviceId: 'device-A',
        payload: { taskId: 'task-001', deletedAt: new Date().toISOString() },
      });
      const statusChange = makeEvent({
        operationType: 'TaskStatusChanged',
        lamportTime: 10,
        deviceId: 'device-A',
        payload: { newStatus: 'DONE', previousStatus: 'IN_PROGRESS' },
      });
      expect(ConflictResolver.isDeleted([deletion, statusChange])).toBe(false);
    });

    it('should use deviceId tiebreak when lamport is equal', () => {
      const deletion = makeEvent({
        operationType: 'TaskDeleted',
        lamportTime: 5,
        deviceId: 'device-Z', // wins lexicographically
        payload: { taskId: 'task-001', deletedAt: new Date().toISOString() },
      });
      const statusChange = makeEvent({
        operationType: 'TaskStatusChanged',
        lamportTime: 5,
        deviceId: 'device-A',
        payload: { newStatus: 'DONE', previousStatus: 'IN_PROGRESS' },
      });
      expect(ConflictResolver.isDeleted([statusChange, deletion])).toBe(true);
    });
  });

  describe('deduplicate()', () => {
    it('should remove duplicate eventIds', () => {
      const id = uuidv4();
      const e1 = makeEvent({ eventId: id });
      const e2 = makeEvent({ eventId: id });
      const e3 = makeEvent({ eventId: uuidv4() });
      const result = ConflictResolver.deduplicate([e1, e2, e3]);
      expect(result).toHaveLength(2);
    });
  });

  describe('sortEvents()', () => {
    it('should produce deterministic total order', () => {
      const events = [
        makeEvent({ lamportTime: 3, deviceId: 'device-B' }),
        makeEvent({ lamportTime: 1, deviceId: 'device-A' }),
        makeEvent({ lamportTime: 3, deviceId: 'device-A' }),
        makeEvent({ lamportTime: 2, deviceId: 'device-C' }),
      ];
      const sorted = ConflictResolver.sortEvents(events);
      for (let i = 1; i < sorted.length; i++) {
        expect(ConflictResolver.compare(sorted[i - 1], sorted[i])).toBeLessThanOrEqual(0);
      }
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// EventStore tests
// ─────────────────────────────────────────────────────────────────────────────

describe('EventStore', () => {
  let store: EventStore;

  beforeEach(() => {
    store = new EventStore(getTestDb());
  });

  it('should insert events and increment version', () => {
    expect(store.getCurrentVersion()).toBe(0);

    const events = [makeEvent(), makeEvent()];
    const version = store.insertEvents(events);
    expect(version).toBe(2);
  });

  it('should ignore duplicate eventIds (idempotent insert)', () => {
    const id = uuidv4();
    const event = makeEvent({ eventId: id });

    store.insertEvents([event]);
    const v1 = store.getCurrentVersion();

    store.insertEvents([event]); // duplicate
    const v2 = store.getCurrentVersion();

    expect(v1).toBe(v2); // version did NOT increment
  });

  it('should return only events since knownVersion', () => {
    const e1 = makeEvent();
    const e2 = makeEvent();
    const e3 = makeEvent();

    store.insertEvents([e1]);
    const v1 = store.getCurrentVersion(); // 1

    store.insertEvents([e2, e3]);

    const delta = store.getEventsSince('student-001', v1);
    expect(delta).toHaveLength(2);
    const ids = delta.map((e) => e.eventId);
    expect(ids).toContain(e2.eventId);
    expect(ids).toContain(e3.eventId);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ViewProjector tests
// ─────────────────────────────────────────────────────────────────────────────

describe('ViewProjector', () => {
  let db: ReturnType<typeof getTestDb>;
  let projector: ViewProjector;
  let store: EventStore;

  beforeEach(() => {
    db = getTestDb();
    projector = new ViewProjector(db);
    store = new EventStore(db);
  });

  it('should create a task from TaskCreated event', () => {
    const taskId = uuidv4();
    const event = makeEvent({
      entityId: taskId,
      entityType: 'Task',
      operationType: 'TaskCreated',
      payload: {
        taskId,
        chapterId: 'chap-001',
        subjectId: 'subj-001',
        title: 'Test task',
      },
    });

    projector.applyEvents([event]);
    const state = projector.buildStudentState('student-001');
    expect(state.tasks[taskId]).toBeDefined();
    expect(state.tasks[taskId].status).toBe('NOT_STARTED');
    expect(state.tasks[taskId].deleted).toBe(false);
  });

  it('should resolve task status conflict using Lamport ordering', () => {
    const taskId = uuidv4();
    const createEvent = makeEvent({
      entityId: taskId,
      operationType: 'TaskCreated',
      lamportTime: 1,
      payload: { taskId, chapterId: 'c1', subjectId: 's1', title: 'T' },
    });

    const phoneEvent = makeEvent({
      entityId: taskId,
      operationType: 'TaskStatusChanged',
      lamportTime: 5,
      deviceId: 'device-phone',
      payload: { newStatus: 'DONE', previousStatus: 'NOT_STARTED' },
    });

    const laptopEvent = makeEvent({
      entityId: taskId,
      operationType: 'TaskStatusChanged',
      lamportTime: 10, // higher lamport → wins
      deviceId: 'device-laptop',
      payload: { newStatus: 'IN_PROGRESS', previousStatus: 'NOT_STARTED' },
    });

    projector.applyEvents([createEvent, phoneEvent, laptopEvent]);
    const state = projector.buildStudentState('student-001');

    // laptop's IN_PROGRESS should win (lamport 10 > 5)
    expect(state.tasks[taskId].status).toBe('IN_PROGRESS');
  });

  it('should tombstone a deleted task', () => {
    const taskId = uuidv4();
    const createEvent = makeEvent({
      entityId: taskId,
      operationType: 'TaskCreated',
      lamportTime: 1,
      payload: { taskId, chapterId: 'c1', subjectId: 's1', title: 'T' },
    });
    const deleteEvent = makeEvent({
      entityId: taskId,
      operationType: 'TaskDeleted',
      lamportTime: 5,
      payload: { taskId, deletedAt: new Date().toISOString() },
    });

    projector.applyEvents([createEvent, deleteEvent]);
    const state = projector.buildStudentState('student-001');

    expect(state.tasks[taskId].deleted).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// RewardProcessor idempotency tests
// ─────────────────────────────────────────────────────────────────────────────

describe('RewardProcessor', () => {
  let db: ReturnType<typeof getTestDb>;
  let processor: RewardProcessor;

  beforeEach(() => {
    db = getTestDb();
    // Insert the default student
    db.prepare(
      `INSERT OR IGNORE INTO students (studentId, coins, streak, todayFocusMinutes, lastUpdated)
       VALUES ('student-001', 0, 0, 0, datetime('now'))`
    ).run();

    const automation = new AutomationLayer(db);
    processor = new RewardProcessor(db, automation);

    // Seed a focus session in the view
    db.prepare(`
      INSERT OR IGNORE INTO focus_sessions_view
        (sessionId, studentId, targetMinutes, status, startedAt, actualMinutes, lamportTime, deviceId)
      VALUES
        ('session-001', 'student-001', 25, 'SUCCESS', datetime('now'), 25, 1, 'device-A')
    `).run();
  });

  it('should grant reward on first call', () => {
    const event = makeEvent({
      eventId: uuidv4(),
      entityId: 'session-001',
      entityType: 'FocusSession',
      operationType: 'FocusSessionCompleted',
      studentId: 'student-001',
      payload: { sessionId: 'session-001', actualMinutes: 25, completedAt: new Date().toISOString() },
    });

    const result = processor.processCompletedSession(event);
    expect(result.alreadyProcessed).toBe(false);
    expect(result.coinsAwarded).toBe(50);
    expect(result.newStreak).toBe(1);
  });

  it('should NOT double-reward on second call with same sessionId', () => {
    const event = makeEvent({
      eventId: uuidv4(),
      entityId: 'session-001',
      entityType: 'FocusSession',
      operationType: 'FocusSessionCompleted',
      studentId: 'student-001',
      payload: { sessionId: 'session-001', actualMinutes: 25, completedAt: new Date().toISOString() },
    });

    const r1 = processor.processCompletedSession(event);
    expect(r1.alreadyProcessed).toBe(false);
    expect(r1.coinsAwarded).toBe(50);

    const r2 = processor.processCompletedSession(event);
    expect(r2.alreadyProcessed).toBe(true);
    expect(r2.coinsAwarded).toBe(0);

    // Student still has exactly 50 coins
    const student = db
      .prepare(`SELECT coins FROM students WHERE studentId = 'student-001'`)
      .get() as { coins: number };
    expect(student.coins).toBe(50);
  });

  it('should handle concurrent reward attempts (race condition simulation)', () => {
    // Simulate two sync calls arriving at the same time for the same session
    const event1 = makeEvent({
      entityId: 'session-race',
      entityType: 'FocusSession',
      operationType: 'FocusSessionCompleted',
      studentId: 'student-001',
      payload: { sessionId: 'session-race', actualMinutes: 25, completedAt: new Date().toISOString() },
    });
    const event2 = { ...event1 }; // same session, different event object

    db.prepare(`
      INSERT OR IGNORE INTO focus_sessions_view
        (sessionId, studentId, targetMinutes, status, startedAt, actualMinutes, lamportTime, deviceId)
      VALUES
        ('session-race', 'student-001', 25, 'SUCCESS', datetime('now'), 25, 2, 'device-B')
    `).run();

    const r1 = processor.processCompletedSession(event1);
    const r2 = processor.processCompletedSession(event2);

    const totalCoinsAwarded = r1.coinsAwarded + r2.coinsAwarded;
    expect(totalCoinsAwarded).toBe(50); // Only one reward
  });
});
