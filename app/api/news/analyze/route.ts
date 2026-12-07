import { NextResponse } from "next/server";
import { KILO_BASE_URL, isKiloModel, stripKiloPrefix } from "@/lib/ai-providers";

type NewsIn = { title: string; link: string; publisher?: string; publishedAt?: number | null };

// News previews are written with this fixed prompt (the old News
// Analyst agent in lib/ai-agents.ts is gone — the assistant there is
// prediction-only now, so this route keeps its own prompt).
const NEWS_SYSTEM_PROMPT =
  "You are a news summarizer. Summarize only what is provided: 1-2 factual sentences per item, note the publisher and date. Never invent facts beyond the articles provided. If the news is thin or unclear, say so. When asked to return JSON, return only valid JSON with no markdown fences.";

export async function POST(req: Request) {

  let body: { symbol?: string; items?: NewsIn[] } = {};
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }); }

  // The model is fixed server-side (env override or the free default).
  const model = process.env.OPENROUTER_MODEL || "openrouter/free";
  // Same provider routing as /api/ai: "kilo/..." ids go to Kilo Gateway.
  // Keys come from Worker secrets only.
  const kilo = isKiloModel(model);
  const apiKey = kilo ? process.env.KILO_API_KEY : process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      {
        error: kilo
          ? "Missing KILO_API_KEY Worker secret."
          : "Missing OPENROUTER_API_KEY",
      },
      { status: 500 },
    );
  }

  const symbol = (body.symbol || "").trim().toUpperCase();
  const items = Array.isArray(body.items) ? body.items.slice(0, 40) : [];
  if (!symbol || items.length === 0) return NextResponse.json({ error: "symbol and items are required" }, { status: 400 });

  const prompt = `You are analyzing stock news for ${symbol}. For each news item, produce a short 1-2 sentence preview and keep its metadata. Return ONLY valid JSON (no markdown) in this exact shape:
{"items":[{"title":string,"link":string,"publisher":string,"publishedAt":number|null,"preview":string}]}
Use the same link and publishedAt values from input when present. publishedAt should be milliseconds since epoch or null. Keep previews factual and concise.

News items:
${JSON.stringify(items.map((n) => ({ title: n.title, link: n.link, publisher: n.publisher || "", publishedAt: n.publishedAt ?? null })))}`;

  try {
    const upstream = await fetch(`${kilo ? KILO_BASE_URL : "https://openrouter.ai/api/v1"}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...(kilo
          ? {}
          : {
              "HTTP-Referer": process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
              "X-Title": "Stock Canvas",
            }),
      },
      body: JSON.stringify({
        model: kilo ? stripKiloPrefix(model) : model,
        temperature: 0.2,
        messages: [
          { role: "system", content: NEWS_SYSTEM_PROMPT },
          { role: "user", content: prompt },
        ],
      }),
    });

    const data = await upstream.json().catch(() => null);
    if (!upstream.ok) {
      const msg = (data as any)?.error?.message || `AI request failed (${upstream.status})`;
      return NextResponse.json({ error: msg }, { status: upstream.status });
    }
    const content = (data as any)?.choices?.[0]?.message?.content ?? "";
    const text = String(content).replace(/```json\n?|```/g, "").trim();
    let parsed: any = null;
    try { parsed = JSON.parse(text); } catch {
      const m = text.match(/\{[\s\S]*\}/);
      if (m) try { parsed = JSON.parse(m[0]); } catch {}
    }
    const out = Array.isArray(parsed?.items) ? parsed.items : [];
    const normalized = out.map((n: any, i: number) => {
      const src = items[i] || items.find((x) => x.link === n?.link) || items[0];
      return {
        title: typeof n?.title === "string" ? n.title : src.title,
        link: typeof n?.link === "string" ? n.link : src.link,
        publisher: typeof n?.publisher === "string" ? n.publisher : (src.publisher || ""),
        publishedAt: typeof n?.publishedAt === "number" ? n.publishedAt : (src.publishedAt ?? null),
        preview: typeof n?.preview === "string" ? n.preview : "",
      };
    }).filter((n: any) => n.title && n.link);
    return NextResponse.json({ items: normalized });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Analyze failed";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
