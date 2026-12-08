// Web search for the AI chat, across Firecrawl, Exa and context.dev.
// Each provider is used only when its key is set as a Worker secret:
// FIRECRAWL_API_KEY, EXA_API_KEY, CONTEXT_DEV_API_KEY.
// Providers run in parallel, results are merged and deduped by URL.
// A provider that fails or times out is skipped, never fatal.

export type SearchProvider = "firecrawl" | "exa" | "context";

export type WebSearchResult = {
  title: string;
  url: string;
  snippet: string;
  source: SearchProvider;
  publishedAt?: string | null;
};

export function configuredProviders(env: Record<string, string | undefined>): SearchProvider[] {
  const out: SearchProvider[] = [];
  if (env.FIRECRAWL_API_KEY) out.push("firecrawl");
  if (env.EXA_API_KEY) out.push("exa");
  if (env.CONTEXT_DEV_API_KEY) out.push("context");
  return out;
}

function withTimeout(ms: number): { signal: AbortSignal; clear: () => void } {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return { signal: c.signal, clear: () => clearTimeout(t) };
}

function text(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function pick(obj: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = text(obj[k]);
    if (v) return v;
  }
  return "";
}

async function firecrawl(query: string, limit: number, key: string): Promise<WebSearchResult[]> {
  const { signal, clear } = withTimeout(8000);
  try {
    const res = await fetch("https://api.firecrawl.dev/v2/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ query, limit }),
      signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { data?: unknown[] };
    const items = Array.isArray(data.data) ? data.data : [];
    return items
      .map((it) => {
        const o = it as Record<string, unknown>;
        return {
          title: pick(o, ["title"]),
          url: pick(o, ["url"]),
          snippet: pick(o, ["description", "markdown"]),
          source: "firecrawl" as SearchProvider,
        };
      })
      .filter((r) => r.url && r.title);
  } catch {
    return [];
  } finally {
    clear();
  }
}

async function exa(query: string, limit: number, key: string): Promise<WebSearchResult[]> {
  const { signal, clear } = withTimeout(8000);
  try {
    const res = await fetch("https://api.exa.ai/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": key },
      body: JSON.stringify({
        query,
        numResults: limit,
        type: "auto",
        contents: { text: { maxCharacters: 800 } },
      }),
      signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { results?: unknown[] };
    const items = Array.isArray(data.results) ? data.results : [];
    return items
      .map((it) => {
        const o = it as Record<string, unknown>;
        const highlights = Array.isArray(o.highlights) ? (o.highlights as string[]).join(" ") : "";
        return {
          title: pick(o, ["title"]),
          url: pick(o, ["url"]),
          snippet: pick(o, ["text"]) || highlights,
          source: "exa" as SearchProvider,
          publishedAt: text(o.publishedDate) || null,
        };
      })
      .filter((r) => r.url && r.title);
  } catch {
    return [];
  } finally {
    clear();
  }
}

async function contextDev(query: string, limit: number, key: string): Promise<WebSearchResult[]> {
  const { signal, clear } = withTimeout(8000);
  try {
    const res = await fetch("https://api.context.dev/v1/web/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ query, numResults: limit }),
      signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { results?: unknown[] };
    const items = Array.isArray(data.results) ? data.results : [];
    return items
      .map((it) => {
        const o = it as Record<string, unknown>;
        return {
          title: pick(o, ["title"]),
          url: pick(o, ["url"]),
          snippet: pick(o, ["description"]),
          source: "context" as SearchProvider,
        };
      })
      .filter((r) => r.url && r.title);
  } catch {
    return [];
  } finally {
    clear();
  }
}

function normalizeUrl(u: string): string {
  try {
    const parsed = new URL(u);
    return (parsed.hostname.replace(/^www\./, "") + parsed.pathname.replace(/\/$/, "")).toLowerCase();
  } catch {
    return u.toLowerCase().replace(/\/$/, "");
  }
}

export async function searchWeb(
  query: string,
  env: Record<string, string | undefined>,
  opts?: { perProvider?: number; maxResults?: number; providers?: SearchProvider[] },
): Promise<WebSearchResult[]> {
  const perProvider = opts?.perProvider ?? 5;
  const maxResults = opts?.maxResults ?? 8;
  const all = configuredProviders(env);
  const providers = opts?.providers?.length
    ? all.filter((p) => opts.providers!.includes(p))
    : all;
  if (providers.length === 0 || !query.trim()) return [];

  const settled = await Promise.all(
    providers.map((p) =>
      p === "firecrawl"
        ? firecrawl(query, perProvider, env.FIRECRAWL_API_KEY!)
        : p === "exa"
          ? exa(query, perProvider, env.EXA_API_KEY!)
          : contextDev(query, perProvider, env.CONTEXT_DEV_API_KEY!),
    ),
  );

  // Round-robin merge so no single provider dominates, dedupe by URL.
  // Each list has its own index: a round that adds nothing at one index
  // must not stop the merge — a later index may still hold fresh items.
  const seen = new Set<string>();
  const merged: WebSearchResult[] = [];
  const lists = settled.filter((l) => l.length > 0);
  const idx = lists.map(() => 0);
  while (merged.length < maxResults) {
    let added = false;
    for (let li = 0; li < lists.length; li++) {
      const list = lists[li];
      // Skip already-seen URLs within this list until a fresh one appears.
      while (idx[li] < list.length && seen.has(normalizeUrl(list[idx[li]].url))) {
        idx[li] += 1;
      }
      if (idx[li] >= list.length) continue;
      const item = list[idx[li]];
      idx[li] += 1;
      seen.add(normalizeUrl(item.url));
      merged.push(item);
      added = true;
      if (merged.length >= maxResults) break;
    }
    if (!added) break;
  }
  return merged;
}

export function formatSearchContext(results: WebSearchResult[]): string {
  if (results.length === 0) return "";
  const lines = results.map((r, i) => {
    const date = r.publishedAt ? ` (${r.publishedAt.slice(0, 10)})` : "";
    const snippet = r.snippet ? ` — ${r.snippet.slice(0, 400)}` : "";
    return `[${i + 1}] ${r.title}${date}${snippet}\n    Source: ${r.url}`;
  });
  return (
    "Live web search results (from Firecrawl, Exa and context.dev). Use them to answer with current information, and cite the source URLs in your reply.\n" +
    lines.join("\n")
  );
}
