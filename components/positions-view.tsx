"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { solscanTxUrl } from "@pm-amm/sdk";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Wallet01Icon } from "@hugeicons/core-free-icons";
import { HugeIcon } from "@/components/huge-icon";
import { useWallet } from "@solana/wallet-adapter-react";
import { useBurnerWallet } from "@/lib/useBurnerWallet";
import {
  fetchLiveMarkets,
  fetchPositions,
  fetchResolvedMarkets,
  formatUsdcRaw,
  getReadOnlyClient,
  liveTimeLeft,
  type LiveMarket,
  type MarketPosition,
  useNow,
} from "@/lib/pm-amm";
import {
  claimPaperPredictionTrade,
  useBetifyPaper,
  type PaperPredictionTrade,
} from "@/lib/betify-paper";
import { cn } from "@/lib/utils";

const POLL_MS = 20_000;

function fmtUsd(n: number): string {
  const sign = n < 0 ? "-" : "";
  return `${sign}$${Math.abs(n).toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
}

function fmtPrice(p: number | null | undefined): string {
  if (p == null) return "—";
  return p >= 1000
    ? `$${p.toLocaleString("en-US", { maximumFractionDigits: 2 })}`
    : `$${p.toLocaleString("en-US", { maximumFractionDigits: 4 })}`;
}

/** Current value of a paper prediction trade, from the live/resolved market. */
function paperTradeValue(
  trade: PaperPredictionTrade,
  byPda: Map<string, LiveMarket>,
): { value: number | null; won: boolean; resolved: boolean } {
  const market = byPda.get(trade.pda);
  if (!market) return { value: null, won: false, resolved: false };
  if (market.account.resolved) {
    const won =
      (market.account.winningSide === 1 && trade.side === "yes") ||
      (market.account.winningSide === 2 && trade.side === "no");
    return { value: won && !trade.claimed ? trade.tokens : 0, won, resolved: true };
  }
  const price = trade.side === "yes" ? market.state.price : 1 - market.state.price;
  return { value: trade.tokens * price, won: false, resolved: false };
}

/**
 * Positions — one dashboard for everything you hold:
 * paper prediction trades and on-chain burner positions.
 */
export function PositionsView({
  onNavigate,
}: {
  onNavigate?: (view: "predictions" | "belief") => void;
}) {
  const paper = useBetifyPaper();
  // A real wallet connected via the adapter (Phantom / Solflare /
  // MetaMask) hides all paper trading UI — paper is only for users
  // who skipped login. The burner wallet does NOT count here.
  const { connected } = useWallet();
  const burner = useBurnerWallet({ storageKey: "betify-burner" });
  // Live clock for the market countdowns (absolute on-chain end time —
  // same live countdown every user sees).
  const nowMs = useNow();
  const [markets, setMarkets] = useState<LiveMarket[]>([]);
  const [resolved, setResolved] = useState<LiveMarket[]>([]);
  const [onChain, setOnChain] = useState<Map<string, MarketPosition>>(new Map());
  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSig, setActionSig] = useState<string | null>(null);

  const burnerPublicKey = burner.publicKey;
  const burnerClient = burner.client;

  const loadAll = useCallback(async () => {
    try {
      const client = getReadOnlyClient();
      const [live, res] = await Promise.all([
        fetchLiveMarkets(client),
        fetchResolvedMarkets(client),
      ]);
      setMarkets(live);
      setResolved(res);
      if (burnerPublicKey) {
        const pos = await fetchPositions(client, [...live, ...res], burnerPublicKey);
        setOnChain(pos);
      }
    } catch {
      // keep last data on a failed poll
    } finally {
      setLoading(false);
    }
  }, [burnerPublicKey]);

  const loadRef = useRef(loadAll);
  loadRef.current = loadAll;
  useEffect(() => {
    void loadRef.current();
    const tick = () => {
      if (document.visibilityState === "hidden") return;
      void loadRef.current();
    };
    const t = setInterval(tick, POLL_MS);
    return () => clearInterval(t);
  }, []);

  const byPda = useMemo(() => {
    const m = new Map<string, LiveMarket>();
    for (const mk of [...markets, ...resolved]) m.set(mk.pda.toBase58(), mk);
    return m;
  }, [markets, resolved]);

  // ---- prediction totals (paper mUSDC) ----
  const predValuation = useMemo(() => {
    let openValue = 0;
    let known = false;
    for (const t of paper.predTrades) {
      if (t.claimed) continue;
      const v = paperTradeValue(t, byPda);
      if (v.value !== null) {
        openValue += v.value;
        known = true;
      }
    }
    const value = paper.paperUsdc + openValue;
    return { value, pnl: value - 1000, openValue, known };
  }, [paper.predTrades, paper.paperUsdc, byPda]);

  const grandPnl = predValuation.pnl;

  const onChainRows = useMemo(() => {
    const rows: { market: LiveMarket; pos: MarketPosition }[] = [];
    for (const [key, pos] of onChain) {
      const market = byPda.get(key);
      if (market && (pos.yes > 0 || pos.no > 0)) rows.push({ market, pos });
    }
    return rows;
  }, [onChain, byPda]);

  async function claimPaper(trade: PaperPredictionTrade) {
    const key = `paper-claim:${trade.id}`;
    setActionBusy(key);
    setActionError(null);
    try {
      claimPaperPredictionTrade(trade.id);
      paper.refresh();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(null);
    }
  }

  async function claimOnChain(market: LiveMarket) {
    if (!burnerClient) return;
    const key = `claim:${market.pda.toBase58()}`;
    setActionBusy(key);
    setActionError(null);
    setActionSig(null);
    try {
      const sig = await burnerClient.send.claimWinnings(market.pda);
      setActionSig(sig);
      await burner.refresh();
      await loadAll();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(null);
    }
  }

  const hasAnything = connected
    ? onChainRows.length > 0
    : paper.predTrades.length > 0 || onChainRows.length > 0;

  return (
    <div className="h-full overflow-y-auto bg-background px-3 py-4 sm:px-4">
      <div className="mx-auto w-full max-w-2xl">
        <div className="mb-3 flex items-center gap-2 px-1">
          <h2 className="flex-1 text-base font-bold">Positions</h2>
          <Badge variant="secondary">{connected ? "devnet" : "paper + devnet"}</Badge>
        </div>

        {/* Totals — paper-based, hidden with a real wallet connected. */}
        {!connected ? (
        <div className="mb-3 grid grid-cols-2 gap-2">
          <Card className="py-0">
            <CardContent className="px-3 py-3">
              <div className="text-[14.3px] font-medium text-muted-foreground">Total P&L</div>
              <div className={cn("text-lg font-bold tabular-nums", grandPnl >= 0 ? "text-emerald-600" : "text-red-500")}>
                {grandPnl >= 0 ? "+" : ""}
                {fmtUsd(grandPnl)}
              </div>
              <div className="text-[14.3px] text-muted-foreground">mUSDC ≈ USD</div>
            </CardContent>
          </Card>
          <Card className="py-0">
            <CardContent className="px-3 py-3">
              <div className="text-[14.3px] font-medium text-muted-foreground">Predictions</div>
              <div className={cn("text-lg font-bold tabular-nums", predValuation.pnl >= 0 ? "text-emerald-600" : "text-red-500")}>
                {predValuation.pnl >= 0 ? "+" : ""}
                {fmtUsd(predValuation.pnl)}
              </div>
              <div className="text-[14.3px] tabular-nums text-muted-foreground">
                value {fmtUsd(predValuation.value)}
              </div>
            </CardContent>
          </Card>
        </div>
        ) : null}

        {!connected ? (
        <p className="mb-3 px-1 text-xs text-muted-foreground">
          Paper trades are the fallback while devnet SOL is unavailable — on-chain
          positions appear here once the test wallet can send transactions.
        </p>
        ) : null}

        {loading && !hasAnything ? (
          <p className="px-1 text-sm text-muted-foreground">Loading positions…</p>
        ) : !hasAnything ? (
          <Card className="py-0">
            <CardContent className="px-4 py-6 text-center">
              <HugeIcon icon={Wallet01Icon} size={28} className="mx-auto mb-2 text-muted-foreground" />
              <p className="mb-1 text-sm font-semibold">No positions yet</p>
              <p className="mb-3 text-sm text-muted-foreground">
                Place your first trade — a belief or a prediction market.
              </p>
              {onNavigate ? (
                <div className="flex justify-center gap-2">
                  <Button type="button" size="sm" onClick={() => onNavigate("belief")}>
                    Belief
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => onNavigate("predictions")}>
                    Predictions
                  </Button>
                </div>
              ) : null}
            </CardContent>
          </Card>
        ) : (
          <>
            {actionError ? (
              <p className="mb-2 px-1 text-sm text-destructive">{actionError}</p>
            ) : null}
            {actionSig ? (
              <p className="mb-2 px-1 text-sm text-muted-foreground">
                Claimed —{" "}
                <a
                  href={solscanTxUrl(actionSig, "devnet")}
                  target="_blank"
                  rel="noreferrer"
                  className="underline"
                >
                  view on Solscan
                </a>
              </p>
            ) : null}

            {/* Paper prediction trades — hidden with a real wallet connected. */}
            {!connected && paper.predTrades.length > 0 ? (
              <>
                <h2 className="mb-2 px-1 text-base font-bold">
                  Prediction trades <span className="text-sm font-normal text-muted-foreground">(paper mUSDC · balance {paper.paperUsdc.toFixed(2)})</span>
                </h2>
                <div className="mb-4 flex flex-col gap-2">
                  {paper.predTrades.map((t) => {
                    const v = paperTradeValue(t, byPda);
                    const pnl = v.value !== null ? v.value - t.amountUsdc : null;
                    const up = pnl !== null && pnl >= 0;
                    return (
                      <Card key={t.id} className="py-0">
                        <CardContent className="px-4 py-3.5">
                          <div className="mb-1 flex items-start justify-between gap-2">
                            <span className="min-w-0 flex-1 text-sm font-semibold leading-snug">{t.name}</span>
                            <Badge variant={t.claimed ? "secondary" : v.resolved ? (v.won ? "default" : "secondary") : "outline"}>
                              {t.claimed ? "claimed" : v.resolved ? (v.won ? "won" : "lost") : "open"}
                            </Badge>
                          </div>
                          <div className="mb-1 flex flex-wrap gap-x-3 gap-y-0.5 text-sm tabular-nums">
                            <span className={t.side === "yes" ? "text-emerald-600" : "text-red-500"}>
                              {t.side === "yes" ? "YES" : "NO"} {formatUsdcRaw(t.tokens * 1_000_000)}
                            </span>
                            <span className="text-muted-foreground">in {t.amountUsdc} mUSDC</span>
                            <span className={cn("font-semibold", pnl === null ? "text-muted-foreground" : up ? "text-emerald-600" : "text-red-500")}>
                              {pnl === null ? "value —" : `${up ? "+" : ""}${fmtUsd(pnl)}`}
                            </span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-xs text-muted-foreground">
                              {v.resolved
                                ? "Resolved"
                                : byPda.get(t.pda)
                                  ? liveTimeLeft(byPda.get(t.pda)!, nowMs)
                                  : "Market no longer listed"}
                            </span>
                            {v.resolved && v.won && !t.claimed ? (
                              <Button
                                type="button"
                                size="sm"
                                className="h-8"
                                disabled={actionBusy === `paper-claim:${t.id}`}
                                onClick={() => void claimPaper(t)}
                              >
                                {actionBusy === `paper-claim:${t.id}` ? (
                                  <Loader2Icon className="size-4 animate-spin" />
                                ) : null}
                                Claim {formatUsdcRaw(t.tokens * 1_000_000)} mUSDC
                              </Button>
                            ) : null}
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              </>
            ) : null}

            {/* On-chain burner positions */}
            {onChainRows.length > 0 ? (
              <>
                <Separator className="my-4" />
                <h2 className="mb-2 px-1 text-base font-bold">
                  On-chain <span className="text-sm font-normal text-muted-foreground">(devnet test wallet)</span>
                </h2>
                <div className="flex flex-col gap-2">
                  {onChainRows.map(({ market, pos }) => {
                    const winner = market.state.winner;
                    const won =
                      market.account.resolved &&
                      ((winner === "yes" && pos.yes > 0) || (winner === "no" && pos.no > 0));
                    return (
                      <Card key={market.pda.toBase58()} className="py-0">
                        <CardContent className="px-4 py-3.5">
                          <div className="mb-1 flex items-start justify-between gap-2">
                            <span className="min-w-0 flex-1 text-sm font-semibold leading-snug">{market.name}</span>
                            {market.account.resolved ? (
                              <Badge variant={won ? "default" : "secondary"}>
                                {winner === "yes" ? "YES won" : "NO won"}
                              </Badge>
                            ) : (
                              <Badge variant="outline">{liveTimeLeft(market, nowMs)}</Badge>
                            )}
                          </div>
                          <div className="mb-2 flex gap-3 text-sm tabular-nums">
                            <span className="text-emerald-600">YES {formatUsdcRaw(pos.yes)}</span>
                            <span className="text-red-500">NO {formatUsdcRaw(pos.no)}</span>
                          </div>
                          {won ? (
                            <Button
                              type="button"
                              size="sm"
                              className="h-8"
                              disabled={actionBusy === `claim:${market.pda.toBase58()}`}
                              onClick={() => void claimOnChain(market)}
                            >
                              {actionBusy === `claim:${market.pda.toBase58()}` ? (
                                <Loader2Icon className="size-4 animate-spin" />
                              ) : null}
                              Claim winnings
                            </Button>
                          ) : null}
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              </>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
