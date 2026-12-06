import { NextResponse } from "next/server";
import { getQuoteSummary } from "@/lib/yahoo-server";
import { stockBySymbol } from "@/lib/stocks";

async function webSearch(query: string): Promise<string[]> {
  try {
    const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const html = await res.text();
    const snippets: string[] = [];
    const re = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) && snippets.length < 8) {
      const title = m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      const snippet = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      if (title || snippet) snippets.push(`${title}: ${snippet}`.slice(0, 300));
    }
    if (snippets.length === 0) {
      const re2 = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/[^>]+>/g;
      let m2: RegExpExecArray | null;
      while ((m2 = re2.exec(html)) && snippets.length < 8) {
        const s = m2[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        if (s) snippets.push(s.slice(0, 300));
      }
    }
    return snippets;
  } catch {
    return [];
  }
}

function pickYahooSummary(summary: any): string {
  const p = summary?.assetProfile || summary?.summaryProfile || {};
  const desc = typeof p?.longBusinessSummary === "string" ? p.longBusinessSummary.trim() : "";
  return desc;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const symbol = (searchParams.get("symbol") || "").trim().toUpperCase();
  const nameParam = (searchParams.get("name") || "").trim();
  if (!symbol) return NextResponse.json({ error: "Missing symbol" }, { status: 400 });
  if (!/^[A-Z0-9.^=\-]{1,20}$/.test(symbol)) return NextResponse.json({ error: "Invalid symbol" }, { status: 400 });

  const stock = stockBySymbol(symbol);
  const companyName = nameParam || stock?.name || symbol;

  const apiKey = process.env.OPENROUTER_API_KEY;
  try {
    const [snippets, yahooSummary] = await Promise.all([
      webSearch(`${companyName} ${symbol} company what does it do products services`),
      getQuoteSummary(symbol).catch(() => null),
    ]);
    const yahooDesc = pickYahooSummary(yahooSummary);

    if (!apiKey) {
      if (yahooDesc) {
        return NextResponse.json({
          symbol,
          description: yahooDesc.slice(0, 500),
          products: [],
          note: "",
          source: "yahoo",
        });
      }
      return NextResponse.json({ error: "Company info unavailable", description: "", products: [], note: "" }, { status: 502 });
    }

    const webContext = snippets.length ? snippets.map((s, i) => `${i + 1}. ${s}`).join("\n") : "No web snippets available.";
    const prompt = `Write a short company info card for ${companyName} (${symbol}).

Use these sources:
Yahoo profile summary: ${yahooDesc ? yahooDesc.slice(0, 1200) : "Unavailable"}
Web search snippets:
${webContext}

Return ONLY valid JSON in this exact shape:
{"description":"Simple 1-2 sentence explanation of what the company does, in plain words.","products":[{"name":"Product/Service 1","query":"Wikipedia or search query for this product"}],"note":"One short extra note like market/segment/known for (optional, can be empty string)."}

Rules:
- description: simple, factual, non-promotional, max ~220 chars.
- products: 3 to 8 key products/services. Each has short name and a good search/Wikipedia query.
- note: short, optional.
- Do not make up live stock numbers.`;

    const upstream = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
        "X-Title": "Stock Canvas",
      },
      body: JSON.stringify({
        model: process.env.OPENROUTER_MODEL || "openrouter/free",
        temperature: 0.2,
        messages: [
          { role: "system", content: "Return only valid JSON. No markdown fences." },
          { role: "user", content: prompt },
        ],
      }),
      signal: AbortSignal.timeout(20000),
    });

    const data = await upstream.json().catch(() => null);
    if (!upstream.ok) {
      if (yahooDesc) {
        return NextResponse.json({ symbol, description: yahooDesc.slice(0, 500), products: [], note: "", source: "yahoo" });
      }
      const msg = (data as any)?.error?.message || `OpenRouter request failed (${upstream.status})`;
      return NextResponse.json({ error: msg, description: "", products: [], note: "" }, { status: upstream.status });
    }

    const content = (data as any)?.choices?.[0]?.message?.content ?? "";
    const text = String(content).replace(/```json\n?|```/g, "").trim();
    let parsed: any = null;
    try { parsed = JSON.parse(text); } catch {
      const m = text.match(/\{[\s\S]*\}/);
      if (m) try { parsed = JSON.parse(m[0]); } catch {}
    }
    const description = typeof parsed?.description === "string" && parsed.description.trim() ? parsed.description.trim() : (yahooDesc.slice(0, 500) || "");
    const rawProducts = Array.isArray(parsed?.products) ? parsed.products.slice(0, 8) : [];
    const baseProducts = rawProducts.map((p: any) => {
      if (typeof p === "string") return { name: p.trim(), query: p.trim(), image: "" };
      const name = typeof p?.name === "string" ? p.name.trim() : "";
      const query = typeof p?.query === "string" && p.query.trim() ? p.query.trim() : name;
      return { name, query, image: "" };
    }).filter((p: any) => p.name);

    async function wikiImage(name: string, query: string): Promise<string> {
      const trySummary = async (title: string) => {
        const r = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`, { signal: AbortSignal.timeout(5000) });
        if (!r.ok) return "";
        const j = await r.json().catch(() => null) as any;
        return typeof j?.thumbnail?.source === "string" ? j.thumbnail.source : "";
      };
      const trySearch = async (q: string) => {
        const sr = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&format=json&origin=*&srlimit=1`, { signal: AbortSignal.timeout(5000) });
        if (!sr.ok) return "";
        const sj = await sr.json().catch(() => null) as any;
        const title = sj?.query?.search?.[0]?.title;
        return typeof title === "string" && title ? trySummary(title) : "";
      };
      const tryCommons = async (q: string) => {
        const cr = await fetch(`https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q)}&gsrlimit=1&gsrnamespace=6&prop=imageinfo&iiprop=url&iiurlwidth=320&format=json&origin=*`, { signal: AbortSignal.timeout(5000) });
        if (!cr.ok) return "";
        const cj = await cr.json().catch(() => null) as any;
        const pages = cj?.query?.pages ? Object.values(cj.query.pages) : [];
        const thumb = (pages[0] as any)?.imageinfo?.[0]?.thumburl;
        return typeof thumb === "string" ? thumb : "";
      };

      const candidates = Array.from(new Set([name, query, `${name} product`, query.split(" ").slice(0, 3).join(" ")].map((s) => (s || "").trim()).filter(Boolean)));
      for (const c of candidates) {
        try { const img = await trySummary(c); if (img) return img; } catch {}
      }
      for (const c of candidates) {
        try { const img = await trySearch(c); if (img) return img; } catch {}
      }
      for (const c of candidates) {
        try { const img = await tryCommons(c); if (img) return img; } catch {}
      }
      return "";
    }

    const products = await Promise.all(baseProducts.map(async (p: any) => {
      try {
        const image = await wikiImage(p.name || p.query, p.query || p.name);
        return { name: p.name, query: p.query, image };
      } catch {
        return { name: p.name, query: p.query, image: "" };
      }
    }));

    const note = typeof parsed?.note === "string" ? parsed.note.trim() : "";
    if (!description && products.length === 0) {
      return NextResponse.json({ error: "Company info unavailable", description: "", products: [], note: "" }, { status: 502 });
    }
    return NextResponse.json(
      { symbol, description, products, note, source: "ai-web" },
      { headers: { "Cache-Control": "public, max-age=300" } },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Company info unavailable";
    return NextResponse.json({ error: msg, description: "", products: [], note: "" }, { status: 500 });
  }
}
