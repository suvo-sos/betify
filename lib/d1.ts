import { join } from "node:path";
import { getCloudflareContext } from "@opennextjs/cloudflare";

/**
 * Minimal D1 surface. @cloudflare/workers-types is not installed, so the
 * types we need are defined here instead of imported.
 */
export interface D1Result<T = unknown> {
  results?: T[];
  success: boolean;
  meta: {
    last_row_id?: number | string;
    changes?: number;
    duration?: number;
    [key: string]: unknown;
  };
  error?: string;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(
    column?: string,
  ): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(
    statements: D1PreparedStatement[],
  ): Promise<D1Result<T>[]>;
}

/**
 * The local dev database is the same SQL schema as production: the
 * migrations in /migrations are applied once to a SQLite file under
 * node_modules/.cache/ (git-ignored and outside Next's file watcher, so
 * writing rows never triggers a recompile) and every route then talks
 * to it through this D1-shaped wrapper. Without it, `next dev` has no
 * DB at all and every D1 route (recording a market, upcoming markets,
 * positions state, error reports…) answers 503.
 */

/** The bits of node:sqlite we use. Loaded lazily via
 *  process.getBuiltinModule so bundlers never see the import. */
interface SqliteStatement {
  all(...params: unknown[]): Record<string, unknown>[];
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
}
interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

/** One connection per dev-server process, shared by every route bundle
 *  and every hot reload (module instances are recreated on change, the
 *  global is not) — otherwise each recompile would leave a new SQLite
 *  handle open. */
type DevGlobal = typeof globalThis & {
  __betifyLocalD1?: D1Database | null;
};

const MIGRATIONS_DIR = "migrations";
const DB_DIR = join("node_modules", ".cache");
const DB_FILE = join(DB_DIR, "betify-local.sqlite");

const getBuiltin = (
  process as unknown as {
    getBuiltinModule?: (id: string) => unknown;
  }
).getBuiltinModule;

/** Builtins are fetched at runtime instead of imported: next.config.ts
 *  aliases `fs` to an empty module for the client bundle, and keeping
 *  these out of the import graph means that alias can never bite. */
function loadSqlite(): (new (path: string) => SqliteDatabase) | null {
  if (typeof getBuiltin !== "function") return null;
  try {
    const mod = getBuiltin("node:sqlite") as
      | { DatabaseSync?: new (path: string) => SqliteDatabase }
      | undefined;
    return mod?.DatabaseSync ?? null;
  } catch {
    return null;
  }
}

interface NodeFs {
  mkdirSync(path: string, opts: { recursive: boolean }): void;
  readFileSync(path: string, encoding: "utf8"): string;
  readdirSync(path: string): string[];
}

function loadFs(): NodeFs | null {
  if (typeof getBuiltin !== "function") return null;
  try {
    return (getBuiltin("node:fs") as NodeFs | undefined) ?? null;
  } catch {
    return null;
  }
}

/** node:sqlite takes null/number/string/bigint/bytes — not booleans or
 *  undefined, both of which show up as optional route fields. */
function normalize(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof Date) return value.getTime();
  return value;
}

class LocalStatement implements D1PreparedStatement {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly sql: string,
    private readonly params: unknown[] = [],
  ) {}

  bind(...values: unknown[]): D1PreparedStatement {
    return new LocalStatement(this.db, this.sql, values.map(normalize));
  }

  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const row = this.db.prepare(this.sql).all(...this.params)[0];
    if (!row) return null;
    if (column) return (row[column] as T | undefined) ?? null;
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const results = this.db.prepare(this.sql).all(...this.params) as T[];
    return { results, success: true, meta: { changes: 0 } };
  }

  async run(): Promise<D1Result> {
    const info = this.db.prepare(this.sql).run(...this.params);
    return {
      success: true,
      meta: {
        changes: Number(info.changes),
        last_row_id: Number(info.lastInsertRowid),
      },
    };
  }
}

class LocalDatabase implements D1Database {
  constructor(private readonly db: SqliteDatabase) {}

  prepare(query: string): D1PreparedStatement {
    return new LocalStatement(this.db, query);
  }

  async batch<T = unknown>(
    statements: D1PreparedStatement[],
  ): Promise<D1Result<T>[]> {
    // D1 batch is atomic; mirror that so a half-applied import cannot
    // land. The statements here are ours, so running them in order on
    // the same connection inside a transaction is enough.
    this.db.exec("BEGIN");
    try {
      const results: D1Result<T>[] = [];
      for (const s of statements) results.push((await s.run()) as D1Result<T>);
      this.db.exec("COMMIT");
      return results;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore — surface the original error
      }
      throw err;
    }
  }
}

/** Apply migrations/*.sql once each, tracked in _local_migrations. */
function migrate(db: SqliteDatabase, fs: NodeFs) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS _local_migrations (" +
      "name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)",
  );
  const applied = new Set(
    db
      .prepare("SELECT name FROM _local_migrations")
      .all()
      .map((r) => String(r.name)),
  );
  const files = fs.readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    // Statements are applied one by one, so a column that already
    // exists (a schema created by an older dev server, or a migration
    // interrupted halfway) is skipped instead of blocking the rest of
    // the file.
    const sql = fs.readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    const statements = sql
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    let failed: string | null = null;
    for (const statement of statements) {
      try {
        db.exec(statement);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!/already exists|duplicate column/i.test(message)) {
          failed = message;
          break;
        }
      }
    }
    if (failed) {
      console.error(`[d1] migration ${file} failed: ${failed}`);
      return;
    }
    db.prepare(
      "INSERT OR REPLACE INTO _local_migrations (name, applied_at) VALUES (?, ?)",
    ).run(file, Date.now());
  }
}

function createLocalDatabase(): D1Database | null {
  const DatabaseSync = loadSqlite();
  const fs = loadFs();
  if (!DatabaseSync || !fs) return null;
  try {
    fs.mkdirSync(join(process.cwd(), DB_DIR), { recursive: true });
    const db = new DatabaseSync(join(process.cwd(), DB_FILE));
    db.exec("PRAGMA journal_mode = WAL");
    migrate(db, fs);
    return new LocalDatabase(db);
  } catch (err) {
    console.error("[d1] local dev database unavailable:", err);
    return null;
  }
}

/**
 * Returns the D1 binding. In production / the Cloudflare worker that is
 * the real binding. In `next dev` there is no Cloudflare context, so a
 * local SQLite copy of the same schema is used instead — that keeps
 * every D1 route working while developing (and never runs anywhere
 * else, since NODE_ENV is production in a build).
 */
export function getDb(): D1Database | null {
  try {
    const ctx = getCloudflareContext();
    const db = (ctx.env as unknown as { DB?: D1Database }).DB;
    if (db) return db;
  } catch {
    // no Cloudflare context — plain next dev
  }
  if (process.env.NODE_ENV === "production") return null;
  const g = globalThis as DevGlobal;
  if (g.__betifyLocalD1 === undefined) {
    g.__betifyLocalD1 = createLocalDatabase();
    if (g.__betifyLocalD1) {
      console.info(`[d1] using local dev database at ${DB_FILE}`);
    }
  }
  return g.__betifyLocalD1;
}

export function nowIso(): string {
  return new Date().toISOString();
}
