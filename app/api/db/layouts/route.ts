import { NextResponse } from "next/server";
import { getDb, nowIso } from "@/lib/d1";

interface LayoutRow {
  id: number;
  name: string;
  data: string;
  created_at: string;
  updated_at: string;
}

function parseData(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function toLayout(row: LayoutRow) {
  return {
    id: row.id,
    name: row.name,
    data: parseData(row.data),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function noDb() {
  return NextResponse.json(
    { error: "database unavailable" },
    { status: 503 },
  );
}

export async function GET() {
  const db = getDb();
  if (!db) return noDb();
  try {
    const res = await db
      .prepare(
        "SELECT id, name, data, created_at, updated_at FROM layouts ORDER BY name",
      )
      .all<LayoutRow>();
    return NextResponse.json({
      layouts: (res.results ?? []).map(toLayout),
    });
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
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (!name) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }
  if (b.data === undefined) {
    return NextResponse.json({ error: "data is required" }, { status: 400 });
  }

  const now = nowIso();
  const dataJson = JSON.stringify(b.data);
  try {
    await db
      .prepare(
        "INSERT INTO layouts (name, data, created_at, updated_at) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT(name) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
      )
      .bind(name, dataJson, now, now)
      .run();
    const row = await db
      .prepare(
        "SELECT id, name, data, created_at, updated_at FROM layouts WHERE name = ?",
      )
      .bind(name)
      .first<LayoutRow>();
    if (!row) {
      return NextResponse.json(
        { error: "database error" },
        { status: 500 },
      );
    }
    return NextResponse.json({ layout: toLayout(row) });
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
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json(
      { error: "a valid ?id= is required" },
      { status: 400 },
    );
  }
  try {
    await db.prepare("DELETE FROM layouts WHERE id = ?").bind(id).run();
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { error: "database error" },
      { status: 500 },
    );
  }
}
