import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

interface TradeRow {
  id: number;
  symbol: string;
  side: string;
  qty: number;
  price_inr: number;
  currency: string;
  total_inr: number;
  created_at: string;
}

export async function GET() {
  const db = getDb();
  if (!db) {
    return NextResponse.json(
      { error: "database unavailable" },
      { status: 503 },
    );
  }
  try {
    const res = await db
      .prepare(
        "SELECT id, symbol, side, qty, price_inr, currency, total_inr, created_at " +
          "FROM trades ORDER BY id DESC LIMIT 200",
      )
      .all<TradeRow>();
    const trades = (res.results ?? []).map((t) => ({
      id: t.id,
      symbol: t.symbol,
      side: t.side,
      qty: t.qty,
      priceInr: t.price_inr,
      currency: t.currency,
      totalInr: t.total_inr,
      createdAt: t.created_at,
    }));
    return NextResponse.json({ trades });
  } catch {
    return NextResponse.json(
      { error: "database error" },
      { status: 500 },
    );
  }
}
