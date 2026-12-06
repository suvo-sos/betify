import { NextResponse } from "next/server";
import { getDb, nowIso } from "@/lib/d1";

interface AlertRow {
  id: number;
  symbol: string;
  direction: string;
  target_price: number;
  active: number;
  created_at: string;
  triggered_at: string | null;
}

interface Alert {
  id: number;
  symbol: string;
  direction: string;
  targetPrice: number;
  active: boolean;
  createdAt: string;
  triggeredAt: string | null;
}

function toAlert(row: AlertRow): Alert {
  return {
    id: row.id,
    symbol: row.symbol,
    direction: row.direction,
    targetPrice: row.target_price,
    active: row.active === 1,
    createdAt: row.created_at,
    triggeredAt: row.triggered_at,
  };
}

function noDb() {
  return NextResponse.json(
    { error: "database unavailable" },
    { status: 503 },
  );
}

function parseId(req: Request): number | null {
  const id = Number(new URL(req.url).searchParams.get("id"));
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function GET() {
  const db = getDb();
  if (!db) return noDb();
  try {
    const res = await db
      .prepare(
        "SELECT id, symbol, direction, target_price, active, created_at, triggered_at " +
          "FROM alerts ORDER BY id DESC",
      )
      .all<AlertRow>();
    return NextResponse.json({
      alerts: (res.results ?? []).map(toAlert),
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
  const symbol =
    typeof b.symbol === "string" ? b.symbol.trim().toUpperCase() : "";
  const direction = b.direction;
  const targetPrice = b.targetPrice;

  if (!symbol) {
    return NextResponse.json({ error: "symbol is required" }, { status: 400 });
  }
  if (direction !== "above" && direction !== "below") {
    return NextResponse.json(
      { error: 'direction must be "above" or "below"' },
      { status: 400 },
    );
  }
  if (
    typeof targetPrice !== "number" ||
    !Number.isFinite(targetPrice) ||
    targetPrice <= 0
  ) {
    return NextResponse.json(
      { error: "targetPrice must be a positive number" },
      { status: 400 },
    );
  }

  const now = nowIso();
  try {
    const result = await db
      .prepare(
        "INSERT INTO alerts (symbol, direction, target_price, active, created_at) VALUES (?, ?, ?, 1, ?)",
      )
      .bind(symbol, direction, targetPrice, now)
      .run();
    const id = result.meta.last_row_id;
    return NextResponse.json({
      alert: {
        id: typeof id === "number" ? id : undefined,
        symbol,
        direction,
        targetPrice,
        active: true,
        createdAt: now,
        triggeredAt: null,
      },
    });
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
  const id = parseId(req);
  if (id === null) {
    return NextResponse.json(
      { error: "a valid ?id= is required" },
      { status: 400 },
    );
  }
  try {
    await db.prepare("DELETE FROM alerts WHERE id = ?").bind(id).run();
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { error: "database error" },
      { status: 500 },
    );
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
  const id = b.id;
  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) {
    return NextResponse.json(
      { error: "id must be a positive integer" },
      { status: 400 },
    );
  }

  const now = nowIso();
  try {
    if (b.triggered === true) {
      await db
        .prepare(
          "UPDATE alerts SET active = 0, triggered_at = ? WHERE id = ?",
        )
        .bind(now, id)
        .run();
    } else if (typeof b.active === "boolean") {
      await db
        .prepare("UPDATE alerts SET active = ? WHERE id = ?")
        .bind(b.active ? 1 : 0, id)
        .run();
    } else {
      return NextResponse.json(
        { error: "provide active or triggered" },
        { status: 400 },
      );
    }

    const row = await db
      .prepare(
        "SELECT id, symbol, direction, target_price, active, created_at, triggered_at " +
          "FROM alerts WHERE id = ?",
      )
      .bind(id)
      .first<AlertRow>();
    if (!row) {
      return NextResponse.json(
        { error: "alert not found" },
        { status: 404 },
      );
    }
    return NextResponse.json({ alert: toAlert(row) });
  } catch {
    return NextResponse.json(
      { error: "database error" },
      { status: 500 },
    );
  }
}
