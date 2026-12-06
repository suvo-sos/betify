import type { D1Database } from "@/lib/d1";

// The agent's knowledge directory: the user's live Stock workspace, read
// from D1 (the same store the app syncs to). The AI route injects a
// compact snapshot of this into every system prompt, so the agent always
// knows the canvas, the chart, the saved stocks and the paper trading
// account without spending a tool call. The tools in lib/ai-tools.ts
// read the same source on demand for fresh detail.

const STARTING_CASH_INR = 100000;

type AppStateRow = { key: string; value: string };

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function inr(n: number): string {
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

async function readState(db: D1Database, key: string): Promise<string | null> {
  try {
    const row = await db
      .prepare("SELECT value FROM app_state WHERE key = ?")
      .bind(key)
      .first<{ value: string }>();
    return row?.value ?? null;
  } catch {
    return null;
  }
}

type PlacedCard = { stock?: { symbol?: string; name?: string } };
type SavedStock = { symbol?: string; name?: string };

export async function getCanvas(db: D1Database | null): Promise<string> {
  if (!db) return "Canvas: unavailable (no database).";
  const placed = parseJson<PlacedCard[]>(await readState(db, "stock-canvas-placed"), []);
  const stocks = placed
    .map((c) => c.stock)
    .filter((s): s is { symbol: string; name?: string } => !!s?.symbol);
  if (stocks.length === 0) return "Canvas: empty — no stocks placed yet.";
  return `Canvas (${stocks.length} stock${stocks.length === 1 ? "" : "s"}): ${stocks
    .map((s) => `${s.symbol}${s.name ? ` (${s.name})` : ""}`)
    .join(", ")}.`;
}

export async function getChartState(db: D1Database | null): Promise<string> {
  if (!db) return "Chart: unavailable (no database).";
  const state = parseJson<{ view?: string; chartSymbol?: string; chartTf?: string }>(
    await readState(db, "stock-app-state"),
    {},
  );
  const view = state.view || "canvas";
  const symbol = state.chartSymbol || "—";
  const tf = state.chartTf || "1D";
  return `Current view: ${view}. Chart: ${symbol}, timeframe ${tf}.`;
}

export async function getSavedStocks(db: D1Database | null): Promise<string> {
  if (!db) return "Saved stocks: unavailable (no database).";
  const saved = parseJson<SavedStock[]>(await readState(db, "saved-stocks"), []);
  const stocks = saved.filter((s): s is { symbol: string; name?: string } => !!s?.symbol);
  if (stocks.length === 0) return "Saved stocks: none yet.";
  return `Saved stocks (${stocks.length}): ${stocks
    .map((s) => `${s.symbol}${s.name ? ` (${s.name})` : ""}`)
    .join(", ")}.`;
}

export async function getPaperAccount(db: D1Database | null): Promise<string> {
  if (!db) return "Paper trading: unavailable (no database).";
  try {
    const account = await db
      .prepare("SELECT cash_inr, total_deposited_inr FROM paper_account WHERE id = 1")
      .first<{ cash_inr: number; total_deposited_inr: number | null }>();
    const cash = account?.cash_inr ?? STARTING_CASH_INR;
    const deposited =
      typeof account?.total_deposited_inr === "number" ? account.total_deposited_inr : STARTING_CASH_INR;
    const holdings = await db
      .prepare("SELECT symbol, qty, avg_price_inr FROM holdings ORDER BY symbol")
      .all<{ symbol: string; qty: number; avg_price_inr: number }>();
    const trades = await db
      .prepare(
        "SELECT symbol, side, qty, price_inr, total_inr, created_at FROM trades ORDER BY id DESC LIMIT 8",
      )
      .all<{ symbol: string; side: string; qty: number; price_inr: number; total_inr: number; created_at: string }>();

    const holdingRows = holdings.results ?? [];
    const tradeRows = trades.results ?? [];
    const lines = [
      `Paper trading account: cash ${inr(cash)}, total deposited ${inr(deposited)}.`,
    ];
    if (holdingRows.length === 0) {
      lines.push("Holdings: none — all cash.");
    } else {
      lines.push(
        `Holdings (${holdingRows.length}): ${holdingRows
          .map((h) => `${h.symbol} ${h.qty} @ ${inr(h.avg_price_inr)}`)
          .join(", ")}.`,
      );
    }
    if (tradeRows.length > 0) {
      lines.push(
        `Recent trades: ${tradeRows
          .map((t) => `${t.side} ${t.qty} ${t.symbol} @ ${inr(t.price_inr)} (${t.created_at})`)
          .join("; ")}.`,
      );
    } else {
      lines.push("No trades yet.");
    }
    return lines.join("\n");
  } catch {
    return "Paper trading: unavailable (database error).";
  }
}

/** One compact block for the system prompt — the agent's whole knowledge directory. */
export async function getKnowledgeSnapshot(db: D1Database | null): Promise<string> {
  if (!db) return "";
  const [canvas, chart, saved, paper] = await Promise.all([
    getCanvas(db),
    getChartState(db),
    getSavedStocks(db),
    getPaperAccount(db),
  ]);
  return [
    "Your knowledge directory — the user's live Stock workspace (read from their account, always current):",
    canvas,
    chart,
    saved,
    paper,
    "Use this when they ask about their canvas, chart, saved stocks or paper trading. For live prices, use web_search.",
  ].join("\n");
}

/** The same workspace snapshot, as structured JSON — for the sidebar's
 * "What the agent knows" panel, so the user sees exactly what the agent
 * sees. Same D1 source as the system-prompt snapshot above. */
export type KnowledgeData = {
  canvas: { symbol: string; name?: string }[];
  chart: { view: string; symbol: string; timeframe: string };
  saved: { symbol: string; name?: string }[];
  paper: {
    cashInr: number;
    depositedInr: number;
    holdings: { symbol: string; qty: number; avgPriceInr: number }[];
    trades: { side: string; symbol: string; qty: number; priceInr: number; at: string }[];
  };
};

export async function getKnowledgeData(db: D1Database | null): Promise<KnowledgeData | null> {
  if (!db) return null;
  const placed = parseJson<PlacedCard[]>(await readState(db, "stock-canvas-placed"), []);
  const canvas = placed
    .map((c) => c.stock)
    .filter((s): s is { symbol: string; name?: string } => !!s?.symbol)
    .map((s) => ({ symbol: s.symbol, name: s.name }));
  const state = parseJson<{ view?: string; chartSymbol?: string; chartTf?: string }>(
    await readState(db, "stock-app-state"),
    {},
  );
  const chart = {
    view: state.view || "canvas",
    symbol: state.chartSymbol || "—",
    timeframe: state.chartTf || "1D",
  };
  const saved = parseJson<SavedStock[]>(await readState(db, "saved-stocks"), [])
    .filter((s): s is { symbol: string; name?: string } => !!s?.symbol)
    .map((s) => ({ symbol: s.symbol, name: s.name }));
  try {
    const account = await db
      .prepare("SELECT cash_inr, total_deposited_inr FROM paper_account WHERE id = 1")
      .first<{ cash_inr: number; total_deposited_inr: number | null }>();
    const holdings = await db
      .prepare("SELECT symbol, qty, avg_price_inr FROM holdings ORDER BY symbol")
      .all<{ symbol: string; qty: number; avg_price_inr: number }>();
    const trades = await db
      .prepare(
        "SELECT symbol, side, qty, price_inr, total_inr, created_at FROM trades ORDER BY id DESC LIMIT 8",
      )
      .all<{ symbol: string; side: string; qty: number; price_inr: number; total_inr: number; created_at: string }>();
    return {
      canvas,
      chart,
      saved,
      paper: {
        cashInr: account?.cash_inr ?? STARTING_CASH_INR,
        depositedInr:
          typeof account?.total_deposited_inr === "number"
            ? account.total_deposited_inr
            : STARTING_CASH_INR,
        holdings: (holdings.results ?? []).map((h) => ({
          symbol: h.symbol,
          qty: h.qty,
          avgPriceInr: h.avg_price_inr,
        })),
        trades: (trades.results ?? []).map((t) => ({
          side: t.side,
          symbol: t.symbol,
          qty: t.qty,
          priceInr: t.price_inr,
          at: t.created_at,
        })),
      },
    };
  } catch {
    // Paper tables unreadable — still return the rest of the workspace.
    return {
      canvas,
      chart,
      saved,
      paper: { cashInr: STARTING_CASH_INR, depositedInr: STARTING_CASH_INR, holdings: [], trades: [] },
    };
  }
}
