import { NextResponse } from "next/server";
import { getDb, nowIso, type D1Database } from "@/lib/d1";

/**
 * One-time import from localStorage. Each section is applied ONLY if the
 * corresponding data is not already in the DB; otherwise it is skipped
 * (returning false for that section) so existing D1 data is never lost.
 * "Paper is empty" means the pristine state: no holdings, no trades, and
 * either no account row or the untouched ₹1,00,000 starting cash.
 */

const STARTING_CASH_INR = 100000;

function isPosNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

function isNonNegNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

async function count(db: D1Database, table: string): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM ${table}`)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function POST(req: Request) {
  const db = getDb();
  if (!db) {
    return NextResponse.json(
      { error: "database unavailable" },
      { status: 503 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }
  const b = body as Record<string, unknown>;
  const now = nowIso();

  const imported = { paper: false, alerts: false, layouts: false };

  try {
    // --- paper ---
    if (b.paper && typeof b.paper === "object") {
      const p = b.paper as Record<string, unknown>;
      const holdingsCount = await count(db, "holdings");
      const tradesCount = await count(db, "trades");
      const account = await db
        .prepare("SELECT cash_inr FROM paper_account WHERE id = 1")
        .first<{ cash_inr: number }>();
      const paperEmpty =
        holdingsCount === 0 &&
        tradesCount === 0 &&
        (!account || account.cash_inr === STARTING_CASH_INR);

      if (paperEmpty) {
        const statements = [];
        if (isNonNegNum(p.cashInr)) {
          statements.push(
            db
              .prepare(
                "INSERT INTO paper_account (id, cash_inr, updated_at) VALUES (1, ?, ?) " +
                  "ON CONFLICT(id) DO UPDATE SET cash_inr = excluded.cash_inr, updated_at = excluded.updated_at",
              )
              .bind(p.cashInr, now),
          );
        }
        if (Array.isArray(p.holdings)) {
          for (const h of p.holdings as Record<string, unknown>[]) {
            if (
              typeof h?.symbol === "string" &&
              h.symbol.trim() &&
              isPosNum(h.qty) &&
              isNonNegNum(h.avgPriceInr)
            ) {
              statements.push(
                db
                  .prepare(
                    "INSERT OR REPLACE INTO holdings (symbol, qty, avg_price_inr, updated_at) VALUES (?, ?, ?, ?)",
                  )
                  .bind(h.symbol.trim().toUpperCase(), h.qty, h.avgPriceInr, now),
              );
            }
          }
        }
        if (Array.isArray(p.trades)) {
          for (const t of p.trades as Record<string, unknown>[]) {
            if (
              typeof t?.symbol === "string" &&
              t.symbol.trim() &&
              (t.side === "buy" || t.side === "sell") &&
              isPosNum(t.qty) &&
              isNonNegNum(t.priceInr) &&
              isNonNegNum(t.totalInr)
            ) {
              statements.push(
                db
                  .prepare(
                    "INSERT INTO trades (symbol, side, qty, price_inr, currency, total_inr, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                  )
                  .bind(
                    t.symbol.trim().toUpperCase(),
                    t.side,
                    t.qty,
                    t.priceInr,
                    typeof t.currency === "string" && t.currency.trim()
                      ? t.currency.trim()
                      : "INR",
                    t.totalInr,
                    typeof t.createdAt === "string" ? t.createdAt : now,
                  ),
              );
            }
          }
        }
        if (statements.length > 0) await db.batch(statements);
        // Carry the local total-deposited over when present (old local
        // data has none and defaults to the starting cash). Ignored on
        // a pre-migration DB where the column does not exist yet.
        if (isPosNum(p.totalDepositedInr)) {
          try {
            await db
              .prepare(
                "UPDATE paper_account SET total_deposited_inr = ? WHERE id = 1",
              )
              .bind(p.totalDepositedInr)
              .run();
          } catch {
            // column predates the 0002 migration; cash/holdings still imported
          }
        }
        imported.paper = true;
      }
    }

    // --- alerts ---
    if (Array.isArray(b.alerts)) {
      if ((await count(db, "alerts")) === 0) {
        const statements = [];
        for (const a of b.alerts as Record<string, unknown>[]) {
          if (
            typeof a?.symbol === "string" &&
            a.symbol.trim() &&
            (a.direction === "above" || a.direction === "below") &&
            isPosNum(a.targetPrice)
          ) {
            statements.push(
              db
                .prepare(
                  "INSERT INTO alerts (symbol, direction, target_price, active, created_at, triggered_at) VALUES (?, ?, ?, ?, ?, ?)",
                )
                .bind(
                  a.symbol.trim().toUpperCase(),
                  a.direction,
                  a.targetPrice,
                  a.active === false ? 0 : 1,
                  typeof a.createdAt === "string" ? a.createdAt : now,
                  typeof a.triggeredAt === "string" ? a.triggeredAt : null,
                ),
            );
          }
        }
        if (statements.length > 0) await db.batch(statements);
        imported.alerts = true;
      }
    }

    // --- layouts ---
    if (Array.isArray(b.layouts)) {
      if ((await count(db, "layouts")) === 0) {
        const statements = [];
        for (const l of b.layouts as Record<string, unknown>[]) {
          if (
            typeof l?.name === "string" &&
            l.name.trim() &&
            l.data !== undefined
          ) {
            statements.push(
              db
                .prepare(
                  "INSERT INTO layouts (name, data, created_at, updated_at) VALUES (?, ?, ?, ?)",
                )
                .bind(l.name.trim(), JSON.stringify(l.data), now, now),
            );
          }
        }
        if (statements.length > 0) await db.batch(statements);
        imported.layouts = true;
      }
    }

    return NextResponse.json({ imported });
  } catch {
    return NextResponse.json(
      { error: "database error" },
      { status: 500 },
    );
  }
}
