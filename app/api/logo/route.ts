import { NextResponse } from "next/server";

const mem = new Map<string, { at: number; buf: ArrayBuffer; type: string }>();

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const domain = (searchParams.get("domain") || "").trim().toLowerCase().replace(/^www\./, "");
  const name = (searchParams.get("name") || "").trim();
  // Domain is preferred (exact match); name is the fallback for stocks
  // that arrive without a domain (Yahoo search results). Logo.dev's
  // search accepts a free-text query, so a company name works too.
  const query = domain || name;
  if (!query) return NextResponse.json({ error: "Missing domain or name" }, { status: 400 });
  if (domain && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
    return NextResponse.json({ error: "Invalid domain" }, { status: 400 });
  }

  const key = process.env.LOGO_DEV_SECRET_KEY || process.env.LOGO_DEV_PUBLISHABLE_KEY || "";
  if (!key) return NextResponse.json({ error: "Logo service not configured" }, { status: 500 });

  const size = Math.min(Math.max(parseInt(searchParams.get("size") || "128", 10) || 128, 32), 256);
  const cacheKey = `${domain || `name:${name.toLowerCase()}`}:${size}`;
  const hit = mem.get(cacheKey);
  if (hit && Date.now() - hit.at < 7 * 24 * 60 * 60 * 1000) {
    return new Response(hit.buf, { headers: { "Content-Type": hit.type, "Cache-Control": "public, max-age=604800, stale-while-revalidate=86400" } });
  }

  try {
    let imageUrl = "";
    if (key.startsWith("sk_")) {
      const searchRes = await fetch(`https://api.logo.dev/search?q=${encodeURIComponent(query)}`, {
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
        signal: AbortSignal.timeout(8000),
      });
      if (searchRes.ok) {
        const results = (await searchRes.json().catch(() => null)) as Array<{ domain?: string; name?: string; logo_url?: string }> | null;
        if (Array.isArray(results)) {
          const exact = domain
            ? results.find((r) => (r.domain || "").toLowerCase() === domain)
            : results.find((r) => (r.name || "").toLowerCase() === name.toLowerCase());
          const pick = exact || results[0];
          const logoUrl = typeof pick?.logo_url === "string" ? pick.logo_url : "";
          if (logoUrl) {
            try {
              const u = new URL(logoUrl);
              u.searchParams.set("size", String(size));
              u.searchParams.set("format", "png");
              u.searchParams.set("fallback", "404");
              imageUrl = u.toString();
            } catch {
              imageUrl = logoUrl;
            }
          }
        }
      }
    } else {
      // img.logo.dev needs a domain; a name-only lookup can't use it.
      if (!domain) return NextResponse.json({ error: "Logo not found" }, { status: 404 });
      imageUrl = `https://img.logo.dev/${encodeURIComponent(domain)}?token=${encodeURIComponent(key)}&size=${size}&format=png&fallback=404`;
    }

    if (!imageUrl) return NextResponse.json({ error: "Logo not found" }, { status: 404 });

    const upstream = await fetch(imageUrl, {
      signal: AbortSignal.timeout(8000),
      headers: { Accept: "image/*" },
    });
    if (!upstream.ok) return NextResponse.json({ error: "Logo not found" }, { status: 404 });
    const contentType = upstream.headers.get("content-type") || "image/png";
    const buf = await upstream.arrayBuffer();
    mem.set(cacheKey, { at: Date.now(), buf, type: contentType });
    return new Response(buf, {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=604800, stale-while-revalidate=86400",
      },
    });
  } catch {
    return NextResponse.json({ error: "Logo fetch failed" }, { status: 502 });
  }
}
