import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * PIN-only gate for the Stock site (Next 16 `proxy`, formerly middleware).
 *
 * No IP allowlist, no location check — anyone can load the page, but
 * nothing works until the 5-digit PIN is entered once. `/api/my-ip` and
 * `/api/auth` are always open. A valid auth cookie (stock-auth, set by
 * /api/auth after the correct PIN) allows everything. Without it, page
 * and asset routes load so the PIN popup can render, but every /api/*
 * data route returns 401.
 */

function authed(request: NextRequest): boolean {
  const token = process.env.SITE_AUTH_TOKEN || "";
  // No token configured (e.g. public Tiger Trade demo worker) → gate off.
  if (!token) return true;
  return request.cookies.get("stock-auth")?.value === token;
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname === "/api/my-ip" || pathname === "/api/auth") return NextResponse.next();
  if (authed(request)) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return new NextResponse(null, { status: 401 });
  }
  return NextResponse.next();
}
