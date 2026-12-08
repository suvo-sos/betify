"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeftIcon, CheckIcon, Loader2Icon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { MarketThumb } from "@/components/market-banner";

interface AgentCheck {
  id: string;
  name: string;
  passed: boolean;
  reason: string;
}

interface MarketDetailData {
  market: {
    marketId: string;
    question: string;
    creator: string;
    createdAt: number;
    expiresAt: number;
    resolved: boolean;
    verdict: string | null;
    resolvedAt: number | null;
    runTrace: string | null;
    gatekeeperApproved: boolean | null;
    gatekeeperReason: string | null;
    gatekeeperChecks: AgentCheck[] | null;
    status: string;
    imageUrl: string | null;
    category: string | null;
    resolutionCriteria: string | null;
    resolutionSource: string | null;
  };
  stats: {
    bettors: number;
    betCount: number;
    totalVolumeUsdc: number;
    yesAmountUsdc: number;
    noAmountUsdc: number;
    yesShares: number;
    noShares: number;
    firstBetAt: number | null;
    lastBetAt: number | null;
  } | null;
  events: { id: number; eventType: string; summary: string; detail: string | null; createdAt: number }[];
  bets: { user: string; side: string; amountUsdc: number; shares: number; createdAt: number }[];
}

interface ResolverStep {
  kind: string;
  text: string;
  passed?: boolean;
  skipped?: boolean;
  sources?: { title: string; url: string; snippet: string }[];
}

/**
 * The Resolver's run, as stored in run_trace: "check" steps carry the
 * 5 resolution checks (passed/skipped + reason in the text), the
 * "verdict" step carries the declared winner, and "result" steps carry
 * the evidence sources the agent actually read.
 */
function parseResolverRun(raw: string | null): {
  checks: (AgentCheck & { skipped?: boolean })[];
  verdictText: string | null;
  sources: { title: string; url: string }[];
} {
  const empty = { checks: [], verdictText: null, sources: [] };
  if (!raw) return empty;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return empty;
    const steps = parsed.filter(
      (s): s is ResolverStep =>
        typeof s === "object" && s !== null && typeof (s as { kind?: unknown }).kind === "string" && typeof (s as { text?: unknown }).text === "string",
    );
    const checks = steps
      .filter((s) => s.kind === "check")
      .map((s) => {
        // Check steps are stored as "Name — reason".
        const [name, ...rest] = s.text.split(" — ");
        return {
          id: name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-"),
          name: name.trim(),
          passed: s.passed === true,
          reason: rest.join(" — ").trim(),
          ...(s.skipped ? { skipped: true as const } : {}),
        };
      });
    const verdictStep = steps.find((s) => s.kind === "verdict");
    const sources = steps
      .filter((s) => s.kind === "result" && Array.isArray(s.sources))
      .flatMap((s) => (s.sources ?? []).map((src) => ({ title: src.title, url: src.url })));
    // Dedupe evidence links by URL, keep the first title.
    const seen = new Set<string>();
    const deduped = sources.filter((src) => {
      if (!src.url || seen.has(src.url)) return false;
      seen.add(src.url);
      return true;
    });
    return { checks, verdictText: verdictStep?.text ?? null, sources: deduped };
  } catch {
    return empty;
  }
}

/**
 * One market, full detail. Every number here is real: volume,
 * bettors and bet counts come from the D1 stats rollup (real bets
 * only), and when nobody has traded yet they are 0 — shown as $0
 * and 0, never invented.
 */
