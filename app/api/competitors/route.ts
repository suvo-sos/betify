import { NextResponse } from "next/server";
import { getCompetitors } from "@/lib/yahoo-server";
import { stockBySymbol } from "@/lib/stocks";

type CompetitorOut = {
  symbol: string;
  name: string;
  exchange: string;
  market: string;
  currency: string;
  domain: string;
};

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
      if (title || snippet) snippets.push(`${title}: ${snippet}`.slice(0, 280));
    }
    if (snippets.length === 0) {
      // fallback: grab any result snippets
      const re2 = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/[^>]+>/g;
      let m2: RegExpExecArray | null;
      while ((m2 = re2.exec(html)) && snippets.length < 8) {
        const s = m2[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        if (s) snippets.push(s.slice(0, 280));
      }
    }
    return snippets;
  } catch {
    return [];
  }
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const symbol = (searchParams.get("symbol") || "").trim().toUpperCase();
  const nameParam = (searchParams.get("name") || "").trim();
  if (!symbol) return NextResponse.json({ error: "Missing symbol" }, { status: 400 });
  if (!/^[A-Z0-9.^=\-]{1,20}$/.test(symbol)) return NextResponse.json({ error: "Invalid symbol" }, { status: 400 });
  const limit = Math.min(Math.max(parseInt(searchParams.get("limit") || "10", 10) || 10, 1), 10);

  const stock = stockBySymbol(symbol);
  const companyName = nameParam || stock?.name || symbol;
  const market = stock?.market || "";
  const exchange = stock?.exchange || "";
  const sector = stock?.sector || "";

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    const fallback = await getCompetitors(symbol, limit);
    if (!fallback) return NextResponse.json({ error: "Competitors unavailable", items: [] }, { status: 502 });
    return NextResponse.json({ symbol, count: fallback.length, items: fallback, source: "fallback" });
  }

  try {
    const [snippets, yahooFallback] = await Promise.all([
      webSearch(`${companyName} ${symbol} direct competitors publicly traded stocks`),
      getCompetitors(symbol, limit),
    ]);

    const hintLines = (yahooFallback ?? []).map((s) => `- ${s.symbol} (${s.name}, ${s.exchange})`).join("\n");
    const webContext = snippets.length ? snippets.map((s, i) => `${i + 1}. ${s}`).join("\n") : "No web snippets available.";

    const prompt = `Identify the top ${limit} direct publicly traded competitors of ${companyName} (${symbol}${exchange ? `, ${exchange}` : ""}${market ? `, ${market}` : ""}${sector ? `, sector: ${sector}` : ""}).

A competitor is a company that sells the same products or services to the same customers. Match by BUSINESS, not by name or country.

Hard rules — violating any of these makes the answer wrong:
- NEVER list a company just because it shares a parent group or brand name with ${companyName} (e.g. for Tata Motors, Tata Steel and Tata Power are NOT competitors — they make steel and power, not cars).
- NEVER list a company just because it is a large company in the same country (e.g. Infosys, State Bank of India are NOT competitors of Tata Motors).
- NEVER copy the Yahoo/market hints below blindly: they are "people also viewed" suggestions, not business competitors, and are often the wrong industry. Use them only if the company genuinely sells the same products.
- Prefer companies in the same sector (${sector || "same industry as " + companyName}). For a car maker, list other car makers (Maruti Suzuki, Mahindra, Kia, Honda, Tesla, BYD). For a bank, list other banks. For a software company, list other software companies.

Use the web search snippets and hints below, plus your own knowledge of the industry.

Web search snippets:
${webContext}

Yahoo/market hints (unreliable — "people also viewed", often wrong industry):
${hintLines || "- none"}

Return ONLY valid JSON in this exact shape:
{"items":[{"symbol":"TICKER","name":"Company Name","exchange":"Exchange","market":"New York|Hong Kong|China|India|Other","currency":"USD|HKD|CNY|INR|...","domain":"example.com"}]}
Rules:
- Max ${limit} items.
- No duplicates, do not include ${symbol}.
- Use real ticker symbols.
- If unsure about domain, use "".
- market must be one of: New York, Hong Kong, China, India, Index, Other.`;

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
      const msg = (data as any)?.error?.message || `OpenRouter request failed (${upstream.status})`;
      if (yahooFallback && yahooFallback.length > 0) {
        return NextResponse.json({ symbol, count: yahooFallback.length, items: yahooFallback, source: "fallback", warning: msg });
      }
      return NextResponse.json({ error: msg, items: [] }, { status: upstream.status });
    }

    const content = (data as any)?.choices?.[0]?.message?.content ?? "";
    const text = String(content).replace(/```json\n?|```/g, "").trim();
    let parsed: any = null;
    try { parsed = JSON.parse(text); } catch {
      const m = text.match(/\{[\s\S]*\}/);
      if (m) try { parsed = JSON.parse(m[0]); } catch {}
    }
    const rawItems = Array.isArray(parsed?.items) ? parsed.items : [];
    const seen = new Set<string>();
    const items: CompetitorOut[] = [];
    for (const r of rawItems) {
      const sym = typeof r?.symbol === "string" ? r.symbol.trim().toUpperCase() : "";
      if (!sym || sym === symbol || seen.has(sym)) continue;
      seen.add(sym);
      items.push({
        symbol: sym,
        name: typeof r?.name === "string" && r.name.trim() ? r.name.trim() : sym,
        exchange: typeof r?.exchange === "string" && r.exchange.trim() ? r.exchange.trim() : "—",
        market: ["New York", "Hong Kong", "China", "India", "Index", "Other"].includes(r?.market) ? r.market : "Other",
        currency: typeof r?.currency === "string" && r.currency.trim() ? r.currency.trim() : "USD",
        domain: typeof r?.domain === "string" ? r.domain.trim() : "",
      });
      if (items.length >= limit) break;
    }

    if (items.length === 0 && yahooFallback && yahooFallback.length > 0) {
      return NextResponse.json({ symbol, count: yahooFallback.length, items: yahooFallback, source: "fallback" });
    }

    return NextResponse.json(
      { symbol, count: items.length, items, source: "ai-web" },
      { headers: { "Cache-Control": "public, max-age=300" } },
    );
  } catch (err) {
    const fallback = await getCompetitors(symbol, limit);
    if (fallback && fallback.length > 0) {
      return NextResponse.json({ symbol, count: fallback.length, items: fallback, source: "fallback" });
    }
    const msg = err instanceof Error ? err.message : "Competitors unavailable";
    return NextResponse.json({ error: msg, items: [] }, { status: 500 });
  }
}
