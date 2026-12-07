import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

interface ImageRow {
  market_id: string;
  image_url: string | null;
}

/**
 * GET /api/markets/images?pdas=<pda1,pda2,...> — cover images for
 * live on-chain markets. The live list is driven by the chain, not
 * D1, so there is no existing merge of D1 data onto live markets —
 * this is the small lookup that does it: the client sends the PDAs
 * it is displaying (max 50) and gets back only the ones that have
 * an image in D1 (status='live'). The Open flip already rewrites a
 * market's synthetic id to its real PDA, so the match works right
 * after opening. Returns { images: { [pda]: imageUrl } } — a market
 * with no image is simply absent (the card falls back to the coin
 * logo).
 */
export async function GET(req: Request) {
  const raw = new URL(req.url).searchParams.get("pdas")?.trim() || "";
  const pdas = raw
    .split(",")
    .map((p) => p.trim())
    .filter((p) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(p))
    .slice(0, 50);
  if (pdas.length === 0) {
    return NextResponse.json({ ok: false, error: "Missing pdas" }, { status: 400 });
  }
  const db = getDb();
  if (!db) {
    return NextResponse.json({ ok: false, error: "DB unavailable" }, { status: 503 });
  }
  try {
    const placeholders = pdas.map(() => "?").join(",");
    const res = await db
      .prepare(
        `SELECT market_id, image_url
         FROM prediction_markets
         WHERE status = 'live' AND image_url IS NOT NULL
           AND market_id IN (${placeholders})`,
      )
      .bind(...pdas)
      .all<ImageRow>();
    const images: Record<string, string> = {};
    for (const r of res.results ?? []) {
      if (r.image_url) images[r.market_id] = r.image_url;
    }
    return NextResponse.json({ images });
  } catch (err) {
    console.error("market images lookup failed", err);
    return NextResponse.json({ ok: false, error: "Lookup failed" }, { status: 500 });
  }
}
