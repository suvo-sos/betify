# betify-agent — scheduled resolver agent

A standalone Cloudflare Worker that runs the Betify resolver agent on a
**fixed schedule**, based on each prediction's end time — not in the
user's browser.

## What it does

Every 5 minutes (cron `*/5 * * * *`) it wakes up and:

1. Queries the shared D1 database (`tiger-trade-db`, table
   `prediction_markets`) for markets that are still unresolved and
   whose end time passed **5+ minutes ago** — the outcome needs time to
   land in the news first. Limit 10 per tick, one at a time (Firecrawl
   429s on rapid calls).
2. For each market it runs the resolver agent, ported from
   `lib/resolver.ts` in the app: 3 sequential Firecrawl web searches
   (CNN, New York Times, Reuters — one domain per call), then a Kilo
   free-model judgment (`kilo-auto/free`). The agent's steps (chat text,
   tool calls, tool responses, sources, verdict) are collected exactly
   like the browser run.
3. It saves the winner back to D1:
   `resolved = 1, verdict = yes|no|cancel, resolved_at = now, run_trace
   = JSON of the steps`. The app's "Recently ended" section reads the
   verdict and the "View agent run" toggle replays the saved trace.
4. On **any** error (Firecrawl down, Kilo error, unparseable reply) it
   fails to CANCEL — it never guesses a winner and never leaves a market
   stuck without a verdict.

It does **not** settle anything on-chain: only the market creator can
sign `resolveMarket`, and their key lives in their browser. The creator
settles on-chain from the app later; this Worker only decides and
records the winner, on time, whether or not anyone has the page open.

## Deploy

```sh
cd agent-cron
wrangler deploy
```

## Required secret

`FIRECRAWL_API_KEY` must be set on **this** Worker (it is a different
Worker from the main `betify` app, so the app's secret does not carry
over):

```sh
cd agent-cron
wrangler secret put FIRECRAWL_API_KEY
```

Without it every tick logs a warning and skips — every market is left
unresolved and the app's AI Resolve falls back to CANCEL. The key is
never logged.

## Logs

Each tick logs one summary line, e.g.
`[betify-agent] tick: 3 market(s) due, 2 settled (YES/NO), 1 cancelled.`
Search results and the key are never logged.
