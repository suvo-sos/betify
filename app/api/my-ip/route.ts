import { NextResponse } from "next/server";

/**
 * Returns the IP address Cloudflare sees for this request, plus the
 * location Cloudflare geolocates it to (city / region / country).
 * Open this on each device to check what the location gate sees.
 * This route is always open, even when the lock is on.
 */
export async function GET(req: Request) {
  const headers = req.headers;
  const ip =
    headers.get("cf-connecting-ip") ||
    (headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
    "";
  const cf = (req as unknown as { cf?: { city?: string; region?: string; country?: string } }).cf;
  return NextResponse.json({
    ip,
    city: cf?.city || null,
    region: cf?.region || null,
    country: cf?.country || null,
  });
}
