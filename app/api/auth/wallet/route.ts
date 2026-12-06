import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

/**
 * POST /api/auth/wallet { walletAddress, walletName } — records a wallet
 * login in D1 (table wallet_logins). Upserts: first connect creates the
 * row, later connects bump last_seen + login_count. Used by /login when
 * a wallet connects. Returns { ok: true }.
 */
export async function POST(req: Request) {
  let body: { walletAddress?: string; walletName?: string } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    body = {};
  }
  const address = (body.walletAddress || "").trim();
  if (!address) {
    return NextResponse.json({ ok: false, error: "Missing walletAddress" }, { status: 400 });
  }
  const name = (body.walletName || "").trim() || null;
  const now = Date.now();
  const db = getDb();
  if (!db) {
    return NextResponse.json({ ok: false, error: "DB unavailable" }, { status: 503 });
  }
  try {
    await db
      .prepare(
        `INSERT INTO wallet_logins (wallet_address, wallet_name, first_seen, last_seen, login_count)
         VALUES (?, ?, ?, ?, 1)
         ON CONFLICT(wallet_address) DO UPDATE SET
           wallet_name = excluded.wallet_name,
           last_seen = excluded.last_seen,
           login_count = wallet_logins.login_count + 1`
      )
      .bind(address, name, now, now)
      .run();
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("wallet login record failed", err);
    return NextResponse.json({ ok: false, error: "Record failed" }, { status: 500 });
  }
}
