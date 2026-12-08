# Betify

**Verified markets. Clear winners.**

Betify is a prediction market on Solana where an AI agent verifies every
market before it opens and settles every winner with evidence. No more
vague markets, rigged resolutions, or outcomes decided behind closed
doors.

Built for the **Solana Perps and Prediction Markets Hackathon** (Dec 2026).

Live: **https://betify.suvo-pad.workers.dev**
Demo video: **https://youtu.be/wzs4YM83Ksk**

![Betify login hero](docs/screenshots/hero.png)

---

## The problem

Prediction markets today are broken in two places:

1. **Anyone can list anything.** Vague, rigged, or unresolvable markets go
   live, and traders only find out when their money is stuck.
2. **Winners are decided by whoever shouts loudest.** Resolutions get
   disputed, delayed, or decided by a vote that ignores the evidence —
   even when the facts are public.

## The fix: an agent Verification system

Betify's whole product is the agent Verification system. It governs the
two moments that matter:

- **Market creation — the Verifier.** Before a market can exist, the
  agent checks it against 5 checks (timing, clear YES/NO, real event,
  timeframe, objective outcome). It gathers evidence first — the live
  price for price markets, one web search for news markets — then files
  a verdict. Garbage is rejected in milliseconds with no model call.
  Only approved markets get listed.
- **Winner finding — the Resolver.** When a market ends, the agent
  decides YES, NO, or CANCEL against the same 5 checks, using the price
  at the end time for price markets or one search plus page reads for
  news markets. The verdict is recomputed server-side from the checks,
  so a bad judge call can't file a wrong outcome. An auto-resolve cron
  runs every 5 minutes so no market waits on a human.

Trading is the wrapper around that system — the agent is the product.

![Upcoming markets with category filters](docs/screenshots/predictions.png)

## What you can do

**Predictions**
- Browse markets by category — Crypto, Macro, Politics, Tech, Culture —
  and sort by ending soon, most volume, or newest.
- Every market shows real numbers only: volume is the actual traded
  volume from the database, and it shows **$0** when nobody has traded
  yet. Nothing is invented.
- Open any market for its full detail page: the resolution rules, the
  agent's verification, real stats (volume / traders / bets), the agent
  event timeline, and recent bets.

![A market's detail page](docs/screenshots/detail.png)

**Create a market**
- Write the question, pick a category and end date, add resolution
  criteria. The Verify agent checks it live (5/5 checks, with evidence)
  before it can be listed. The form's end date is authoritative — if
  the question names a different date, the timeframe check fails.

![The Verify agent approving a market](docs/screenshots/verify.png)

**Trade**
- On-chain YES/NO trades on Solana devnet via pm-AMM, with a real
  connected wallet (Phantom / Solflare / WalletConnect) signing each
  trade. A paper wallet is the fallback when no wallet is connected.
- **Paper bets** — every Upcoming market has a Paper bet button, no SOL
  needed. Paper bets settle against the agent's verdict when the market
  ends, and winnings can be claimed.

![Placing a paper bet](docs/screenshots/paperbet.png)

**Positions** — your paper and on-chain positions with live P&L.
**News** — market-moving headlines by region and industry.
**Betify Predict God** — an AI assistant that answers market questions
with live web search.

## How it works

```
Create → Verify agent (5 checks, evidence first) → Approved → Upcoming
Upcoming → creator opens on-chain at start time → Live (pm-AMM)
Live → ends → Resolver agent (5 checks, end-time price / evidence)
        → YES / NO / CANCEL → payouts computed → one-tap claim
```

- **Verifier** (`lib/agent-verify.ts`, `lib/agent-router.ts`): router-first.
  Price questions go straight to the price with no web search, news
  questions search once, existing markets are matched from the DB first,
  garbage is rejected fast with no model call. Strict APPROVED / REJECTED.
- **Resolver** (`lib/agent-resolve.ts`, `lib/agent-resolve-router.ts`):
  same router-first shape, 5 checks (ended, evidence, clear, as-of-end,
  justified). Price route uses the end-time price only; news route uses
  one search plus page reads. Server-side `/api/agent` with a Zod-validated
  `submit_verdict` tool; the verdict is recomputed from the checks.
- **Auto-resolve cron** (`agent-cron/`, every 5 min): calls the live
  `/api/agent` resolve endpoint for ended markets and records the verdict
  in D1, so paper bets settle and payouts are computed without anyone
  clicking anything.
- **Models**: free-tier only (Kilo Gateway). No paid API key.

## Stack

- Next.js 16 (App Router, TypeScript), React 19
- Tailwind CSS 4, shadcn/ui, HugeIcons
- Cloudflare Workers (OpenNext adapter), D1 database, KV cache
- pm-AMM on Solana devnet (`@pm-amm/sdk`) for on-chain markets
- AI via Kilo Gateway (free tier) + Firecrawl (web search)

## Run it

```bash
npm install
npm run dev
```

Open http://localhost:3000.

## Deploy (Cloudflare Workers)

Pushing to GitHub does **not** update the live site. Deploy with:

```bash
npm run build
npx opennextjs-cloudflare build
wrangler deploy
```

`npm run build` alone does not rebuild `.open-next/` — always run the
OpenNext build before deploying, or you ship stale code. The auto-resolve
cron deploys separately from `agent-cron/` (site first, then cron).

Wrangler needs `CLOUDFLARE_API_TOKEN` as an env var in non-interactive
mode. The WalletConnect project ID lives in `.env.local` (gitignored) and
must be present for the build to bake it in.

## Status

- ✅ Agent Verification system (Verifier + Resolver) — live
- ✅ Predictions with categories, volume, sort — live
- ✅ Market detail pages — live
- ✅ Paper bets on Upcoming markets, with settlement — live
- ✅ Real wallet connect on devnet — live
- ✅ News, Positions, Predict God — live
- ⚠️ On-chain trades need devnet SOL in the wallet (faucet:
  faucet.solana.com). Without SOL, on-chain Buy/Create/Resolve/Claim
  stay disabled and markets stay Upcoming.

## Contributing

Open source under the MIT License. Fork it, open a PR, or file an issue —
contributions welcome.

## License

MIT — see [LICENSE](LICENSE).
