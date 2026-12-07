import { NextResponse } from "next/server";

/**
 * POST /api/kilo — same-origin proxy for the Kilo Gateway chat endpoint.
 *
 * Why this exists: the agents in `lib/verifier-agent.ts`, `resolver.ts`,
 * `gatekeeper.ts` and `belief-agent.ts` run in the browser, and the
 * gateway at https://ai-gateway.kilo.ai does NOT answer the CORS
 * preflight with `access-control-allow-origin`, so a direct `fetch`
 * from the page is killed by the browser (`net::ERR_FAILED`, "blocked
 * by CORS policy") no matter what the gateway would have answered.
 * Routing the call through this route keeps it server-to-server, which
 * has no CORS, and lets the request carry the `KILO_API_KEY` Worker
 * secret instead of going out anonymous.
 *
 * The body is forwarded untouched (model, messages, temperature,
 * max_tokens) and the upstream status is preserved so callers keep
 * their 429 / non-ok handling. 503 when the upstream is unreachable.
 */

const KILO_URL = "https://ai-gateway.kilo.ai/api/v1/chat/completions";

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Bad JSON body." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Expected a JSON object." }, { status: 400 });
  }
  const model = (body as { model?: unknown }).model;
  if (typeof model !== "string" || !model.trim()) {
    return NextResponse.json({ error: "Missing model." }, { status: 400 });
  }

  const key = process.env.KILO_API_KEY?.trim();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  // With the Worker secret set the call is authenticated (higher rate
  // limit); without it the gateway still serves the anonymous free
  // router, exactly like the old browser call did.
  if (key) headers.Authorization = `Bearer ${key}`;

  const payload = JSON.stringify(body);
  async function send(h: Record<string, string>): Promise<Response> {
    return fetch(KILO_URL, { method: "POST", headers: h, body: payload });
  }

  let res: Response;
  try {
    res = await send(headers);
    // A rejected key must not take the anonymous free router down with
    // it: retry once without Authorization when the key is refused.
    if (key && (res.status === 401 || res.status === 403)) {
      res = await send({ "Content-Type": "application/json" });
    }
  } catch (e) {
    return NextResponse.json(
      {
        error:
          "Could not reach the Kilo Gateway: " +
          (e instanceof Error ? e.message : String(e)),
      },
      { status: 503 },
    );
  }

  const text = await res.text();
  return new NextResponse(text, {
    status: res.status,
    headers: {
      "Content-Type": res.headers.get("content-type") ?? "application/json",
      "Cache-Control": "no-store",
    },
  });
}
