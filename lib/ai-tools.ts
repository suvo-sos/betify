// The AI agent's tools. One entry per tool: an OpenAI function-calling
// schema the model sees, plus the code that runs when the model calls it.
// To add a tool later, add one entry here — the /api/ai loop picks it up
// automatically. The model decides when to call a tool; this file only
// defines what the tools do and how to run them.

import { searchWeb, formatSearchContext, type SearchProvider } from "@/lib/web-search";
import type { D1Database } from "@/lib/d1";
import {
  getCanvas,
  getChartState,
  getPaperAccount,
  getSavedStocks,
} from "@/lib/agent-knowledge";
import {
  analyzeStock,
  getChartAnalysis,
  getStockEarnings,
  getStockFilings,
  getStockFinancials,
  getStockNews,
  getStockPeers,
  getStockQuote,
  getStockValuation,
} from "@/lib/agent-analysis";

export type ToolContext = {
  // Keys the web search providers need (client keys win over server keys).
  env: Record<string, string | undefined>;
  // Which web search provider(s) the user picked in Settings.
  providers?: SearchProvider[];
  // D1 binding, so the knowledge tools can read the user's workspace.
  db?: D1Database | null;
};

export type AiTool = {
  definition: {
    type: "function";
    function: {
      name: string;
      description: string;
      parameters: Record<string, unknown>;
    };
  };
  execute: (args: Record<string, unknown>, ctx: ToolContext) => Promise<string>;
};

const webSearchTool: AiTool = {
  definition: {
    type: "function",
    function: {
      name: "web_search",
      description:
        "Search the live web for current information, news, prices, or facts you don't know. Use it when the question needs up-to-date information, a live price, recent news, or a fact outside your training data. Do not use it for general knowledge or questions you can answer directly.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "The search query, phrased as a clear question or keywords.",
          },
        },
        required: ["query"],
      },
    },
  },
  execute: async (args, ctx) => {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (!query) return "No query provided.";
    const results = await searchWeb(query, ctx.env, { providers: ctx.providers });
    if (results.length === 0) return "No web results found for that query.";
    return formatSearchContext(results);
  },
};

// The agent's knowledge directory, as tools — same D1 source the system
// prompt snapshot comes from, but fetched fresh when the model asks.
// No arguments: they read the user's own workspace.
function knowledgeTool(
  name: string,
  description: string,
  read: (db: D1Database | null) => Promise<string>,
): AiTool {
  return {
    definition: {
      type: "function",
      function: {
        name,
        description,
        parameters: { type: "object", properties: {} },
      },
    },
    execute: async (_args, ctx) => read(ctx.db ?? null),
  };
}

const canvasTool = knowledgeTool(
  "get_canvas",
  "List the stocks currently placed on the user's dotted canvas (symbol and name). Use it when they ask what's on their canvas or about a stock they placed there.",
  getCanvas,
);

const chartTool = knowledgeTool(
  "get_chart_state",
  "The user's current view and chart: which stock the chart is showing and its timeframe. Use it when they ask what they're looking at or about the current chart.",
  getChartState,
);

const savedStocksTool = knowledgeTool(
  "get_saved_stocks",
  "List the user's saved (bookmarked) stocks. Use it when they ask about their saved stocks or what they've bookmarked.",
  getSavedStocks,
);

const paperAccountTool = knowledgeTool(
  "get_paper_account",
  "The user's paper trading account: cash, total deposited, holdings (symbol, quantity, average buy price in rupees) and recent trades. Use it when they ask about their paper trading, balance, holdings, P&L or trades. For a live value of a holding, look up its current price with web_search.",
  getPaperAccount,
);

// Full-power analysis tools: live price, news and chart indicators for
// any symbol, from the same Yahoo data the app uses. These take a symbol.
function analysisTool(
  name: string,
  description: string,
  read: (symbol: string, range?: string) => Promise<string>,
): AiTool {
  return {
    definition: {
      type: "function",
      function: {
        name,
        description,
        parameters: {
          type: "object",
          properties: {
            symbol: {
              type: "string",
              description: "The stock ticker symbol, e.g. RELIANCE.NS, TCS.NS, AAPL, TSLA.",
            },
            range: {
              type: "string",
              description: "Chart range for get_chart_analysis only (1y by default; 6mo, 1y, 5y).",
            },
          },
          required: ["symbol"],
        },
      },
    },
    execute: async (args) => {
      const symbol = typeof args.symbol === "string" ? args.symbol : "";
      const range = typeof args.range === "string" ? args.range : undefined;
      return read(symbol, range);
    },
  };
}

