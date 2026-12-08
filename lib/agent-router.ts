/**
 * The router: decides which tools a verification needs BEFORE any
 * model call and BEFORE any searching.
 *
 * This is pure code, not a model guess — the old loop let the model
 * search first and think later, so a price question burned ~90s of
 * web searches it never needed, and the model could simply decide
 * not to look at the DB.
 *
 * Exact rules, in order:
 *
 *   1. REJECT (0 tool calls, 0 model calls) — the question is not a
 *      market at all: under 3 words, a greeting / single word /
 *      keyboard mash, no question structure (no "?" and no auxiliary
 *      verb and no coin or event noun), or a pure opinion
 *      ("greatest of all time", "most beautiful") with no measurable
 *      outcome. Typos are read through — "Bitcon" is still Bitcoin.
 *
 *      Deliberately NOT rejected here: a question with no date in its
 *      text. The create form supplies start/end separately, so the
 *      timeframe check stays the judge's job (check #4).
 *
 *   2. PRICE — `detectPriceMarket` finds a known coin + threshold +
 *      direction. Evidence is ONLY get_price at the end time (plus the
 *      existing-markets check). No web search exists on this route:
 *      search_web / read_page are not even passed to the model.
 *
 *   3. NEWS — everything else that survived rule 1. Evidence is ONE
 *      code-built search query (subject + event + year, "Will" dropped)
 *      plus the existing-markets check. The judge may read at most a
 *      page or two after that; it may not go on a search spree.
 *
 *   The existing-markets check runs on BOTH the price and news routes,
 *   in parallel with the primary evidence call, because a duplicate
 *   market is a fact about the DB, not about the question type.
 */

import { detectPriceMarket, type PriceMarket } from "@/lib/coin-price";

export type RouteKind = "price" | "news" | "reject";

export interface RouteDecision {
  kind: RouteKind;
  /** One line for the trace UI, e.g. "Price check — no web search needed." */
  line: string;
  /** Short reason for the route, shown to the user on a fast reject. */
  reason: string;
  priceMarket?: PriceMarket;
  /** Deterministic search query, news route only. */
  searchQuery?: string;
  /** Reject route only: the 5 checks the router failed, in order. */
  failedChecks?: { id: string; reason: string }[];
}

const AUX_VERBS = /\b(will|would|did|does|do|is|are|can|could|shall|should)\b/i;
const COIN_WORDS =
  /\b(bitcoin|btc|ethereum|eth|ether|solana|sol|dogecoin|doge|xrp|ripple|cardano|ada|chainlink|link|avalanche|avax|polkadot|dot|litecoin|ltc)\b/i;
const EVENT_WORDS =
  /\b(win|wins|won|lose|launch|launches|release|releases|election|champion|championship|final|score|price|above|below|exceed|hit|reach|announce|approve|approved|ipo|merger|acquire|sign|beat|break|record|all-time|ath)\b/i;
const OPINION =
  /\b(greatest of all time|most beautiful|most handsome|best ever|should i (buy|sell|invest))\b/i;
const GREETING_OR_MASH =
  /^(hi|hello|hey|yo|lol|lmao|test|testing|asdf|qwerty|xxx+)\b/i;

function isKeyboardMash(text: string): boolean {
  const compact = text.replace(/[^a-z]/gi, "");
  if (compact.length < 4) return false;
  // One long word with no vowels and no spaces is not a question.
  if (!/\s/.test(text) && !/[aeiou]/i.test(compact) && compact.length > 8) {
    return true;
  }
  return false;
}

function allChecksFailed(reason: string): { id: string; reason: string }[] {
  return [
    { id: "timing", reason },
    { id: "yes-no", reason },
    { id: "real", reason },
    { id: "timeframe", reason },
    { id: "objective", reason },
  ];
}

/** One code-built search query: subject + event + year, "Will" dropped. */
export function buildSearchQuery(question: string, endAtMs: number): string {
  let q = question
    .replace(/^(will|would|did|does|is|are|can|could)\s+/i, "")
    .replace(/\?/g, "")
    .trim();
  if (!/\b(19|20)\d{2}\b/.test(q)) {
    q += ` ${new Date(endAtMs).getUTCFullYear()}`;
  }
  return q.slice(0, 200);
}

export function routeVerification(
  question: string,
  criteria: string,
  endAtMs: number,
): RouteDecision {
  const text = `${question} ${criteria}`.trim();
  const words = text.split(/\s+/).filter(Boolean);

  const reject = (reason: string): RouteDecision => ({
    kind: "reject",
    line: `Rejected without searching — ${reason}`,
    reason,
    failedChecks: allChecksFailed(reason),
  });

  if (text.length < 4 || words.length < 3) {
    return reject("it is too short to be a market question.");
  }
  if (GREETING_OR_MASH.test(text) || isKeyboardMash(text)) {
    return reject("it is not a market question.");
  }
  if (OPINION.test(text)) {
    return reject("it asks for an opinion, not a measurable outcome.");
  }
  // No question structure at all: no "?", no auxiliary verb, no coin
  // and no event noun. Read through typos — judge the meaning.
  if (
    !text.includes("?") &&
    !AUX_VERBS.test(text) &&
    !COIN_WORDS.test(text) &&
    !EVENT_WORDS.test(text)
  ) {
    return reject("it is not a question with a YES/NO outcome.");
  }

  const priceMarket = detectPriceMarket(question, criteria);
  if (priceMarket) {
    return {
      kind: "price",
      line: `Price check — ${priceMarket.symbol} ${priceMarket.direction} $${priceMarket.thresholdUsd.toLocaleString("en-US")}. No web search needed.`,
      reason: `Price market: ${priceMarket.symbol} ${priceMarket.direction} $${priceMarket.thresholdUsd.toLocaleString("en-US")}.`,
      priceMarket,
    };
  }

  return {
    kind: "news",
    line: "News check — searching the web once for evidence this event is real.",
    reason: "Event market: needs web evidence.",
    searchQuery: buildSearchQuery(question, endAtMs),
  };
}
