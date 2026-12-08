"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeftIcon, Loader2Icon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { MarketThumb } from "@/components/market-banner";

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

/**
 * One market, full detail. Every number here is real: volume,
 * bettors and bet counts come from the D1 stats rollup (real bets
 * only), and when nobody has traded yet they are 0 — shown as $0
 * and 0, never invented.
 */
export default function MarketDetail({ marketId }: { marketId: string }) {
  const [data, setData] = useState<MarketDetailData | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    </main>
  );
}
