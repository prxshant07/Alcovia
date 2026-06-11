import * as SQLite from 'expo-sqlite';

let _db: SQLite.SQLiteDatabase | null = null;
let _dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

export async function getLocalDb(): Promise<SQLite.SQLiteDatabase> {
  console.log('[DB] getLocalDb called');
  if (_db) {
    return _db;
  }

  if (_dbPromise) {
    return _dbPromise;
  }

  _dbPromise = (async () => {
    console.log('[DB] Opening database...');

    const db = await SQLite.openDatabaseAsync('studyapp_local.db');

    await db.execAsync(`PRAGMA journal_mode = WAL;`);
    await db.execAsync(`PRAGMA foreign_keys = ON;`);

    await initSchema(db);

    _db = db;

    console.log('[DB] Database ready');

    return db;
  })();

  return _dbPromise;
}

async function initSchema(db: SQLite.SQLiteDatabase): Promise<void> {
  await db.execAsync(`
    -- ============================================================
    -- LOCAL EVENT STORE (offline-first source of truth)
    -- ============================================================
    CREATE TABLE IF NOT EXISTS local_events (
      eventId       TEXT PRIMARY KEY,
      entityId      TEXT NOT NULL,
      entityType    TEXT NOT NULL,
      operationType TEXT NOT NULL,
      studentId     TEXT NOT NULL,
      deviceId      TEXT NOT NULL,
      lamportTime   INTEGER NOT NULL,
      payload       TEXT NOT NULL,
      createdAt     TEXT NOT NULL,
      synced        INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_local_events_synced ON local_events(synced);
    CREATE INDEX IF NOT EXISTS idx_local_events_entityId ON local_events(entityId);

    -- ============================================================
    -- LOCAL MATERIALIZED STATE (derived from events)
    -- ============================================================
    CREATE TABLE IF NOT EXISTS local_focus_sessions (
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

    CREATE TABLE IF NOT EXISTS local_tasks (
      taskId      TEXT PRIMARY KEY,
      chapterId   TEXT NOT NULL,
      subjectId   TEXT NOT NULL,
      title       TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'NOT_STARTED',
      deleted     INTEGER NOT NULL DEFAULT 0,
      deletedAt   TEXT,
      lamportTime INTEGER NOT NULL,
      deviceId    TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_subjects (
      subjectId   TEXT PRIMARY KEY,
      title       TEXT NOT NULL,
      lamportTime INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_chapters (
      chapterId   TEXT PRIMARY KEY,
      subjectId   TEXT NOT NULL,
      title       TEXT NOT NULL,
      lamportTime INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_student (
      studentId         TEXT PRIMARY KEY,
      coins             INTEGER NOT NULL DEFAULT 0,
      streak            INTEGER NOT NULL DEFAULT 0,
      todayFocusMinutes INTEGER NOT NULL DEFAULT 0
    );

    -- ============================================================
    -- SYNC METADATA
    -- ============================================================
    CREATE TABLE IF NOT EXISTS sync_metadata (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- Default: Lamport clock starts at 0
    INSERT OR IGNORE INTO sync_metadata (key, value) VALUES ('lamportClock', '0');
    INSERT OR IGNORE INTO sync_metadata (key, value) VALUES ('serverVersion', '0');

    -- Default student
    INSERT OR IGNORE INTO local_student (studentId, coins, streak, todayFocusMinutes)
    VALUES ('student-001', 0, 0, 0);
  `);
}

// ─────────────────────────────────────────────────────────────────────────────
// Lamport Clock management
// ─────────────────────────────────────────────────────────────────────────────

export async function getLamportClock(db: SQLite.SQLiteDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ value: string }>(
    `SELECT value FROM sync_metadata WHERE key = 'lamportClock'`
  );
  return parseInt(row?.value ?? '0', 10);
}

export async function incrementLamport(db: SQLite.SQLiteDatabase): Promise<number> {
  const current = await getLamportClock(db);
  const next = current + 1;
  await db.runAsync(
    `UPDATE sync_metadata SET value = ? WHERE key = 'lamportClock'`,
    [next.toString()]
  );
  return next;
}

export async function mergeLamport(
  db: SQLite.SQLiteDatabase,
  remoteLamport: number
): Promise<number> {
  const local = await getLamportClock(db);
  // Lamport merge rule: max(local, remote) + 1
  const merged = Math.max(local, remoteLamport) + 1;
  await db.runAsync(
    `UPDATE sync_metadata SET value = ? WHERE key = 'lamportClock'`,
    [merged.toString()]
  );
  return merged;
}

export async function getServerVersion(db: SQLite.SQLiteDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ value: string }>(
    `SELECT value FROM sync_metadata WHERE key = 'serverVersion'`
  );
  return parseInt(row?.value ?? '0', 10);
}

export async function setServerVersion(
  db: SQLite.SQLiteDatabase,
  version: number
): Promise<void> {
  await db.runAsync(
    `UPDATE sync_metadata SET value = ? WHERE key = 'serverVersion'`,
    [version.toString()]
  );
}
