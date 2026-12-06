import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";
import { getKnowledgeData } from "@/lib/agent-knowledge";

// The agent's knowledge directory as structured JSON — the same live
// workspace snapshot the agent gets in its system prompt (canvas, chart,
// saved stocks, paper trading), for the sidebar's "What the agent knows"
// panel. Behind the PIN gate like every other /api/* route (proxy.ts).
export async function GET() {
  const db = getDb();
  if (!db) {
    return NextResponse.json({ error: "database unavailable" }, { status: 503 });
  }
  const data = await getKnowledgeData(db);
  if (!data) {
    return NextResponse.json({ error: "database unavailable" }, { status: 503 });
  }
  return NextResponse.json(data);
}
