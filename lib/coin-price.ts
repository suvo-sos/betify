/**
 * Coin price at a custom time — the Resolver's price tool.
 *
 * When a market is about a coin price ("Will Bitcoin be above $100,000
 * by Dec 31?"), the Resolver must check the ACTUAL price at the
 * market's end time — not today's price, not a news headline's price.
 * This fetches the price at any Unix timestamp:
 *   Primary: CoinGecko free API (no key) — /coins/{id}/market_chart/range
 *   returns [timestamp_ms, price_usd] pairs; we take the point closest
 *   to the requested time.
 *   Fallback: Yahoo Finance chart API — {SYMBOL}-USD with period1/period2
 *   around the target time, closest close.
 * A point is only accepted if it is within 2 hours of the requested
 * time; otherwise the price is treated as unavailable (never guessed).
 *
 * Used by the server route /api/coin-price (the browser Resolver calls
 * it) — the scheduled agent-cron mirrors this logic inline, because a
 * Worker cannot import from the app.
 */

export interface CoinPricePoint {
  coinId: string;
  symbol: string;
  priceUsd: number;
  /** Timestamp (ms) of the actual price point returned. */
  atMs: number;
  /** Timestamp (ms) that was requested. */
  requestedMs: number;
  source: "coingecko" | "yahoo";
}

/** A market whose outcome is decided by a coin price vs a threshold. */
export interface PriceMarket {
  coinId: string;
  symbol: string;
  thresholdUsd: number;
  direction: "above" | "below";
}

const COINS: { id: string; symbol: string; names: string[] }[] = [
  { id: "bitcoin", symbol: "BTC", names: ["bitcoin", "btc"] },
  { id: "ethereum", symbol: "ETH", names: ["ethereum", "eth", "ether"] },
  { id: "solana", symbol: "SOL", names: ["solana", "sol"] },
  { id: "dogecoin", symbol: "DOGE", names: ["dogecoin", "doge"] },
  { id: "xrp", symbol: "XRP", names: ["xrp", "ripple"] },
  { id: "cardano", symbol: "ADA", names: ["cardano", "ada"] },
  { id: "chainlink", symbol: "LINK", names: ["chainlink", "link"] },
  { id: "avalanche-2", symbol: "AVAX", names: ["avalanche", "avax"] },
  { id: "polkadot", symbol: "DOT", names: ["polkadot", "dot"] },
  { id: "litecoin", symbol: "LTC", names: ["litecoin", "ltc"] },
];

export function coinById(id: string): { id: string; symbol: string } | null {
  const found = COINS.find((c) => c.id === id.toLowerCase());
  return found ? { id: found.id, symbol: found.symbol } : null;
}

/** Every coin the price tool knows, so callers do not duplicate the list. */
export function priceCoins(): { id: string; symbol: string }[] {
  return COINS.map(({ id, symbol }) => ({ id, symbol }));
}

/** A price point is only trusted if it is close to the requested time. */
const MAX_POINT_AGE_MS = 2 * 60 * 60 * 1000;

function withTimeout(ms: number): { signal: AbortSignal; clear: () => void } {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return { signal: c.signal, clear: () => clearTimeout(t) };
}

/**
 * Detect a price-based market from the question + criteria. Finds a
 * known coin, a price threshold ($100,000 / $62 / 48197.73) and a
 * direction (above/over/> vs below/under/<). Returns null when the
 * market is not about a coin price — then the price check is skipped,
 * never failed.
 */
export function detectPriceMarket(
  question: string,
  criteria?: string,
): PriceMarket | null {
  const text = `${question} ${criteria ?? ""}`;
  const lower = text.toLowerCase();
  const coin = COINS.find((c) =>
    c.names.some((n) => new RegExp(`\\b${n}\\b`, "i").test(lower)),
  );
  if (!coin) return null;
  // Threshold: a $ amount first ("$100,000", "$62"), then a bare number
  // next to a direction word. The $ form wins — dates ("Dec 31, 2026")
  // must never be mistaken for a price.
  const dollar = text.match(/\$\s*(\d[\d,]*\.?\d*)/);
  let threshold: number | null = null;
  if (dollar) {
    threshold = Number(dollar[1].replace(/,/g, ""));
  } else {
    const bare = lower.match(
      /(?:above|over|below|under|exceeds?|greater than|less than)\s*\$?\s*(\d[\d,]*\.?\d*)/,
    );
    if (bare) threshold = Number(bare[1].replace(/,/g, ""));
  }
  if (threshold === null || !Number.isFinite(threshold) || threshold <= 0) {
    return null;
  }
  // Direction: "above" wins over "below" when both appear (the question
  // is usually "above $X" / "below $X"); also honour > and <.
  const isAbove =
    /\b(above|over|exceeds?|greater than|higher than|more than)\b/i.test(lower) ||
    />/.test(text);
  const isBelow =
    /\b(below|under|less than|lower than)\b/i.test(lower) || /</.test(text);
  if (!isAbove && !isBelow) return null;
  return {
    coinId: coin.id,
    symbol: coin.symbol,
    thresholdUsd: threshold,
    direction: isAbove ? "above" : "below",
  };
}