const stockQuoteTool = analysisTool(
  "get_stock_quote",
  "Live price and key stats for any stock: current price and today's change, day range, 52-week range, volume, market cap and P/E. Use it when they ask for a stock's price or key numbers.",
  (symbol) => getStockQuote(symbol),
);

const stockNewsTool = analysisTool(
  "get_stock_news",
  "Recent news headlines for any stock (only items actually about that company). Use it when they ask what's happening with a stock, why it moved, or for its latest news.",
  (symbol) => getStockNews(symbol),
);

const chartAnalysisTool = analysisTool(
  "get_chart_analysis",
  "Chart + technical indicators for any stock (1y daily candles): SMA 20/50 trend, RSI 14, MACD, Bollinger Bands, plus a plain-language read of trend, momentum and band position. Use it when they ask for a chart read, technical analysis, or whether a stock looks overbought/oversold.",
  (symbol, range) => getChartAnalysis(symbol, range),
);

const stockFinancialsTool = analysisTool(
  "get_stock_financials",
  "Fundamentals for any stock: revenue, gross/operating/net profit (last 2 annual statements), margins, growth, cash, debt, free cash flow, ROE, debt/equity. Use it when they ask about a company's financials, revenue, profit, debt or cash.",
  (symbol) => getStockFinancials(symbol),
);

const stockValuationTool = analysisTool(
  "get_stock_valuation",
  "Valuation for any stock: P/E (trailing/forward), PEG, P/B, EV/EBITDA, beta, EPS, analyst price targets and recommendation, dividend yield and ex-dividend date. Use it when they ask whether a stock is cheap or expensive, what analysts think, or about its dividend.",
  (symbol) => getStockValuation(symbol),
);

const stockEarningsTool = analysisTool(
  "get_stock_earnings",
  "Earnings for any stock: next earnings date, and the last few quarters with actual vs estimated EPS (surprise) and revenue. Use it when they ask about earnings, EPS, or when a company reports next.",
  (symbol) => getStockEarnings(symbol),
);

const stockPeersTool = analysisTool(
  "get_stock_peers",
  "Peer comparison for any stock: the stock plus its same-sector peers, each with price, today's change, P/E and market cap. Use it when they ask how a stock compares to its competitors or whether it is cheap vs its peers.",
  (symbol) => getStockPeers(symbol),
);

const stockFilingsTool = analysisTool(
  "get_sec_filings",
  "Latest SEC filings (10-K / 10-Q / 8-K) for a US-listed stock, with links to the documents. Use it when they ask for a company's filings, annual report or quarterly report. SEC only covers US-listed companies — Indian stocks have none.",
  (symbol) => getStockFilings(symbol),
);

const analyzeStockTool = analysisTool(
  "analyze_stock",
  "Full deep-dive analysis of one stock in a single call: live price, financials, valuation, earnings, chart indicators, news and peer comparison, all together. Use it ONLY when they ask for a full analysis, a deep dive, or 'analyze this stock' — for a single fact (just the price, just the news), use the matching single tool instead.",
  (symbol) => analyzeStock(symbol),
);

// The registry. Add a tool by adding one entry here.
export function getTools(ctx: { hasWebSearch: boolean }): AiTool[] {
  const tools: AiTool[] = [
    canvasTool,
    chartTool,
    savedStocksTool,
    paperAccountTool,
    stockQuoteTool,
    stockNewsTool,
    chartAnalysisTool,
    stockFinancialsTool,
    stockValuationTool,
    stockEarningsTool,
    stockPeersTool,
    stockFilingsTool,
    analyzeStockTool,
  ];
  if (ctx.hasWebSearch) tools.push(webSearchTool);
  return tools;
}

export function getToolByName(name: string, tools: AiTool[]): AiTool | undefined {
  return tools.find((t) => t.definition.function.name === name);
}
