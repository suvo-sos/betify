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
 * Returns the D1 binding, or null when there is none — e.g. plain
 * `next dev`, which has no Cloudflare context at all.
 */
export function getDb(): D1Database | null {
  try {
    const ctx = getCloudflareContext();
    const db = (ctx.env as unknown as { DB?: D1Database }).DB;
    return db ?? null;
  } catch {
    return null;
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}
