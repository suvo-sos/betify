/**
 * Existing markets: read the listed markets out of D1 and match a new
 * question against them, in code — not by asking the model.
 *
 * This is the fix for the morning's bug: the agent said "no matching
 * market was found" while the BTC > $100k market sat in Upcoming.
 * A token-overlap match is deterministic; the model can no longer
 * miss a market that is right there in the DB.
 *
 * SERVER ONLY (imports getDb). When the DB is unavailable (plain
 * `next dev` with no local SQLite file, or a Worker without the
 * binding) the list comes back empty with `available: false` and the
 * judge is told matching was skipped — never treated as "no match".
 */

import { getDb } from "@/lib/d1";

export interface ExistingMarketRow {
  marketId: string;
  question: string;
  status: string;
  expiresAt: number | null;
}

export interface ExistingMatch extends ExistingMarketRow {
  /** Token-overlap score, 0–1. */
  score: number;
}

/** Coins have many spellings; normalize them so BTC matches Bitcoin. */
const COIN_ALIASES: Record<string, string> = {
  btc: "bitcoin",
  eth: "ethereum",
  sol: "solana",
  doge: "dogecoin",
  xrp: "ripple",
  ada: "cardano",
  link: "chainlink",
  avax: "avalanche",
  dot: "polkadot",
  ltc: "litecoin",
};

const STOPWORDS = new Set(
  (
    "will would did does is are can could shall should the a an by on in at of to for and or with from this that it its be as per than then when what who where how " +
    // Matching stopwords: direction words, month names, years and
    // calendar fragments identify the market's shape, not its subject —
    // "above Dec 31 2026" is shared by every price market, so it must
    // not count toward a match.
    "above below over under exceeds exceed greater less higher lower more win wins won year month end " +
    "dec jan feb mar apr may jun jul aug sep oct nov " +
    "2024 2025 2026 2027 2028 2029 2030"
  ).split(" "),
);

/** "100k" -> "100000", "$100,000" -> "100000", so prices compare equal. */
function normalizeNumber(token: string): string {
  const m = token.match(/^\$?([\d,]+(?:\.\d+)?)([km])?$/);
  if (!m) return token;
  const n = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(n)) return token;
  if (m[2] === "k") return String(Math.round(n * 1_000));
  if (m[2] === "m") return String(Math.round(n * 1_000_000));
  return String(n);
}

function tokens(question: string): Set<string> {
  const out = new Set<string>();
  for (const raw of question
    .toLowerCase()
    .replace(/[^a-z0-9$%<>,. ]/g, " ")
    .split(/\s+/)) {
    if (!raw) continue;
    const t = normalizeNumber(raw.replace(/,$/, ""));
    if (STOPWORDS.has(t)) continue;
    // Day-of-month fragments ("31" in "Dec 31") are calendar noise,
    // not subject tokens. Real thresholds ($62, $1000) survive.
    if (/^\d+$/.test(t) && Number(t) >= 1 && Number(t) <= 31) continue;
    // Drop 1–2 letter fragments, except coin symbols.
    if (t.length < 3 && !(t in COIN_ALIASES)) continue;
    out.add(COIN_ALIASES[t] ?? t);
  }
  return out;
}

/**
 * Jaccard similarity: shared tokens / all tokens in either set.
 * The old overlap coefficient scored 0.67 for "BTC above $100k" vs
 * "SOL above $1000" — "above Dec 31 2026" is in every price market,
 * so two different markets looked like a match. Jaccard on subject
 * tokens only: an identical question scores 1.0, a different coin
 * scores 0, a paraphrase ("BTC cross $100k") still scores high.
 */
export function matchExistingMarkets(
  question: string,
  rows: ExistingMarketRow[],
): ExistingMatch[] {
  const q = tokens(question);
  if (q.size === 0) return [];
  const scored: ExistingMatch[] = [];
  for (const row of rows) {
    const t = tokens(row.question);
    if (t.size === 0) continue;
    let shared = 0;
    for (const tok of q) if (t.has(tok)) shared++;
    const union = new Set([...q, ...t]).size;
    const score = union === 0 ? 0 : shared / union;
    if (score >= 0.5) scored.push({ ...row, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 3);
}

/** Every listed market (upcoming + live), newest first, capped at 100. */
export async function listExistingMarkets(): Promise<{
  available: boolean;
  rows: ExistingMarketRow[];
}> {
  const db = getDb();
  if (!db) return { available: false, rows: [] };
  try {
    const res = await db
      .prepare(
        `SELECT market_id, question, status, expires_at
         FROM prediction_markets
         WHERE status IN ('upcoming', 'live')
         ORDER BY created_at DESC
         LIMIT 100`,
      )
      .all<{
        market_id: string;
        question: string;
        status: string;
        expires_at: number | null;
      }>();
    return {
      available: true,
      rows: (res.results ?? []).map((r) => ({
        marketId: r.market_id,
        question: r.question,
        status: r.status,
        expiresAt: r.expires_at,
      })),
    };
  } catch {
    return { available: false, rows: [] };
  }
}