/** The price-derived outcome for a price market: YES/NO from the price. */
export function priceVerdict(
  price: CoinPricePoint,
  market: PriceMarket,
): "yes" | "no" {
  const ok =
    market.direction === "above"
      ? price.priceUsd > market.thresholdUsd
      : price.priceUsd < market.thresholdUsd;
  return ok ? "yes" : "no";
}

async function coingeckoPriceAt(
  coinId: string,
  symbol: string,
  atMs: number,
): Promise<CoinPricePoint | null> {
  const from = Math.floor((atMs - 3600_000) / 1000);
  const to = Math.floor((atMs + 3600_000) / 1000);
  const { signal, clear } = withTimeout(15_000);
  try {
    const res = await fetch(
      `https://api.coingecko.com/api/v3/coins/${encodeURIComponent(coinId)}/market_chart/range?vs_currency=usd&from=${from}&to=${to}`,
      { signal },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { prices?: unknown };
    const prices = Array.isArray(data.prices) ? data.prices : [];
    let best: { t: number; p: number } | null = null;
    for (const pt of prices) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const t = Number(pt[0]);
      const p = Number(pt[1]);
      if (!Number.isFinite(t) || !Number.isFinite(p) || p <= 0) continue;
      if (!best || Math.abs(t - atMs) < Math.abs(best.t - atMs)) {
        best = { t, p };
      }
    }
    if (!best || Math.abs(best.t - atMs) > MAX_POINT_AGE_MS) return null;
    return {
      coinId,
      symbol,
      priceUsd: best.p,
      atMs: best.t,
      requestedMs: atMs,
      source: "coingecko",
    };
  } catch {
    return null;
  } finally {
    clear();
  }
}

async function yahooPriceAt(
  coinId: string,
  symbol: string,
  atMs: number,
): Promise<CoinPricePoint | null> {
  const from = Math.floor((atMs - 3600_000) / 1000);
  const to = Math.floor((atMs + 3600_000) / 1000);
  const { signal, clear } = withTimeout(15_000);
  try {
    const res = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}-USD?period1=${from}&period2=${to}&interval=15m&includePrePost=false`,
      { signal, headers: { "User-Agent": "Mozilla/5.0" } },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: { quote?: Array<{ close?: (number | null)[] }> };
        }>;
      };
    };
    const result = data.chart?.result?.[0];
    const stamps = result?.timestamp ?? [];
    const closes = result?.indicators?.quote?.[0]?.close ?? [];
    let best: { t: number; p: number } | null = null;
    for (let i = 0; i < stamps.length; i++) {
      const t = stamps[i] * 1000;
      const p = closes[i];
      if (typeof p !== "number" || !Number.isFinite(p) || p <= 0) continue;
      if (!best || Math.abs(t - atMs) < Math.abs(best.t - atMs)) {
        best = { t, p };
      }
    }
    if (!best || Math.abs(best.t - atMs) > MAX_POINT_AGE_MS) return null;
    return {
      coinId,
      symbol,
      priceUsd: best.p,
      atMs: best.t,
      requestedMs: atMs,
      source: "yahoo",
    };
  } catch {
    return null;
  } finally {
    clear();
  }
}

/**
 * Fetch a coin's price at a custom time. CoinGecko first, Yahoo as the
 * fallback. Returns null when neither source has a point close enough
 * to the requested time — the caller must treat that as "cannot
 * verify", never as a price of 0 or a guess.
 */
export async function fetchCoinPriceAtTime(
  coinId: string,
  symbol: string,
  atMs: number,
): Promise<CoinPricePoint | null> {
  const fromGecko = await coingeckoPriceAt(coinId, symbol, atMs);
  if (fromGecko) return fromGecko;
  return yahooPriceAt(coinId, symbol, atMs);
}
