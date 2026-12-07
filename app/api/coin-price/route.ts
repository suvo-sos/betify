import { NextResponse } from "next/server";
import { coinById, fetchCoinPriceAtTime } from "@/lib/coin-price";

/**
 * GET /api/coin-price?coin=<coingecko-id>&at=<unix-ms> — a coin's price
 * at a custom time, for the Resolver's price check.
 *
 * The browser Resolver calls this (like /api/resolve/search) so the
 * price lookup runs server-side: no CORS issues, no key needed
 * (CoinGecko free + Yahoo are both keyless). Returns
 * { ok: true, priceUsd, atMs, requestedMs, source, coinId, symbol }
 * or { ok: false, error } when neither source has a point close to the
 * requested time — the caller treats that as "cannot verify", never as
 * a price of 0 or a guess.
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const coinId = (params.get("coin") ?? "").trim().toLowerCase();
  const atRaw = (params.get("at") ?? "").trim();
  const atMs = Number(atRaw);
  const coin = coinId ? coinById(coinId) : null;
  if (!coin) {
    return NextResponse.json(
      { ok: false, error: "Unknown or missing coin." },
      { status: 400 },
    );
  }
  if (!Number.isFinite(atMs) || atMs <= 0) {
    return NextResponse.json(
      { ok: false, error: "Missing or invalid 'at' timestamp." },
      { status: 400 },
    );
  }
  const point = await fetchCoinPriceAtTime(coin.id, coin.symbol, atMs);
  if (!point) {
    return NextResponse.json(
      { ok: false, error: "No price available near that time." },
      { status: 502 },
    );
  }
  return NextResponse.json({ ok: true, ...point });
}
