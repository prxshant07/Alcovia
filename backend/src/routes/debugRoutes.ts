import { Router, Request, Response } from 'express';
import { EventStore } from '../events/EventStore';
import { ViewProjector } from '../events/ViewProjector';
import { AutomationLayer } from '../automation/AutomationLayer';

export function createDebugRouter(
  eventStore: EventStore,
  projector: ViewProjector,
  automation: AutomationLayer
): Router {
  const router = Router();

  // GET /state - full materialized state for a student
  router.get('/state', (req: Request, res: Response) => {
    const studentId = (req.query.studentId as string) || 'student-001';
    const state = projector.buildStudentState(studentId);
    res.json(state);
  });

  // GET /debug/events - all events (dev panel)
  router.get('/debug/events', (req: Request, res: Response) => {
    const studentId = (req.query.studentId as string) || 'student-001';
    const events = eventStore.getAllEvents(studentId);
    res.json({ count: events.length, events });
  });

  // GET /debug/state - alias
  router.get('/debug/state', (req: Request, res: Response) => {
    const studentId = (req.query.studentId as string) || 'student-001';
    const state = projector.buildStudentState(studentId);
    res.json(state);
  });

  // GET /debug/notifications - notification logs
  router.get('/debug/notifications', (_req: Request, res: Response) => {
    const logs = automation.getNotificationLogs();
    res.json({ count: logs.length, logs });
  });

  // POST /mock-notification - simulates what n8n posts back
  router.post('/mock-notification', (req: Request, res: Response) => {
    const { sessionId, message } = req.body as {
      sessionId?: string;
      message?: string;
    };

    if (!sessionId || !message) {
      res.status(400).json({ error: 'sessionId and message required' });
      return;
    }

    automation.recordMockNotification(sessionId, message);

    console.log(`[MockNotification] sessionId=${sessionId} message="${message}"`);
    res.json({ ok: true, sessionId, message, timestamp: new Date().toISOString() });
  });

  // GET /health
  router.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      version: eventStore.getCurrentVersion(),
    });
  });

  return router;
}
