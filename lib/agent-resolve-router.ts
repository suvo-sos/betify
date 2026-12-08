/**
 * The resolve router: decides which tools a resolution needs BEFORE
 * any model call and BEFORE any searching.
 *
 * This is pure code, not a model guess — the old resolver let the
 * model search first and think later, so every ended market burned
 * five sequential domain-locked searches (CNN / NYT / Reuters / BBC /
 * CoinDesk or Bloomberg) it often did not need, and a price market
 * still waited on headlines to decide what a price point already
 * proves.
 *
 * Exact rules, in order:
 *
 *   1. REJECT (0 tool calls, 0 model calls) — the market has not
 *      ended yet. There is nothing to declare. The caller should not
 *      record this as a cancellation; the market stays unresolved.
 *
 *   2. PRICE — `detectPriceMarket` finds a known coin + threshold +
 *      direction. Evidence is ONLY get_price at the end time. No web
 *      search exists on this route: search_web / read_page are not
 *      even passed to the model. The price IS the verdict.
 *
 *   3. NEWS — everything else that has ended. Evidence is ONE
 *      code-built search query (subject + event + year, "Will"
 *      dropped) plus the outcome as of the end time. The judge may
 *      read at most a page or two after that; it may not go on a
 *      search spree.
 */

import { detectPriceMarket, type PriceMarket } from "@/lib/coin-price";
import { buildSearchQuery } from "@/lib/agent-router";

export type ResolveRouteKind = "price" | "news" | "reject";

export interface ResolveRouteDecision {
  kind: ResolveRouteKind;
  /** One line for the trace UI, e.g. "Price check — BTC above $100,000 at the end time." */
  line: string;
  /** Short reason for the route, shown to the user on a fast reject. */
  reason: string;
  priceMarket?: PriceMarket;
  /** Deterministic search query, news route only. */
  searchQuery?: string;
  /** Reject route only: the 5 checks the router failed, in order. */
  failedChecks?: { id: string; reason: string }[];
}

function allChecksFailed(reason: string): { id: string; reason: string }[] {
  return [
    { id: "ended", reason },
    { id: "evidence", reason },
    { id: "clear", reason },
    { id: "as-of-end", reason },
    { id: "justified", reason },
  ];
}

export function routeResolution(
  question: string,
  criteria: string,
  endAtMs: number,
  nowMs: number = Date.now(),
): ResolveRouteDecision {
  // Rule 1 — the market has not ended yet. Nothing to declare, and
  // no model call is spent finding that out.
  if (nowMs <= endAtMs) {
    const reason = "the market has not ended yet.";
    return {
      kind: "reject",
      line: `Not ended — ${reason}`,
      reason,
      failedChecks: allChecksFailed(reason),
    };
  }

  // Rule 2 — a price market is decided by the verified end-time
  // price alone. No web search exists on this route.
  const priceMarket = detectPriceMarket(question, criteria);
  if (priceMarket) {
    return {
      kind: "price",
      line: `Price check — ${priceMarket.symbol} ${priceMarket.direction} $${priceMarket.thresholdUsd.toLocaleString("en-US")} at the end time. No web search needed.`,
      reason: `Price market: ${priceMarket.symbol} ${priceMarket.direction} $${priceMarket.thresholdUsd.toLocaleString("en-US")} at the end time.`,
      priceMarket,
    };
  }

  // Rule 3 — a news market needs one web search for the outcome.
  return {
    kind: "news",
    line: "News check — searching the web once for the outcome as of the end time.",
    reason: "Event market: needs web evidence.",
    searchQuery: buildSearchQuery(question, endAtMs),
  };
}
