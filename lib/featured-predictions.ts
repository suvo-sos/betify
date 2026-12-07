/**
 * Featured predictions — REAL events from real America/Europe news,
 * researched Dec 7, 2026. Each one is a single clear YES/NO question a
 * credible source (CNN / NYT / Reuters / official announcements) can
 * verify, with a real end time. Questions are <= 64 chars (the pm-AMM
 * on-chain name limit) so they pass the gatekeeper and create cleanly.
 *
 * These are NOT on-chain markets yet — they are the curated list. Tapping
 * "Create market" on one opens the normal create flow (gatekeeper -> SOL
 * check -> send.createMarket -> D1 record) with the question and the
 * duration pre-filled from `endsAt`. That keeps every market real: it only
 * exists once someone actually creates it on-chain.
 *
 * End times are set AFTER the event resolves, so the resolver has something
 * to check. All times UTC (ISO strings).
 */

export interface FeaturedPrediction {
  /** The YES/NO question (<= 64 chars). */
  question: string;
  /** When the market should end (ISO UTC) — after the event resolves. */
  endsAt: string;
  /** Short label shown in the UI. */
  category: "USA" | "Europe" | "Sports" | "Economy";
  /** One-line note on where the outcome will be reported. */
  source: string;
}

export const FEATURED_PREDICTIONS: FeaturedPrediction[] = [
  {
    question: "Will the Fed raise interest rates on Dec 9, 2026?",
    endsAt: "2026-12-09T20:00:00Z",
    category: "Economy",
    source: "Fed decision announced Dec 9, 2pm ET — federalreserve.gov",
  },
  {
    question: "Will US CPI inflation rise in November 2026?",
    endsAt: "2026-12-10T15:00:00Z",
    category: "Economy",
    source: "US CPI report released Dec 10, 8:30am ET — bls.gov",
  },
  {
    question: "Will Tyson Fury beat Anthony Joshua on Dec 11?",
    endsAt: "2026-12-12T02:00:00Z",
    category: "Sports",
    source: "Fury vs Joshua, Dec 11, Cardiff — heavyweight bout",
  },
  {
    question: "Will Charles Oliveira beat Diego Lopes at UFC 335?",
    endsAt: "2026-12-13T06:00:00Z",
    category: "Sports",
    source: "UFC 335, Dec 12, Las Vegas — main event result",
  },
  {
    question: "Will the Bank of England cut interest rates on Dec 17?",
    endsAt: "2026-12-17T14:00:00Z",
    category: "Economy",
    source: "Bank of England decision, Dec 17 — bankofengland.co.uk",
  },
  {
    question: "Will TIME name a politician Person of the Year 2026?",
    endsAt: "2026-12-15T00:00:00Z",
    category: "USA",
    source: "TIME Person of the Year announced mid-December",
  },
  {
    question: "Will Serbia's presidential election go to a second round?",
    endsAt: "2026-12-28T12:00:00Z",
    category: "Europe",
    source: "Serbia presidential election first round, Dec 27",
  },
  {
    question: "Will the World Chess Championship be decided by Dec 31?",
    endsAt: "2027-01-01T00:00:00Z",
    category: "Sports",
    source: "World Chess Championship final, through Dec 31",
  },
  {
    question: "Will Super Bowl LXI be decided by 7 points or fewer?",
    endsAt: "2027-02-15T06:00:00Z",
    category: "Sports",
    source: "Super Bowl LXI, Feb 14, SoFi Stadium, Los Angeles",
  },
];

/** Only predictions whose end time is still in the future. */
export function upcomingFeatured(nowMs: number = Date.now()): FeaturedPrediction[] {
  return FEATURED_PREDICTIONS.filter((p) => Date.parse(p.endsAt) > nowMs);
}
