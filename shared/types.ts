// ============================================================
// SHARED TYPES - used by both client and server
// ============================================================

export type EventType =
  | 'FocusSessionStarted'
  | 'FocusSessionCompleted'
  | 'FocusSessionFailed'
  | 'FocusSessionRewarded'
  | 'TaskStatusChanged'
  | 'TaskDeleted'
  | 'SubjectCreated'
  | 'ChapterCreated'
  | 'TaskCreated';

export type EntityType = 'FocusSession' | 'Task' | 'Subject' | 'Chapter';

export type FocusSessionStatus =
  | 'RUNNING'
  | 'SUCCESS'
  | 'FAILED_GIVE_UP'
  | 'FAILED_APP_SWITCH';

export type TaskStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'DONE';

export const TASK_STATUS_ORDER: Record<TaskStatus, number> = {
  NOT_STARTED: 0,
  IN_PROGRESS: 1,
  DONE: 2,
};

// ---- Core Event Model ----

export interface StudyEvent {
  eventId: string;           // UUID - globally unique
  entityId: string;          // e.g. sessionId or taskId
  entityType: EntityType;
  operationType: EventType;
  studentId: string;
  deviceId: string;
  lamportTime: number;
  payload: Record<string, unknown>;
  createdAt: string;         // ISO 8601
}

// ---- Payload Types ----

export interface FocusSessionStartedPayload {
  sessionId: string;
  targetMinutes: number;
  startedAt: string;
}

export interface FocusSessionCompletedPayload {
  sessionId: string;
  actualMinutes: number;
  completedAt: string;
}

export interface FocusSessionFailedPayload {
  sessionId: string;
  reason: 'GIVE_UP' | 'APP_SWITCH';
  failedAt: string;
  minutesCompleted: number;
}

export interface FocusSessionRewardedPayload {
  sessionId: string;
  coinsAwarded: number;
  streak: number;
  studentId: string;
}

export interface TaskStatusChangedPayload {
  taskId: string;
  previousStatus: TaskStatus;
  newStatus: TaskStatus;
}

export interface TaskDeletedPayload {
  taskId: string;
  deletedAt: string;
}

// ---- Materialized State ----

export interface FocusSession {
  sessionId: string;
  targetMinutes: number;
  status: FocusSessionStatus;
  startedAt: string;
  completedAt?: string;
  failedAt?: string;
  actualMinutes?: number;
  failureReason?: 'GIVE_UP' | 'APP_SWITCH';
  lamportTime: number;
  deviceId: string;
}

export interface Task {
  taskId: string;
  chapterId: string;
  subjectId: string;
  title: string;
  status: TaskStatus;
  deleted: boolean;
  deletedAt?: string;
  lamportTime: number;
  deviceId: string;
}

export interface Chapter {
  chapterId: string;
  subjectId: string;
  title: string;
  lamportTime: number;
}

export interface Subject {
  subjectId: string;
  title: string;
  lamportTime: number;
}

export interface StudentState {
  studentId: string;
  coins: number;
  streak: number;
  todayFocusMinutes: number;
  focusSessions: Record<string, FocusSession>;
  tasks: Record<string, Task>;
  chapters: Record<string, Chapter>;
  subjects: Record<string, Subject>;
}

// ---- Sync API ----

export interface SyncRequest {
  deviceId: string;
  studentId: string;
  knownServerVersion: number;
  pendingEvents: StudyEvent[];
}

export interface SyncResponse {
  serverVersion: number;
  newEvents: StudyEvent[];
  error?: string;
}

// ---- Reward ----

export interface RewardResult {
  alreadyProcessed: boolean;
  coinsAwarded: number;
  newStreak: number;
  newTotalCoins: number;
}

// ---- Notification ----

export interface NotificationPayload {
  eventId: string;
  sessionId: string;
  studentId: string;
  streak: number;
  coinsAwarded: number;
}

export interface NotificationLog {
  id: number;
  sessionId: string;
  message: string;
  timestamp: string;
}
