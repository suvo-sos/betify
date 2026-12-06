import { NextResponse } from "next/server";
import { getDb, nowIso, type D1Database } from "@/lib/d1";

const STARTING_CASH_INR = 100000;

interface HoldingRow {
  symbol: string;
  qty: number;
  avg_price_inr: number;
}

interface Holding {
  symbol: string;
  qty: number;
  avgPriceInr: number;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function noDb() {
  return NextResponse.json(
    { error: "database unavailable" },
    { status: 503 },
  );
}

async function readAccount(db: D1Database): Promise<{
  cashInr: number;
  totalDepositedInr: number;
}> {
  try {
    const row = await db
      .prepare(
        "SELECT cash_inr, total_deposited_inr FROM paper_account WHERE id = 1",
      )
      .first<{ cash_inr: number; total_deposited_inr: number | null }>();
    return {
      cashInr: row?.cash_inr ?? STARTING_CASH_INR,
      totalDepositedInr:
        typeof row?.total_deposited_inr === "number" &&
        Number.isFinite(row.total_deposited_inr)
          ? row.total_deposited_inr
          : STARTING_CASH_INR,
    };
  } catch {
    // Column predates the 0002 migration (or old data): cash only.
    const row = await db
      .prepare("SELECT cash_inr FROM paper_account WHERE id = 1")
      .first<{ cash_inr: number }>();
    return {
      cashInr: row?.cash_inr ?? STARTING_CASH_INR,
      totalDepositedInr: STARTING_CASH_INR,
    };
  }
}

// Upsert the account row. When totalDepositedInr is given, try to
// write it too; on a pre-migration DB (no such column) fall back to
// a cash-only upsert and report false so callers don't claim the
// deposit was tracked.
async function upsertAccount(
  db: D1Database,
  cashInr: number,
  totalDepositedInr: number | null,
  now: string,
): Promise<boolean> {
  if (totalDepositedInr != null) {
    try {
      await db
        .prepare(
          "INSERT INTO paper_account (id, cash_inr, total_deposited_inr, updated_at) VALUES (1, ?, ?, ?) " +
            "ON CONFLICT(id) DO UPDATE SET cash_inr = excluded.cash_inr, total_deposited_inr = excluded.total_deposited_inr, updated_at = excluded.updated_at",
        )
        .bind(cashInr, totalDepositedInr, now)
        .run();
      return true;
    } catch {
      // Column missing: fall through to the cash-only upsert below.
    }
  }
  await db
    .prepare(
      "INSERT INTO paper_account (id, cash_inr, updated_at) VALUES (1, ?, ?) " +
        "ON CONFLICT(id) DO UPDATE SET cash_inr = excluded.cash_inr, updated_at = excluded.updated_at",
    )
    .bind(cashInr, now)
    .run();
  return false;
}

async function readPaper(db: D1Database) {
  const { cashInr, totalDepositedInr } = await readAccount(db);
  const holdingsRes = await db
    .prepare(
      "SELECT symbol, qty, avg_price_inr FROM holdings ORDER BY symbol",
    )
    .all<HoldingRow>();
  const holdings: Holding[] = (holdingsRes.results ?? []).map((h) => ({
    symbol: h.symbol,
    qty: h.qty,
    avgPriceInr: h.avg_price_inr,
  }));
  return { cashInr, holdings, totalDepositedInr };
}

export async function GET() {
  const db = getDb();
  if (!db) return noDb();
  try {
    const account = await db
      .prepare("SELECT cash_inr FROM paper_account WHERE id = 1")
      .first<{ cash_inr: number }>();
    if (!account) {
      await db
        .prepare(
          "INSERT INTO paper_account (id, cash_inr, updated_at) VALUES (1, ?, ?)",
        )
        .bind(STARTING_CASH_INR, nowIso())
        .run();
    }
    return NextResponse.json(await readPaper(db));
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
  const side = b.side;
  const qty = b.qty;
  const priceInr = b.priceInr;
  const currency =
    typeof b.currency === "string" && b.currency.trim()
      ? b.currency.trim()
      : "INR";

  if (!symbol) {
    return NextResponse.json({ error: "symbol is required" }, { status: 400 });
  }
  if (side !== "buy" && side !== "sell") {
    return NextResponse.json(
      { error: 'side must be "buy" or "sell"' },
      { status: 400 },
    );
  }
  if (typeof qty !== "number" || !Number.isFinite(qty) || qty <= 0) {
    return NextResponse.json(
      { error: "qty must be a positive number" },
      { status: 400 },
    );
  }
  if (
    typeof priceInr !== "number" ||
    !Number.isFinite(priceInr) ||
    priceInr <= 0
  ) {
    return NextResponse.json(
      { error: "priceInr must be a positive number" },
      { status: 400 },
    );
  }

  const total = round2(qty * priceInr);
  const now = nowIso();

  try {
    const { cashInr, holdings } = await readPaper(db);
    const held = holdings.find((h) => h.symbol === symbol);
    const heldQty = held?.qty ?? 0;

    if (side === "buy" && cashInr < total) {
      return NextResponse.json(
        { error: "insufficient cash" },
        { status: 400 },
      );
    }
    if (side === "sell" && heldQty < qty) {
      return NextResponse.json(
        { error: "insufficient holdings" },
        { status: 400 },
      );
    }

    const newCash = round2(cashInr + (side === "buy" ? -total : total));
    const statements = [
      db
        .prepare(
          "INSERT INTO paper_account (id, cash_inr, updated_at) VALUES (1, ?, ?) " +
            "ON CONFLICT(id) DO UPDATE SET cash_inr = excluded.cash_inr, updated_at = excluded.updated_at",
        )
        .bind(newCash, now),
    ];

    if (side === "buy") {
      const newQty = round2(heldQty + qty);
      const newAvg =
        heldQty > 0
          ? round2((heldQty * held!.avgPriceInr + qty * priceInr) / newQty)
          : round2(priceInr);
      statements.push(
        db
          .prepare(
            "INSERT INTO holdings (symbol, qty, avg_price_inr, updated_at) VALUES (?, ?, ?, ?) " +
              "ON CONFLICT(symbol) DO UPDATE SET qty = excluded.qty, avg_price_inr = excluded.avg_price_inr, updated_at = excluded.updated_at",
          )
          .bind(symbol, newQty, newAvg, now),
      );
    } else {
      const newQty = round2(heldQty - qty);
      if (newQty <= 0) {
        statements.push(
          db.prepare("DELETE FROM holdings WHERE symbol = ?").bind(symbol),
        );
      } else {
        statements.push(
          db
            .prepare(
              "UPDATE holdings SET qty = ?, updated_at = ? WHERE symbol = ?",
            )
            .bind(newQty, now, symbol),
        );
      }
    }

    statements.push(
      db
        .prepare(
          "INSERT INTO trades (symbol, side, qty, price_inr, currency, total_inr, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(symbol, side, qty, priceInr, currency, total, now),
    );

    const results = await db.batch(statements);
    const tradeResult = results[results.length - 1];
    const tradeId = tradeResult?.meta?.last_row_id;

    const after = await readPaper(db);
    return NextResponse.json({
      cashInr: after.cashInr,
      holdings: after.holdings,
      trade: {
        id: typeof tradeId === "number" ? tradeId : undefined,
        symbol,
        side,
        qty,
        priceInr,
        currency,
        totalInr: total,
        createdAt: now,
      },
    });
  } catch {
    return NextResponse.json(
      { error: "database error" },
      { status: 500 },
    );
  }
}
