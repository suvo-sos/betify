/**
 * Tools for the agent engine (app/api/agent/route.ts).
 *
 * SERVER ONLY. This module is imported by the route handler and never
 * by a client component: the Firecrawl key is read from the environment
 * here, and the browser must never send that key.
 *
 * These are the tools the model chooses between, the thing the old
 * verifier/resolver pipelines never had. Each one is narrow and does
 * exactly one job, because a tool that does four things gets misused:
 *
 *   search_web    find pages (no hardcoded outlet list, geo + freshness aware)
 *   read_page     read a page as markdown, so the model judges real text
 *   get_time      the real clock against the market's start and end
 *   get_price     a coin's verified price at a timestamp
 *   submit_verdict the terminal tool: the loop stops when it is called
 */

import { jsonSchema, tool } from "ai";
import { fetchCoinPriceAtTime, priceCoins } from "@/lib/coin-price";
import {
  listExistingMarkets,
  matchExistingMarkets,
} from "@/lib/existing-markets";

const FIRECRAWL_SEARCH_URL = "https://api.firecrawl.dev/v2/search";
const FIRECRAWL_SCRAPE_URL = "https://api.firecrawl.dev/v2/scrape";

/** Firecrawl's freshness filter is a `tbs` value, not a friendly word. */
const FRESHNESS_TBS: Record<string, string> = {
  hour: "qdr:h",
  day: "qdr:d",
  week: "qdr:w",
  month: "qdr:m",
  year: "qdr:y",
};

export type SearchHit = {
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string;
};

function withTimeout(ms: number): { signal: AbortSignal; clear: () => void } {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return { signal: c.signal, clear: () => clearTimeout(t) };
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/**
 * One Firecrawl search. Deliberately NOT locked to a domain: the old
 * pipeline searched cnn.com/nytimes.com/reuters.com/bbc.com and got
 * the wrong tournament back for an India cricket market. A domain is
 * only passed when the model explicitly wants one (`site`).
 */
async function firecrawlSearch(
  key: string,
  args: {
    query: string;
    country?: string;
    freshness?: string;
    site?: string;
    limit?: number;
  },
): Promise<{ results: SearchHit[]; error?: string }> {
  const { signal, clear } = withTimeout(15_000);
  try {
    const body: Record<string, unknown> = {
      query: args.query,
      limit: args.limit ?? 6,
      sources: ["web"],
    };
    if (args.country) body.country = args.country.toUpperCase().slice(0, 2);
    if (args.freshness && FRESHNESS_TBS[args.freshness]) {
      body.tbs = FRESHNESS_TBS[args.freshness];
    }
    if (args.site) body.includeDomains = [args.site];

    const res = await fetch(FIRECRAWL_SEARCH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      return {
        results: [],
        error:
          res.status === 429
            ? "Search is rate-limited right now (429)."
            : `Search failed (${res.status}).`,
      };
    }
    const data = (await res.json()) as {
      data?: { web?: unknown[] } | unknown[];
    };
    const items = Array.isArray(data.data)
      ? data.data
      : Array.isArray(data.data?.web)
        ? data.data.web
        : [];
    const results = items
      .map((it) => {
        const o = (it ?? {}) as Record<string, unknown>;
        const meta = (o.metadata ?? {}) as Record<string, unknown>;
        return {
          title: str(o.title) || str(meta.title),
          url: str(o.url) || str(meta.sourceURL) || str(meta.url),
          snippet: str(o.description) || str(o.snippet),
          publishedAt: str(meta.publishedTime) || undefined,
        };
      })
      .filter((r) => r.url && r.title);
    return { results };
  } catch {
    return { results: [], error: "Search timed out." };
  } finally {
    clear();
  }
}

/** Read a page as markdown. This is the step the old pipeline skipped. */
async function firecrawlScrape(
  key: string,
  url: string,
): Promise<{
  url: string;
  title: string;
  markdown: string;
  truncated: boolean;
  error?: string;
}> {
  const { signal, clear } = withTimeout(25_000);
  const MAX = 8000;
  try {
    const res = await fetch(FIRECRAWL_SCRAPE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        url,
        formats: [{ type: "markdown" }],
        onlyMainContent: true,
        timeout: 20000,
      }),
      signal,
    });
    if (!res.ok) {
      return {
        url,
        title: "",
        markdown: "",
        truncated: false,
        error:
          res.status === 429
            ? "Page read is rate-limited right now (429)."
            : `Could not read the page (${res.status}).`,
      };
    }
    const data = (await res.json()) as {
      data?: { markdown?: unknown; metadata?: Record<string, unknown> };
    };
    const md = str(data.data?.markdown);
    if (!md) {
      return {
        url,
        title: "",
        markdown: "",
        truncated: false,
        error: "The page returned no readable text.",
      };
    }
    return {
      url,
      title: str(data.data?.metadata?.title),
      markdown: md.length > MAX ? md.slice(0, MAX) : md,
      truncated: md.length > MAX,
    };
  } catch {
    return {
      url,
      title: "",
      markdown: "",
      truncated: false,
      error: "Reading the page timed out.",
    };
  } finally {
    clear();
  }
}

