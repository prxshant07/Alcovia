import express from 'express';
import cors from 'cors';
import { getDb } from './db/database';
import { EventStore } from './events/EventStore';
import { ViewProjector } from './events/ViewProjector';
import { ConflictResolver } from './events/ConflictResolver';
import { RewardProcessor } from './rewards/RewardProcessor';
import { AutomationLayer } from './automation/AutomationLayer';
import { createSyncRouter } from './routes/syncRoutes';
import { createDebugRouter } from './routes/debugRoutes';
import { initAdapter } from './db/sqliteAdapter';


const PORT = parseInt(process.env.PORT || '3000', 10);

async function main() {
  await initAdapter();
  const db = getDb() as any;

  // Wire up the dependency graph
  const eventStore = new EventStore(db);
  const projector = new ViewProjector(db);
  const automation = new AutomationLayer(db);
  const rewardProcessor = new RewardProcessor(db, automation);

  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '10mb' }));

  // Request logging middleware
  app.use((req, _res, next) => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
    next();
  });

  // Routes
  app.use('/sync', createSyncRouter(eventStore, projector, rewardProcessor));
  app.use('/', createDebugRouter(eventStore, projector, automation));

  // Seed initial syllabus data if not present
  seedInitialData(eventStore, projector);

  app.listen(PORT, () => {
    console.log(`
╔══════════════════════════════════════════╗
║   StudyApp Backend                       ║
║   http://localhost:${PORT}               ║
║                                          ║
║   POST /sync        - Sync events        ║
║   GET  /state       - Materialized state ║
║   GET  /debug/events - All events        ║
║   GET  /debug/notifications              ║
║   POST /mock-notification                ║
║   GET  /health                           ║
╚══════════════════════════════════════════╝
    `);
  });
}

function seedInitialData(
  eventStore: EventStore,
  projector: ViewProjector
): void {
  // Check if already seeded
  const existing = eventStore.getAllEvents('student-001');
  if (existing.some((e) => e.operationType === 'SubjectCreated')) return;

  console.log('[Seed] Seeding initial syllabus data...');

  const now = new Date().toISOString();
  const studentId = 'student-001';
  const deviceId = 'server-seed';

  const subjects = [
    { subjectId: 'subject-math', title: 'Mathematics' },
    { subjectId: 'subject-cs', title: 'Computer Science' },
    { subjectId: 'subject-eng', title: 'English' },
  ];

  const chapters = [
    { chapterId: 'chap-calc', subjectId: 'subject-math', title: 'Calculus' },
    { chapterId: 'chap-alg', subjectId: 'subject-math', title: 'Linear Algebra' },
    { chapterId: 'chap-ds', subjectId: 'subject-cs', title: 'Data Structures' },
    { chapterId: 'chap-algo', subjectId: 'subject-cs', title: 'Algorithms' },
    { chapterId: 'chap-lit', subjectId: 'subject-eng', title: 'Literature' },
  ];

  const tasks = [
    { taskId: 'task-001', chapterId: 'chap-calc', subjectId: 'subject-math', title: 'Derivatives' },
    { taskId: 'task-002', chapterId: 'chap-calc', subjectId: 'subject-math', title: 'Integrals' },
    { taskId: 'task-003', chapterId: 'chap-calc', subjectId: 'subject-math', title: 'Limits' },
    { taskId: 'task-004', chapterId: 'chap-alg', subjectId: 'subject-math', title: 'Matrix multiplication' },
    { taskId: 'task-005', chapterId: 'chap-alg', subjectId: 'subject-math', title: 'Eigenvalues' },
    { taskId: 'task-006', chapterId: 'chap-ds', subjectId: 'subject-cs', title: 'Binary trees' },
    { taskId: 'task-007', chapterId: 'chap-ds', subjectId: 'subject-cs', title: 'Hash maps' },
    { taskId: 'task-008', chapterId: 'chap-ds', subjectId: 'subject-cs', title: 'Linked lists' },
    { taskId: 'task-009', chapterId: 'chap-algo', subjectId: 'subject-cs', title: 'Sorting algorithms' },
    { taskId: 'task-010', chapterId: 'chap-algo', subjectId: 'subject-cs', title: 'Graph traversal' },
    { taskId: 'task-011', chapterId: 'chap-lit', subjectId: 'subject-eng', title: 'Shakespeare analysis' },
    { taskId: 'task-012', chapterId: 'chap-lit', subjectId: 'subject-eng', title: 'Essay writing' },
  ];

  const events = [
    ...subjects.map((s, i) => ({
      eventId: `seed-subject-${s.subjectId}`,
      entityId: s.subjectId,
      entityType: 'Subject' as const,
      operationType: 'SubjectCreated' as const,
      studentId,
      deviceId,
      lamportTime: i + 1,
      payload: { title: s.title },
      createdAt: now,
    })),
    ...chapters.map((c, i) => ({
      eventId: `seed-chapter-${c.chapterId}`,
      entityId: c.chapterId,
      entityType: 'Chapter' as const,
      operationType: 'ChapterCreated' as const,
      studentId,
      deviceId,
      lamportTime: subjects.length + i + 1,
      payload: { subjectId: c.subjectId, title: c.title },
      createdAt: now,
    })),
    ...tasks.map((t, i) => ({
      eventId: `seed-task-${t.taskId}`,
      entityId: t.taskId,
      entityType: 'Task' as const,
      operationType: 'TaskCreated' as const,
      studentId,
      deviceId,
      lamportTime: subjects.length + chapters.length + i + 1,
      payload: {
        taskId: t.taskId,
        chapterId: t.chapterId,
        subjectId: t.subjectId,
        title: t.title,
      },
      createdAt: now,
    })),
  ];

  eventStore.insertEvents(events);
  projector.applyEvents(events);

  console.log(`[Seed] Created ${subjects.length} subjects, ${chapters.length} chapters, ${tasks.length} tasks`);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
