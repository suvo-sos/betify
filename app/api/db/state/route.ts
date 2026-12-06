import { NextResponse } from "next/server";
import { getDb, nowIso } from "@/lib/d1";

const MAX_VALUE_LENGTH = 1_000_000;

function noDb() {
  return NextResponse.json(
    { error: "database unavailable" },
    { status: 503 },
  );
}

interface StateRow {
  key: string;
  value: string;
}

export async function GET(req: Request) {
  const db = getDb();
  if (!db) return noDb();
  const key = new URL(req.url).searchParams.get("key");
  try {
    if (key) {
      const row = await db
        .prepare("SELECT key, value FROM app_state WHERE key = ?")
        .bind(key)
        .first<StateRow>();
      return NextResponse.json({ key, value: row?.value ?? null });
    }
    const res = await db
      .prepare("SELECT key, value FROM app_state")
      .all<StateRow>();
    const state: Record<string, string> = {};
    for (const row of res.results ?? []) {
      state[row.key] = row.value;
    }
    return NextResponse.json({ state });
  } catch {
    return NextResponse.json(
      { error: "database error" },
      { status: 500 },
    );
  }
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
  const key = typeof b.key === "string" ? b.key : "";

  if (!key) {
    return NextResponse.json({ error: "key is required" }, { status: 400 });
  }
  if (typeof b.value !== "string") {
    return NextResponse.json(
      { error: "value must be a string" },
      { status: 400 },
    );
  }
  const value = b.value as string;
  if (value.length > MAX_VALUE_LENGTH) {
    return NextResponse.json(
      { error: "value too large" },
      { status: 413 },
    );
  }

  try {
    await db
      .prepare(
        "INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?) " +
          "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      )
      .bind(key, value, nowIso())
      .run();
    return NextResponse.json({ key, value });
  } catch {
    return NextResponse.json(
      { error: "database error" },
      { status: 500 },
    );
  }
}

export async function DELETE(req: Request) {
  const db = getDb();
  if (!db) return noDb();
  const key = new URL(req.url).searchParams.get("key") ?? "";
  try {
    if (key) {
      await db.prepare("DELETE FROM app_state WHERE key = ?").bind(key).run();
    }
    return NextResponse.json({ key, deleted: true });
  } catch {
    return NextResponse.json(
      { error: "database error" },
      { status: 500 },
    );
  }
}
