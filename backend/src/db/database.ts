import { AdaptedDatabase } from './sqliteAdapter';
import path from 'path';
import fs from 'fs';

let _db: AdaptedDatabase | null = null;

const DB_DIR = path.join(__dirname, '../../data');
const DB_PATH = path.join(DB_DIR, 'studyapp.db');

export function getDb(): AdaptedDatabase {
  if (_db) return _db;

  if (!fs.existsSync(DB_DIR)) {
    fs.mkdirSync(DB_DIR, { recursive: true });
  }

  _db = new AdaptedDatabase(DB_PATH);
  _db.pragma('journal_mode = WAL');
  _db.pragma('foreign_keys = ON');

  initializeSchema(_db);
  return _db;
}

export function getTestDb(): AdaptedDatabase {
  const db = new AdaptedDatabase(':memory:');
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  return db;
}

function initializeSchema(db: AdaptedDatabase): void {
  db.exec(`
    -- ============================================================
    -- EVENT STORE
    -- Immutable log of all events. This is the source of truth.
    -- ============================================================
    CREATE TABLE IF NOT EXISTS events (
      eventId         TEXT PRIMARY KEY,
      entityId        TEXT NOT NULL,
      entityType      TEXT NOT NULL,
      operationType   TEXT NOT NULL,
      studentId       TEXT NOT NULL,
      deviceId        TEXT NOT NULL,
      lamportTime     INTEGER NOT NULL,
      payload         TEXT NOT NULL,   -- JSON
      createdAt       TEXT NOT NULL,
      receivedAt      TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_events_studentId     ON events(studentId);
    CREATE INDEX IF NOT EXISTS idx_events_entityId      ON events(entityId);
    CREATE INDEX IF NOT EXISTS idx_events_lamportTime   ON events(lamportTime);
    CREATE INDEX IF NOT EXISTS idx_events_operationType ON events(operationType);

    -- ============================================================
    -- PROCESSED SESSIONS (idempotency guard for rewards)
    -- ============================================================
    CREATE TABLE IF NOT EXISTS processed_sessions (
      sessionId     TEXT PRIMARY KEY,
      studentId     TEXT NOT NULL,
      processedAt   TEXT NOT NULL,
      coinsAwarded  INTEGER NOT NULL,
      streak        INTEGER NOT NULL
    );

    -- ============================================================
    -- STUDENTS (materialized state)
    -- ============================================================
    CREATE TABLE IF NOT EXISTS students (
      studentId       TEXT PRIMARY KEY,
      coins           INTEGER NOT NULL DEFAULT 0,
      streak          INTEGER NOT NULL DEFAULT 0,
      todayFocusMinutes INTEGER NOT NULL DEFAULT 0,
      lastUpdated     TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- ============================================================
    -- NOTIFICATION EVENTS (idempotency log for n8n)
    -- ============================================================
    CREATE TABLE IF NOT EXISTS notification_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      sessionId   TEXT NOT NULL UNIQUE,   -- dedup key
      message     TEXT NOT NULL,
      timestamp   TEXT NOT NULL,
      payload     TEXT NOT NULL           -- JSON
    );

    -- ============================================================
    -- SYNC CHECKPOINTS (per-device watermarks)
    -- ============================================================
    CREATE TABLE IF NOT EXISTS sync_checkpoints (
      deviceId          TEXT PRIMARY KEY,
      studentId         TEXT NOT NULL,
      lastKnownVersion  INTEGER NOT NULL DEFAULT 0,
      lastSyncAt        TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- ============================================================
    -- SERVER VERSION COUNTER
    -- Monotonically increasing, assigned on event insertion.
    -- ============================================================
    CREATE TABLE IF NOT EXISTS server_version (
      id       INTEGER PRIMARY KEY CHECK (id = 1),
      version  INTEGER NOT NULL DEFAULT 0
    );

    INSERT OR IGNORE INTO server_version (id, version) VALUES (1, 0);

    -- ============================================================
    -- MATERIALIZED VIEWS (server-side derived state)
    -- ============================================================
    CREATE TABLE IF NOT EXISTS focus_sessions_view (
      sessionId       TEXT PRIMARY KEY,
      studentId       TEXT NOT NULL,
      targetMinutes   INTEGER NOT NULL,
      status          TEXT NOT NULL DEFAULT 'RUNNING',
      startedAt       TEXT NOT NULL,
      completedAt     TEXT,
      failedAt        TEXT,
      actualMinutes   INTEGER,
      failureReason   TEXT,
      lamportTime     INTEGER NOT NULL,
      deviceId        TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks_view (
      taskId         TEXT PRIMARY KEY,
      chapterId      TEXT NOT NULL,
      subjectId      TEXT NOT NULL,
      title          TEXT NOT NULL,
      status         TEXT NOT NULL DEFAULT 'NOT_STARTED',
      deleted        INTEGER NOT NULL DEFAULT 0,
      deletedAt      TEXT,
      lamportTime    INTEGER NOT NULL,
      deviceId       TEXT NOT NULL,
      winningEventId TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS subjects_view (
      subjectId   TEXT PRIMARY KEY,
      title       TEXT NOT NULL,
      lamportTime INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chapters_view (
      chapterId   TEXT PRIMARY KEY,
      subjectId   TEXT NOT NULL,
      title       TEXT NOT NULL,
      lamportTime INTEGER NOT NULL
    );

    -- Default student seed
    INSERT OR IGNORE INTO students (studentId, coins, streak, todayFocusMinutes)
    VALUES ('student-001', 0, 0, 0);
  `);
}