/**
 * Keyless fallback when no Firecrawl key is set (local dev, or any env
 * without the secret): the Wikipedia search API needs no key and is
 * an official JSON API, not a scrape. It covers what the 'real'
 * check needs — is this event/tournament/election a real, defined
 * thing — for most news questions. (DuckDuckGo's lite endpoint was
 * tried first and is unusable here: it serves a bot-check page to
 * datacenter IPs.) Firecrawl is always preferred when its key exists.
 */
async function wikipediaSearch(
  query: string,
): Promise<{ results: SearchHit[]; error?: string }> {
  const { signal, clear } = withTimeout(12_000);
  try {
    const res = await fetch(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=6&format=json&formatversion=2`,
      {
        signal,
        headers: { "User-Agent": "Betify-verify-agent/1.0" },
      },
    );
    if (!res.ok) {
      return { results: [], error: `Search failed (${res.status}).` };
    }
    const data = (await res.json()) as {
      query?: {
        search?: Array<{ title: string; snippet: string; pageid: number }>;
      };
    };
    const results = (data.query?.search ?? []).map((it) => ({
      title: it.title,
      url: `https://en.wikipedia.org/?curid=${it.pageid}`,
      snippet: String(it.snippet ?? "").replace(/<[^>]*>/g, ""),
    }));
    if (results.length === 0) {
      return { results: [], error: "Search returned no usable results." };
    }
    return { results };
  } catch {
    return { results: [], error: "Search timed out." };
  } finally {
    clear();
  }
}

/**
 * Build the tool set for one request. `endAtMs` is the market's end
 * time, used by get_time so the model reads the clock instead of
 * guessing what "now" is. `question` is the market being verified —
 * the get_existing_markets tool matches it against the DB.
 *
 * One dedup cache per request: the router gathers evidence with the
 * same execute functions the judge loop calls, so a tool the router
 * already ran is never paid for twice in one verification.
 */