export default function MarketDetail({ marketId }: { marketId: string }) {
  const [data, setData] = useState<MarketDetailData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [processOpen, setProcessOpen] = useState(false);
  // The Resolver's run for this market, if it has been resolved.
  // useMemo must sit above the early returns: hooks run in the same
  // order on every render, or React throws (#310).
  const resolverRun = useMemo(
    () => parseResolverRun(data?.market.runTrace ?? null),
    [data?.market.runTrace],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/markets/detail?marketId=${encodeURIComponent(marketId)}`);
        if (!res.ok) throw new Error(`detail ${res.status}`);
        const json = await res.json();
        if (!cancelled) setData(json);
      } catch (e) {
        console.error("market detail failed", e);
        if (!cancelled) setError("Could not load this market.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [marketId]);

  if (error) {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col gap-4 p-4">
        <Link href="/home" className="inline-flex items-center gap-1 text-sm text-muted-foreground">
          <ArrowLeftIcon className="size-4" /> Back to Predictions
        </Link>
        <p className="text-sm text-destructive">{error}</p>
      </main>
    );
  }
  if (!data) {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col items-center justify-center gap-2 p-4">
        <Loader2Icon className="size-5 animate-spin text-muted-foreground" />
        <p className="text-sm text-muted-foreground">Loading market…</p>
      </main>
    );
  }

  const { market, stats, events, bets } = data;
  // Real volume. stats is null when nobody bet yet → 0.
  const volume = stats?.totalVolumeUsdc ?? 0;
  const bettors = stats?.bettors ?? 0;
  const betCount = stats?.betCount ?? 0;
  const hasAgentData =
    market.gatekeeperApproved !== null ||
    market.gatekeeperChecks !== null ||
    resolverRun.checks.length > 0 ||
    resolverRun.verdictText !== null;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col gap-4 p-4">
      <Link href="/home" className="inline-flex items-center gap-1 text-sm text-muted-foreground">
        <ArrowLeftIcon className="size-4" /> Back to Predictions
      </Link>

      <Card className="overflow-hidden py-0">
        <div className="relative h-40 w-full overflow-hidden bg-muted">
          <MarketThumb imageUrl={market.imageUrl} question={market.question} className="h-full w-full" />
        </div>
        <CardContent className="flex flex-col gap-2 p-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="outline" className="capitalize">
              {market.status}
            </Badge>
            {market.category ? <Badge variant="secondary">{market.category}</Badge> : null}
            {market.resolved && market.verdict ? (
              <Badge variant={market.verdict === "YES" ? "default" : "destructive"}>
                Resolved {market.verdict}
              </Badge>
            ) : null}
          </div>
          <h1 className="text-xl font-semibold leading-snug">{market.question}</h1>
          <p className="text-sm text-muted-foreground">
            By {market.creator.slice(0, 4)}…{market.creator.slice(-4)} · Ends{" "}
            {new Date(market.expiresAt).toLocaleString()}
          </p>
          <Button asChild className="mt-1 h-11 w-full">
            <Link href={`/home?market=${encodeURIComponent(market.marketId)}`}>
              Paper bet on this market
            </Link>
          </Button>
          {hasAgentData ? (
            <Button variant="outline" className="h-11 w-full" onClick={() => setProcessOpen(true)}>
              View agent process
            </Button>
          ) : null}
        </CardContent>
      </Card>

      {/* Real numbers only. */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Market stats</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-3 gap-3 text-center">
          <div>
            <div className="text-lg font-semibold tabular-nums">${volume.toLocaleString()}</div>
            <div className="text-xs text-muted-foreground">Volume</div>
          </div>
          <div>
            <div className="text-lg font-semibold tabular-nums">{bettors}</div>
            <div className="text-xs text-muted-foreground">Traders</div>
          </div>
          <div>
            <div className="text-lg font-semibold tabular-nums">{betCount}</div>
            <div className="text-xs text-muted-foreground">Bets</div>
          </div>
        </CardContent>
      </Card>

      {/* Resolution rules, in full. */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">How this market resolves</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 text-sm">
          <p className="whitespace-pre-wrap">
            {market.resolutionCriteria ?? "No resolution criteria recorded."}
          </p>
          {market.resolutionSource ? (
            <p className="text-muted-foreground">Decided by {market.resolutionSource}</p>
          ) : null}
          {market.gatekeeperApproved !== null ? (
            <p className="text-muted-foreground">
              Agent verification: {market.gatekeeperApproved ? "Approved" : "Rejected"}
              {market.gatekeeperReason ? ` — ${market.gatekeeperReason}` : ""}
            </p>
          ) : null}
        </CardContent>
      </Card>

      {/* Agent event timeline. */}
      {events.length > 0 ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Agent activity</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {events.map((e) => (
              <div key={e.id} className="flex flex-col gap-0.5 border-b pb-2 last:border-0 last:pb-0">
                <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  {e.eventType}
                </span>
                <span className="text-sm">{e.summary}</span>
                <span className="text-xs text-muted-foreground">
                  {new Date(e.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      {/* Individual bets, newest first. */}
      {bets.length > 0 ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Recent bets</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {bets.map((b, i) => (
              <div key={i} className="flex items-center justify-between gap-2 text-sm">
                <span className="text-muted-foreground">
                  {b.user.slice(0, 4)}…{b.user.slice(-4)}
                </span>
                <span className={b.side === "yes" ? "text-emerald-600" : "text-red-500"}>
                  {b.side === "yes" ? "YES" : "NO"} {b.shares.toFixed(1)}
                </span>
                <span className="tabular-nums">${b.amountUsdc.toFixed(2)}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      {/* Agent process: the full Verifier + Resolver run for this
          market — every check with its pass/fail and reason, the
          evidence the agent read, and the verdict it declared. */}
      <Dialog open={processOpen} onOpenChange={setProcessOpen}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Agent process</DialogTitle>
            <DialogDescription>
              How the agent checked this market — before it opened, and after it ended.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-5">
            {/* Verifier: ran at creation, decided whether this market
                could exist at all. */}
            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">Verifier — before it opened</h3>
              <p className="text-sm">
                {market.gatekeeperApproved === null
                  ? "No verifier verdict recorded."
                  : market.gatekeeperApproved
                    ? "Approved"
                    : "Rejected"}
                {market.gatekeeperReason ? ` — ${market.gatekeeperReason}` : ""}
              </p>
              {market.gatekeeperChecks && market.gatekeeperChecks.length > 0 ? (
                <ul className="flex flex-col gap-2">
                  {market.gatekeeperChecks.map((c) => (
                    <li key={c.id} className="flex items-start gap-2 text-sm">
                      {c.passed ? (
                        <CheckIcon className="mt-0.5 size-4 shrink-0 text-emerald-600" />
                      ) : (
                        <XIcon className="mt-0.5 size-4 shrink-0 text-red-500" />
                      )}
                      <span>
                        <span className="font-medium">{c.name}</span>
                        {c.reason ? <span className="text-muted-foreground"> — {c.reason}</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  The full 5-check breakdown wasn&apos;t recorded for this market — it was created before the check log was added. New markets show all 5 checks here.
                </p>
              )}
            </section>

            {/* Resolver: runs after the market ends and declares the
                winner. Only present once the market is resolved. */}
            {market.resolved || resolverRun.checks.length > 0 || resolverRun.verdictText ? (
              <section className="flex flex-col gap-2">
                <h3 className="text-sm font-semibold">Resolver — after it ended</h3>
                <p className="text-sm">
                  {resolverRun.verdictText ??
                    (market.verdict ? `Resolved ${market.verdict}` : "Not resolved yet.")}
                  {market.resolvedAt ? (
                    <span className="text-muted-foreground">
                      {" "}· {new Date(market.resolvedAt).toLocaleString()}
                    </span>
                  ) : null}
                </p>
                {resolverRun.checks.length > 0 ? (
                  <ul className="flex flex-col gap-2">
                    {resolverRun.checks.map((c) => (
                      <li key={c.id} className="flex items-start gap-2 text-sm">
                        {c.skipped ? (
                          <span className="mt-0.5 size-4 shrink-0 text-center text-muted-foreground">–</span>
                        ) : c.passed ? (
                          <CheckIcon className="mt-0.5 size-4 shrink-0 text-emerald-600" />
                        ) : (
                          <XIcon className="mt-0.5 size-4 shrink-0 text-red-500" />
                        )}
                        <span>
                          <span className="font-medium">{c.name}</span>
                          {c.reason ? <span className="text-muted-foreground"> — {c.reason}</span> : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No check breakdown in the resolver run for this market.
                  </p>
                )}
                {resolverRun.sources.length > 0 ? (
                  <div className="flex flex-col gap-1">
                    <h4 className="text-sm font-medium">Evidence the agent read</h4>
                    <ul className="flex flex-col gap-1">
                      {resolverRun.sources.map((s) => (
                        <li key={s.url} className="text-sm">
                          <a href={s.url} target="_blank" rel="noreferrer" className="text-primary underline underline-offset-2">
                            {s.title || s.url}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </section>
            ) : (
              <section className="flex flex-col gap-2">
                <h3 className="text-sm font-semibold">Resolver — after it ended</h3>
                <p className="text-sm text-muted-foreground">
                  Not ended yet. When this market ends, the Resolver runs automatically and declares the winner here.
                </p>
              </section>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </main>
  );
}
