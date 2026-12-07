import { NextResponse } from "next/server";

/**
 * POST /api/resolve/search — Firecrawl web search for the Resolver AI.
 *
 * Body: { query: string, domain?: string }.
 * The Firecrawl key is a Worker secret (FIRECRAWL_API_KEY) — it never
 * reaches the browser; this route is the only place it is used for
 * resolution. One domain per call: Firecrawl returns nothing for 2+
 * includeDomains, and includeDomains + excludeDomains together is a
 * 400, so callers send a single credible domain (cnn.com, nytimes.com
 * or reuters.com) per request.
 *
 * Returns { results: [{ title, url, snippet }] }.
 * 503 when the key is not set on the Worker; 502 when Firecrawl fails.
 */

function withTimeout(ms: number): { signal: AbortSignal; clear: () => void } {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return { signal: c.signal, clear: () => clearTimeout(t) };
}

function text(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export async function POST(req: Request) {
  const key = process.env.FIRECRAWL_API_KEY;
  if (!key) {
    return NextResponse.json(
      { error: "Firecrawl is not configured on this worker." },
      { status: 503 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Bad JSON body." }, { status: 400 });
  }
  const { query, domain } = body as { query?: unknown; domain?: unknown };
  if (typeof query !== "string" || !query.trim()) {
    return NextResponse.json({ error: "Missing query." }, { status: 400 });
  }

  const searchBody: Record<string, unknown> = {
    query: query.trim(),
    limit: 5,
    sources: ["web"],
  };
  if (typeof domain === "string" && domain.trim()) {
    searchBody.includeDomains = [domain.trim()];
  }

  const { signal, clear } = withTimeout(10_000);
  try {
    const res = await fetch("https://api.firecrawl.dev/v2/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(searchBody),
      signal,
    });
    if (!res.ok) {
      return NextResponse.json(
        { error: `Firecrawl search failed (${res.status}).` },
        { status: 502 }
      );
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
        const o = it as Record<string, unknown>;
        return {
          title: text(o.title),
          url: text(o.url),
          snippet: text(o.description) || text(o.markdown),
        };
      })
      .filter((r) => r.url && r.title);
    return NextResponse.json({ results });
  } catch {
    return NextResponse.json({ error: "Search timed out." }, { status: 502 });
  } finally {
    clear();
  }
}