export function createAgentTools(opts: {
  firecrawlKey?: string;
  endAtMs?: number;
  startAtMs?: number;
  question?: string;
}) {
  const key = opts.firecrawlKey?.trim();
  const cache = new Map<string, unknown>();

  async function cached<T>(cacheKey: string, fn: () => Promise<T>): Promise<T> {
    if (cache.has(cacheKey)) return cache.get(cacheKey) as T;
    const out = await fn();
    cache.set(cacheKey, out);
    return out;
  }

  const searchWeb = tool({
    description:
      "Search the web for pages about an event. Use it first, and use it AGAIN with a different query when the results are about a different event, a different edition/year, or a different subject than the market asks about. Do not lock to one outlet unless the market names it.",
    inputSchema: jsonSchema<{
      query: string;
      country?: string;
      freshness?: "hour" | "day" | "week" | "month" | "year";
      site?: string;
    }>({
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "What to search for. Write it like a search query, not like the raw market question: drop 'Will', keep the subject, the event and the year.",
        },
        country: {
          type: "string",
          description:
            "Two-letter country code for regional results, e.g. IN for India, US, GB. Use the country the event happens in.",
        },
        freshness: {
          type: "string",
          enum: ["hour", "day", "week", "month", "year"],
          description:
            "Only results from this recent window. Use it when the answer must be current (results, final scores, announcements).",
        },
        site: {
          type: "string",
          description:
            "Restrict to one domain, e.g. icc-cricket.com. Only when the market names that source.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    }),
    execute: async ({ query, country, freshness, site }) => {
      return cached(
        `search:${JSON.stringify({ query, country, freshness, site })}`,
        async () => {
          if (key) {
            const out = await firecrawlSearch(key, {
              query,
              country,
              freshness,
              site,
              limit: 6,
            });
            return out.error
              ? { results: [], error: out.error }
              : {
                  results: out.results.map((r) => ({
                    title: r.title,
                    url: r.url,
                    snippet: r.snippet.slice(0, 500),
                    ...(r.publishedAt ? { publishedAt: r.publishedAt } : {}),
                  })),
                };
          }
          // No Firecrawl key: keyless Wikipedia fallback, so the news
          // route still works on local dev and keyless deploys.
          const out = await wikipediaSearch(query);
          return out.error
            ? { results: [], error: out.error }
            : {
                results: out.results.map((r) => ({
                  title: r.title,
                  url: r.url,
                  snippet: r.snippet.slice(0, 500),
                  ...(r.publishedAt ? { publishedAt: r.publishedAt } : {}),
                })),
              };
        },
      );
    },
  });

  const readPage = tool({
    description:
      "Read one page as plain markdown. Use this on the most promising search results before judging anything: a headline is not evidence, the article text is. Read at least one page that could actually state the outcome.",
    inputSchema: jsonSchema<{ url: string }>({
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Absolute page URL from search_web results.",
        },
      },
      required: ["url"],
      additionalProperties: false,
    }),
    execute: async ({ url }) => {
      if (!key) {
        return { url, error: "Reading pages is not configured." };
      }
      if (!/^https?:\/\//i.test(url)) {
        return { url, error: "That is not an absolute http(s) URL." };
      }
      return cached(`page:${url}`, async () => {
        const out = await firecrawlScrape(key, url);
        return out.error
          ? { url, error: out.error }
          : {
              url: out.url,
              title: out.title,
              markdown: out.markdown,
              truncated: out.truncated,
            };
      });
    },
  });

  const getTime = tool({
    description:
      "The real current time, plus the market's start and end times. Use it to check the timing and to know how much time is left. Never assume what 'now' is.",
    inputSchema: jsonSchema<{ reason?: string }>({
      type: "object",
      properties: {
        reason: {
          type: "string",
          description: "Short note on why you need the clock (optional).",
        },
      },
      additionalProperties: false,
    }),
    execute: async () => {
      const nowMs = Date.now();
      const endAtMs = opts.endAtMs;
      const startAtMs = opts.startAtMs;
      return {
        nowUtc: new Date(nowMs).toUTCString(),
        nowMs,
        startUtc: startAtMs ? new Date(startAtMs).toUTCString() : null,
        endUtc: endAtMs ? new Date(endAtMs).toUTCString() : null,
        minutesUntilEnd:
          typeof endAtMs === "number"
            ? Math.round((endAtMs - nowMs) / 60000)
            : null,
        durationMinutes:
          typeof endAtMs === "number" && typeof startAtMs === "number"
            ? Math.round((endAtMs - startAtMs) / 60000)
            : null,
      };
    },
  });

  const getPrice = tool({
    description:
      "The verified USD price of a coin at a timestamp (CoinGecko first, Yahoo fallback). For verification the router already fetched the current price — only call this if you need a different timestamp; for a market that already ended, use the market's end time.",
    inputSchema: jsonSchema<{ coin: string; atMs?: number }>({
      type: "object",
      properties: {
        coin: {
          type: "string",
          description: `Coin id or symbol. One of: ${priceCoins()
            .map((c) => `${c.id} (${c.symbol})`)
            .join(", ")}.`,
        },
        atMs: {
          type: "number",
          description:
            "Unix milliseconds of the price point. Omit to use the market's end time.",
        },
      },
      required: ["coin"],
      additionalProperties: false,
    }),
    execute: async ({ coin, atMs }) => {
      const wanted = coin.trim().toLowerCase();
      const match =
        priceCoins().find((c) => c.id === wanted) ??
        priceCoins().find((c) => c.symbol.toLowerCase() === wanted);
      if (!match) {
        return { coin, error: `Unknown coin "${coin}".` };
      }
      const at = typeof atMs === "number" && atMs > 0 ? atMs : opts.endAtMs;
      if (typeof at !== "number" || at <= 0) {
        return { coin: match.id, error: "No timestamp and no market end time." };
      }
      return cached(`price:${match.id}:${at}`, async () => {
        const point = await fetchCoinPriceAtTime(match.id, match.symbol, at);
        if (!point) {
          return {
            coin: match.id,
            error: "No price point available near that time.",
          };
        }
        return {
          coin: point.coinId,
          symbol: point.symbol,
          priceUsd: point.priceUsd,
          atUtc: new Date(point.atMs).toUTCString(),
          requestedUtc: new Date(point.requestedMs).toUTCString(),
          source: point.source,
        };
      });
    },
  });

  const getExistingMarkets = tool({
    description:
      "Markets already listed in the app (upcoming + live) that match this question, scored by token overlap. Call it before judging: if a market already covers this question, say so in the verdict reason instead of claiming no market exists.",
    inputSchema: jsonSchema<Record<string, never>>({
      type: "object",
      properties: {},
      additionalProperties: false,
    }),
    execute: async () => {
      return cached("existing-markets", async () => {
        const { available, rows } = await listExistingMarkets();
        if (!available) {
          return {
            available: false,
            matches: [],
            note: "Market database unavailable, matching skipped.",
          };
        }
        const matches = (opts.question ?? "").trim()
          ? matchExistingMarkets((opts.question as string).trim(), rows)
          : [];
        return {
          available: true,
          total: rows.length,
          matches: matches.map((m) => ({
            marketId: m.marketId,
            question: m.question,
            status: m.status,
            endsUtc: m.expiresAt ? new Date(m.expiresAt).toUTCString() : null,
            score: Math.round(m.score * 100) / 100,
          })),
        };
      });
    },
  });

  return {
    search_web: searchWeb,
    read_page: readPage,
    get_time: getTime,
    get_price: getPrice,
    get_existing_markets: getExistingMarkets,
  };
}
