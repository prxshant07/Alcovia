import initSqlJs, {Database as SqlJsDatabase,QueryExecResult,SqlValue} from 'sql.js';
import fs from 'fs';
import path from 'path';

let _SQL: Awaited<ReturnType<typeof initSqlJs>> | null = null;

/**
 * Synchronously initialize sql.js (call once at startup via initSqlJsSync).
 */
export function getSqlJs() {
  if (!_SQL) throw new Error('sql.js not initialized. Call initAdapter() first.');
  return _SQL;
}

export async function initAdapter(): Promise<void> {
  if (_SQL) return;
  _SQL = await initSqlJs();
}

// ─────────────────────────────────────────────────────────────────────────────
// Statement wrapper
// ─────────────────────────────────────────────────────────────────────────────

class Statement {
  constructor(
    private db: SqlJsDatabase,
    private sql: string
  ) {}

  /**
   * Execute a write statement (INSERT, UPDATE, DELETE).
   * Returns an object with `changes` property.
   */
  run(params: Record<string, SqlValue> | SqlValue[] = {}) {
    const bound = this.bindParams(params);

    try {
      this.db.run(
        this.bindSql(this.sql, bound),
        Array.isArray(bound) ? bound : undefined
      );

      return {
        changes: (this.db as any).getRowsModified() as number,
        lastInsertRowid: 0,
      };
    } catch (err) {
      throw err;
    }
  }
  /**
   * Execute a query and return all matching rows.
   */
  all(params: Record<string, SqlValue> | SqlValue[] = {}): unknown[] {
    const bound = this.bindParams(params);
    try {
      const results: QueryExecResult[] = this.db.exec(
        this.bindSql(this.sql, bound),
        Array.isArray(bound) ? bound : undefined
      );
      if (!results || results.length === 0) return [];
      const [{ columns, values }] = results;
      return values.map((row) => {
        const obj: Record<string, SqlValue> = {};
        columns.forEach((col, i) => { obj[col] = row[i]; });
        return obj;
      });
    } catch (err) {
      throw err;
    }
  }

  /**
   * Execute a query and return the first matching row, or undefined.
   */
  get(params: Record<string, SqlValue> | SqlValue[] = {}): unknown | undefined {
    const rows = this.all(params);
    return rows[0];
  }

  private bindParams(params: Record<string, SqlValue> | SqlValue[]): SqlValue[] | undefined {
    if (Array.isArray(params)) return params.length > 0 ? params : undefined;

    // Named parameters: replace @key, :key, $key with ?
    // and return values in order
    const keys: string[] = [];
    const namedPattern = /[@:$](\w+)/g;
    let match;
    while ((match = namedPattern.exec(this.sql)) !== null) {
      keys.push(match[1]);
    }

    if (keys.length === 0) return undefined;
    return keys.map((k) => params[k] ?? null);
  }

  private bindSql(sql: string, params: unknown[] | undefined): string {
    if (!params) return sql;
    // Replace named params with ?
    return sql.replace(/[@:$]\w+/g, '?');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Database wrapper
// ─────────────────────────────────────────────────────────────────────────────

export class AdaptedDatabase {
  private _db: SqlJsDatabase;
  private _path: string | null;
  private _inTransaction = false;

  constructor(pathOrMemory: string | ':memory:') {
    const SQL = getSqlJs();
    this._path = pathOrMemory === ':memory:' ? null : pathOrMemory;

    if (this._path && fs.existsSync(this._path)) {
      const data = fs.readFileSync(this._path);
      this._db = new SQL.Database(data);
    } else {
      this._db = new SQL.Database();
    }
  }

  pragma(statement: string): void {
    this._db.run(`PRAGMA ${statement}`);
  }

  exec(sql: string): void {
    this._db.run(sql);
    this._persist();
  }

  prepare(sql: string): Statement {
    return new Statement(this._db, sql);
  }

  transaction<T>(fn: (args: T) => unknown) {
    return (args: T): unknown => {
      this._db.run('BEGIN');
      try {
        const result = fn(args);
        this._db.run('COMMIT');
        this._persist();
        return result;
      } catch (err) {
        this._db.run('ROLLBACK');
        throw err;
      }
    };
  }

  private _persist(): void {
    if (!this._path) return;
    const data = this._db.export();
    const dir = path.dirname(this._path);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(this._path, Buffer.from(data));
  }

  close(): void {
    this._db.close();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Factory functions that match better-sqlite3 API
// ─────────────────────────────────────────────────────────────────────────────

const instances = new Map<string, AdaptedDatabase>();

export function openDatabase(filePath: string): AdaptedDatabase {
  if (instances.has(filePath)) return instances.get(filePath)!;
  const db = new AdaptedDatabase(filePath);
  instances.set(filePath, db);
  return db;
}

export function openMemoryDatabase(): AdaptedDatabase {
  return new AdaptedDatabase(':memory:');
}
