import { NextResponse } from "next/server";

const COOKIE = "stock-auth";
const ONE_YEAR = 60 * 60 * 24 * 365;

function authed(req: Request): boolean {
  const token = process.env.SITE_AUTH_TOKEN || "";
  if (!token) return false;
  const cookie = req.headers.get("cookie") || "";
  return cookie.split(";").some((part) => part.trim() === `${COOKIE}=${token}`);
}

/** GET /api/auth — { authed } so the client knows whether to show the PIN popup. */
export async function GET(req: Request) {
  return NextResponse.json({ authed: authed(req) });
}

/**
 * POST /api/auth { pin } — checks the 5-digit PIN against the SITE_PIN
 * Worker secret. On success sets the HttpOnly stock-auth cookie (1 year),
 * so the PIN is entered once per device. On failure returns 401 and
 * reveals nothing about the PIN.
 */
export async function POST(req: Request) {
  const pin = process.env.SITE_PIN || "";
  let body: { pin?: string } = {};
  try {
    body = (await req.json()) as { pin?: string };
  } catch {
    body = {};
  }
  if (!pin || body.pin !== pin) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  const token = process.env.SITE_AUTH_TOKEN || "";
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: ONE_YEAR,
  });
  return res;
}
