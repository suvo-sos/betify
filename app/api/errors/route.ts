import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

// Error reports: the app posts client-side errors here so they can be
// found and fixed. POST dedupes by fingerprint (same error bumps count
// instead of a new row). GET lists recent reports; PATCH marks resolved.

const MAX_MESSAGE = 2000;
const MAX_STACK = 8000;

function fingerprintOf(message: string, source: string, url: string): string {
  const s = `${source}|${url}|${message}`;
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  }
  return `fp_${(h >>> 0).toString(36)}_${Math.abs(s.length)}`;
}

function noDb() {
  return NextResponse.json({ error: "database unavailable" }, { status: 503 });
}

export async function POST(req: Request) {
  const db = getDb();
  if (!db) return noDb();

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }
  const b = body as Record<string, unknown>;
  const message = typeof b.message === "string" ? b.message.slice(0, MAX_MESSAGE) : "";
  if (!message) return NextResponse.json({ error: "message is required" }, { status: 400 });
  const stack = typeof b.stack === "string" ? b.stack.slice(0, MAX_STACK) : null;
  const url = typeof b.url === "string" ? b.url.slice(0, 500) : null;
  const userAgent = typeof b.userAgent === "string" ? b.userAgent.slice(0, 500) : null;
  const source = typeof b.source === "string" ? b.source.slice(0, 100) : "client";
  // A malformed url must not throw here — fall back to no path.
  let urlPath = "";
  if (url) {
    try {
      urlPath = new URL(url).pathname;
    } catch {
      urlPath = "";
    }
  }
  const fingerprint = fingerprintOf(message, source, urlPath);
  const now = Date.now();
  const id = `err_${fingerprint}_${now}`;

  try {
    // Same error again: bump count + last_seen instead of a new row.
    const existing = await db
      .prepare("SELECT id FROM error_reports WHERE fingerprint = ?")
      .bind(fingerprint)
      .first<{ id: string }>();
    if (existing) {
      await db
        .prepare(
          "UPDATE error_reports SET count = count + 1, last_seen = ?, resolved = 0, message = ?, stack = COALESCE(?, stack), url = COALESCE(?, url) WHERE fingerprint = ?",
        )
        .bind(now, message, stack, url, fingerprint)
        .run();
      return NextResponse.json({ ok: true, deduped: true });
    }
    await db
      .prepare(
        "INSERT INTO error_reports (id, fingerprint, message, stack, url, user_agent, source, count, first_seen, last_seen, resolved) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0)",
      )
      .bind(id, fingerprint, message, stack, url, userAgent, source, now, now)
      .run();
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "database error" }, { status: 500 });
  }
}

export async function GET(req: Request) {
  const db = getDb();
  if (!db) return noDb();
  const params = new URL(req.url).searchParams;
  const unresolvedOnly = params.get("unresolved") === "1";
  const limit = Math.min(100, Math.max(1, Number(params.get("limit") ?? 50) || 50));
  try {
    const res = await db
      .prepare(
        unresolvedOnly
          ? "SELECT id, fingerprint, message, stack, url, user_agent, source, count, first_seen, last_seen, resolved FROM error_reports WHERE resolved = 0 ORDER BY last_seen DESC LIMIT ?"
          : "SELECT id, fingerprint, message, stack, url, user_agent, source, count, first_seen, last_seen, resolved FROM error_reports ORDER BY last_seen DESC LIMIT ?",
      )
      .bind(limit)
      .all<Record<string, unknown>>();
    return NextResponse.json({ errors: res.results ?? [] });
  } catch {
    return NextResponse.json({ error: "database error" }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  const db = getDb();
  if (!db) return noDb();
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }
  const b = body as Record<string, unknown>;
  const id = typeof b.id === "string" ? b.id : "";
  const resolved = b.resolved === true ? 1 : 0;
  if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
  try {
    await db.prepare("UPDATE error_reports SET resolved = ? WHERE id = ?").bind(resolved, id).run();
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "database error" }, { status: 500 });
  }
}
