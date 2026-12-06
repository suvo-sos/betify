import { NextResponse } from "next/server";
import { getQuoteSummary } from "@/lib/yahoo-server";

function cleanName(name: string) {
  return name
    .replace(/\b(Inc\.?|Corp\.?|Corporation|Ltd\.?|Limited|PLC|Group|Holdings?|Company|Co\.?|S\.A\.?|A\/S|N\.V\.?|AG|SE)\b/gi, " ")
    .replace(/[^A-Za-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function fromClearbit(name: string): Promise<string | null> {
  const q = cleanName(name);
  if (!q) return null;
  try {
    const res = await fetch(`https://autocomplete.clearbit.com/v1/companies/suggest?query=${encodeURIComponent(q)}`, {
      signal: AbortSignal.timeout(6000),
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Array<{ name?: string; domain?: string }>;
    if (!Array.isArray(data) || data.length === 0) return null;
    const domain = typeof data[0]?.domain === "string" ? data[0].domain.trim().toLowerCase() : "";
    return domain || null;
  } catch {
    return null;
  }
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const symbol = (searchParams.get("symbol") || "").trim().toUpperCase();
  const name = (searchParams.get("name") || "").trim();
  if (!symbol && !name) return NextResponse.json({ error: "Missing symbol or name" }, { status: 400 });

  // Try Yahoo profile website first
  if (symbol) {
    try {
      const summary = await getQuoteSummary(symbol);
      const p = (summary as any)?.assetProfile || (summary as any)?.summaryProfile || {};
      const website = typeof p?.website === "string" ? p.website.trim() : "";
      if (website) {
        try {
          const u = new URL(website.startsWith("http") ? website : `https://${website}`);
          const host = u.hostname.replace(/^www\./, "").toLowerCase();
          if (host) return NextResponse.json({ domain: host, source: "yahoo" }, { headers: { "Cache-Control": "public, max-age=86400" } });
        } catch {}
      }
    } catch {}
  }

  if (name) {
    const domain = await fromClearbit(name);
    if (domain) return NextResponse.json({ domain, source: "clearbit" }, { headers: { "Cache-Control": "public, max-age=86400" } });
  }

  return NextResponse.json({ domain: "", source: "none" }, { headers: { "Cache-Control": "public, max-age=3600" } });
}
