# Tiger Trade 🐯

**A Bloomberg-style trading terminal for Solana perps and prediction markets.**

Type a belief. Get a trade. Tiger Trade turns plain-English convictions —
"SOL is going up", "India wins the World Cup" — into real positions on Solana:
perpetual futures and prediction markets, with paper trading, live charts, and
an AI agent that finds the market, sizes the trade, and watches it for you.

Built for the **Solana Perps and Prediction Markets Hackathon** (Dec 2026).

---

## What it is

Most trading apps make you hunt for the right market, read the odds, and
figure out the size yourself. Tiger Trade flips that around: you say what
you believe, the agent does the rest.

- **Perps** — go long or short on SOL, BTC, ETH with leverage. No expiry,
  no owning the coin. Just a position and a liquidation price.
- **Prediction markets** — bet YES or NO on real events. The price is the
  probability: YES at 70¢ means the market thinks there's a 70% chance.
- **Paper trading** — practice with virtual money and real prices. No wallet,
  no SOL, no risk. The whole app works without connecting anything.

## The idea: belief → trade

1. You type a belief in plain words.
2. The agent finds the matching market (perp or prediction market).
3. It tells you whether the odds are good, and suggests a size.
4. You confirm. The trade is placed (paper, or on-chain with your wallet).
5. The agent watches the position and signals when to exit.

No ticker hunting. No order-book jargon. Just what you believe, turned into
a position.

## Features

**Trading**
- Perps: long / short, leverage, margin, liquidation price
- Prediction markets: browse events, YES / NO odds, place a bet
- Paper trading: virtual ₹1,00,000 account, buy / sell at live prices,
  holdings, trade history, total P&L in ₹ + %

**Terminal**
- A Bloomberg-style terminal with 24 panels: news, AI analysis, profile,
  financials, valuation, technicals (RSI / MACD / moving averages from real
  price history), watchlist, price alerts, market overview, sector heatmap,
  economic calendar, sentiment, short interest, analyst ratings, SEC filings
- Free-form canvas: drag stock / market cards anywhere on a dotted canvas
- Full-size candlestick charts with volume, crosshair OHLC, SMA, Bollinger,
  RSI, MACD — touch-friendly (drag to pan, pinch to zoom)

**AI**
- Six agents (General, Stats, Competitors, News, Chart, Support), each with
  its own system prompt and tools
- The agent reads your whole workspace — canvas, chart, holdings, trades —
  so it answers with context, not guesses
- Tool use is enforced: prices, news, financials and chart reads always come
  from live data, never from memory

**Data — honest, no fake numbers**
- Prices, charts and terminal data load through same-origin server routes
  that fetch Yahoo Finance server-side (stocks) and Solana market data
  (perps + prediction markets). If a source returns nothing, the panel says
  "unavailable" instead of inventing a number.

## Stack

- Next.js 16 (App Router, TypeScript), React 19
- Tailwind CSS 4, shadcn/ui, HugeIcons
- Cloudflare Workers (OpenNext adapter) — live at
  https://stock.suvo-uio.workers.dev (migrating to the Tiger Trade worker)
- D1 database for paper trading, alerts, layouts and app state (syncs
  across devices); Cloudflare KV for response caching
- AI via OpenRouter + Kilo Gateway (free tier)

## Run it

```bash
npm install
npm run dev
```

Open http://localhost:3000.

## Deploy (Cloudflare Workers)

```bash
npm run build
npx opennextjs-cloudflare build
wrangler deploy
```

`npm run build` alone does not rebuild `.open-next/` — always run the
OpenNext build before deploying, or you ship stale code. Push changes to
GitHub after finishing work.

## Status

- ✅ Terminal, canvas, charts, paper trading, AI agents — live
- 🚧 Solana perps data + prediction markets — in progress for the hackathon
- 🚧 Belief-to-trade agent — in progress for the hackathon
- 🚧 Wallet connect (Phantom / Solflare) for real on-chain trades

## Hackathon

Solana Perps and Prediction Markets Hackathon — submissions close
**Dec 8, 4:00pm ET**. Judging asks one question: *could this be a real
product people will actually use?* Tiger Trade's answer is the belief
agent: trading for people who have convictions, not just charts.
