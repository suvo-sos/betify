"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { PublicKey } from "@solana/web3.js";
import { solscanTxUrl } from "@pm-amm/sdk";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Wallet01Icon } from "@hugeicons/core-free-icons";
import { HugeIcon } from "@/components/huge-icon";
import { useWallet } from "@solana/wallet-adapter-react";
import type { PmAmmClient } from "@pm-amm/sdk";
import { useBurnerWallet } from "@/lib/useBurnerWallet";
import {
  createClientFromWalletAdapter,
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
  paperTradeValue,
  refundPaperPredictionTrade,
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

/** One row from GET /api/payouts — a winner's on-chain payout. */
interface PayoutRow {
  marketId: string;
  question: string;
  side: string;
  shares: number;
  payoutUsdc: number;
  claimed: boolean;
}

type AccountId = "wallet" | "trading";

interface Account {
  id: AccountId;
  label: string;
  publicKey: PublicKey;
  client: PmAmmClient;
}

/** One on-chain position, tagged with the account that holds it. */
interface AccountPosition {
  market: LiveMarket;
  pos: MarketPosition;
  account: AccountId;
}

/**
 * Positions — one dashboard for everything the user holds, whichever
 * wallet they are on: the paper book (trading account, mUSDC) and the
 * on-chain positions of BOTH accounts — the connected wallet and the
 * app's devnet trading account. Nothing is hidden behind "are you
 * connected": every position shows its status and where it lives.
 */
export function PositionsView({
  onNavigate,
}: {
  onNavigate?: (view: "predictions") => void;
}) {
  const paper = useBetifyPaper();
  // Both books are always shown. A connected wallet used to hide the
  // paper book, which made positions vanish from this page the moment
  // someone logged in; the paper trades are the user's positions too,
  // so they stay listed next to the on-chain ones.
  const wallet = useWallet();
  const burner = useBurnerWallet({ storageKey: "betify-burner" });
  // Live clock for the market countdowns (absolute on-chain end time —
  // same live countdown every user sees).
  const nowMs = useNow();
  const [markets, setMarkets] = useState<LiveMarket[]>([]);
  const [resolved, setResolved] = useState<LiveMarket[]>([]);
  const [accountPositions, setAccountPositions] = useState<
    { id: AccountId; positions: Map<string, MarketPosition> }[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSig, setActionSig] = useState<string | null>(null);

  const burnerPublicKey = burner.publicKey;
  const burnerClient = burner.client;
  const walletClient = useMemo(
    () => createClientFromWalletAdapter(wallet),
    // The adapter object is re-created on every render; its parts are not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [wallet.publicKey, wallet.signTransaction, wallet.signAllTransactions],
  );

  // Every account worth reading: the connected wallet (it can hold devnet
  // positions if the user switched networks) and the app's trading
  // account. Both are read with the same code path.
  const accounts = useMemo(() => {
    const list: Account[] = [];
    if (wallet.publicKey && walletClient) {
      list.push({
        id: "wallet",
        label: "Connected wallet",
        publicKey: wallet.publicKey,
        client: walletClient,
      });
    }
    if (burnerPublicKey && burnerClient) {
      list.push({
        id: "trading",
        label: "Trading account",
        publicKey: burnerPublicKey,
        client: burnerClient,
      });
    }
    return list;
  }, [wallet.publicKey, walletClient, burnerPublicKey, burnerClient]);
  // D1 verdicts (YES/NO/cancel) for recently ended markets, from GET
  // /api/markets/recent — settles paper trades whose market was
  // decided by the agent but never settled on-chain (see
  // paperTradeValue). Keyed by market PDA.
  const [dbVerdicts, setDbVerdicts] = useState<Map<string, "yes" | "no" | "cancel">>(new Map());
  // Your winnings: on-chain payouts computed after each verdict
  // (payout = winning-side shares, each token worth 1 mUSDC).
  const [payouts, setPayouts] = useState<(PayoutRow & { account: AccountId })[]>([]);

  const loadAll = useCallback(async () => {
    try {
      const client = getReadOnlyClient();
      const [live, res] = await Promise.all([
        fetchLiveMarkets(client),
        fetchResolvedMarkets(client),
      ]);
      setMarkets(live);
      setResolved(res);
      const all = [...live, ...res];
      // Read every account's positions, not just the trading account:
      // the page shows both books whatever wallet the user is on.
      const read = await Promise.all(
        accounts.map(async (a) => ({
          id: a.id,
          positions: await fetchPositions(client, all, a.publicKey),
        })),
      );
      setAccountPositions(read);
    } catch {
      // keep last data on a failed poll
    } finally {
      setLoading(false);
    }
    // D1 verdicts + payouts, on the same 20s poll: a market the agent
    // resolved while this page is open must settle paper trades and
    // show its payout without a reload.
    try {
      const res = await fetch(`/api/markets/recent?scope=all&limit=20`);
      if (res.ok) {
        const data = (await res.json()) as {
          markets?: { marketId: string; resolved: boolean; verdict: string | null }[];
        };
        const map = new Map<string, "yes" | "no" | "cancel">();
        for (const row of data.markets ?? []) {
          if (row.resolved && (row.verdict === "yes" || row.verdict === "no" || row.verdict === "cancel")) {
            map.set(row.marketId, row.verdict);
          }
        }
        setDbVerdicts(map);
      }
    } catch {
      // keep last verdicts on a failed poll
    }
    // Payouts are per user, so ask once per account and tag each row.
    try {
      const perAccount = await Promise.all(
        accounts.map(async (a) => {
          const res = await fetch(
            `/api/payouts?user=${encodeURIComponent(a.publicKey.toBase58())}`,
          );
          if (!res.ok) return [];
          const data = (await res.json()) as { payouts?: PayoutRow[] };
          return (data.payouts ?? []).map((row) => ({ ...row, account: a.id }));
        }),
      );
      setPayouts(perAccount.flat());
    } catch {
      // keep last payouts on a failed poll
    }
  }, [accounts]);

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
      const v = paperTradeValue(t, byPda, dbVerdicts);
      if (v.value !== null) {
        openValue += v.value;
        known = true;
      }
    }
    const value = paper.paperUsdc + openValue;
    return { value, pnl: value - 1000, openValue, known };
  }, [paper.predTrades, paper.paperUsdc, byPda, dbVerdicts]);

  const grandPnl = predValuation.pnl;

  const onChainRows = useMemo(() => {
    const rows: AccountPosition[] = [];
    for (const entry of accountPositions) {
      for (const [key, pos] of entry.positions) {
        const market = byPda.get(key);
        if (market && (pos.yes > 0 || pos.no > 0)) {
          rows.push({ market, pos, account: entry.id });
        }
      }
    }
    return rows;
  }, [accountPositions, byPda]);

  const accountLabel = (id: AccountId) =>
    id === "wallet" ? "Connected wallet" : "Trading account";

  async function claimPaper(trade: PaperPredictionTrade, refund = false) {
    const key = `paper-claim:${trade.id}`;
    setActionBusy(key);
    setActionError(null);
    try {
      if (refund) refundPaperPredictionTrade(trade.id);
      else claimPaperPredictionTrade(trade.id);
      paper.refresh();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(null);
    }
  }

  /** Claim with the account that owns the position: the connected
   *  wallet signs for its own positions, the trading account for its. */
  async function claimOnChain(market: LiveMarket, accountId: AccountId) {
    const account = accounts.find((a) => a.id === accountId);
    if (!account) return;
    const key = `claim:${accountId}:${market.pda.toBase58()}`;
    setActionBusy(key);
    setActionError(null);
    setActionSig(null);
    try {
      const sig = await account.client.send.claimWinnings(market.pda);
      setActionSig(sig);
      // Mark the D1 payout row claimed too — the on-chain claim does
      // not touch D1, and without this "Your winnings" keeps showing
      // the payout as unclaimed after it was already paid.
      await fetch("/api/payouts/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          marketId: market.pda.toBase58(),
          user: account.publicKey.toBase58(),
        }),
      }).catch((e) => console.error("payout claim mark failed", e));
      if (accountId === "trading") await burner.refresh();
      await loadAll();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(null);
    }
  }

  /**
   * Claim a payout from the "Your winnings" block: the payout row only
   * carries the market PDA, so claim by PDA directly. After the tx
   * succeeds, mark the payout claimed in D1 so it never shows as
   * unclaimed again.
   */
  async function claimPayout(payout: PayoutRow & { account: AccountId }) {
    const account = accounts.find((a) => a.id === payout.account);
    if (!account) return;
    const key = `claim:${payout.account}:${payout.marketId}`;
    setActionBusy(key);
    setActionError(null);
    setActionSig(null);
    try {
      const sig = await account.client.send.claimWinnings(
        new PublicKey(payout.marketId),
      );
      setActionSig(sig);
      await fetch("/api/payouts/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          marketId: payout.marketId,
          user: account.publicKey.toBase58(),
        }),
      }).catch((e) => console.error("payout claim mark failed", e));
      if (payout.account === "trading") await burner.refresh();
      await loadAll();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(null);
    }
  }

  const hasAnything =
    paper.predTrades.length > 0 || onChainRows.length > 0 || payouts.length > 0;

  return (
    <div className="h-full overflow-y-auto bg-background px-3 py-4 sm:px-4">
      <div className="mx-auto w-full max-w-2xl">
        <div className="mb-3 flex items-center gap-2 px-1">
          <h2 className="flex-1 text-base font-bold">Positions</h2>
          <Badge variant="secondary">paper + devnet</Badge>
        </div>

        {/* Totals — the paper book, always shown. */}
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

        <p className="mb-3 px-1 text-xs text-muted-foreground">
          Paper trades and on-chain positions both count as your positions —
          the paper book is the fallback while devnet SOL is unavailable.
        </p>

        {loading && !hasAnything ? (
          <p className="px-1 text-sm text-muted-foreground">Loading positions…</p>
        ) : !hasAnything ? (
          <Card className="py-0">
            <CardContent className="px-4 py-6 text-center">
              <HugeIcon icon={Wallet01Icon} size={28} className="mx-auto mb-2 text-muted-foreground" />
              <p className="mb-1 text-sm font-semibold">No positions yet</p>
              <p className="mb-3 text-sm text-muted-foreground">
                Place your first trade on a prediction market.
              </p>
              {onNavigate ? (
                <Button type="button" size="sm" onClick={() => onNavigate("predictions")}>
                  Browse markets
                </Button>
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

            {/* Your winnings: on-chain payouts computed after each
                market's verdict (payout = winning-side shares, each
                token worth 1 mUSDC). One tap claims on-chain; the row
                is then marked claimed in D1 and never shows as
                unclaimed again. */}
            {payouts.length > 0 ? (
              <div className="mb-4">
                <h2 className="mb-2 px-1 text-base font-bold">Your winnings</h2>
                <div className="flex flex-col gap-2">
                  {payouts.map((payout) => (
                    <Card
                      key={`${payout.account}:${payout.marketId}:${payout.side}`}
                      className="py-0"
                    >
                      <CardContent className="flex items-center justify-between gap-2 px-4 py-3">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold leading-snug">
                            {payout.question}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {payout.side === "yes" ? "YES" : "NO"} won ·{" "}
                            {payout.shares.toFixed(2)} shares ·{" "}
                            <span className="font-semibold text-emerald-600">
                              ${payout.payoutUsdc.toFixed(2)}
                            </span>
                          </p>
                          <p className="mt-0.5 text-[11px] text-muted-foreground">
                            {accountLabel(payout.account)}
                          </p>
                        </div>
                        {payout.claimed ? (
                          <Badge variant="secondary">Claimed</Badge>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            className="h-8 shrink-0"
                            disabled={
                              actionBusy ===
                              `claim:${payout.account}:${payout.marketId}`
                            }
                            onClick={() => void claimPayout(payout)}
                          >
                            {actionBusy ===
                            `claim:${payout.account}:${payout.marketId}` ? (
                              <Loader2Icon className="size-4 animate-spin" />
                            ) : null}
                            Claim ${payout.payoutUsdc.toFixed(2)}
                          </Button>
                        )}
                      </CardContent>
                    </Card>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Paper prediction trades — always listed. */}
            {paper.predTrades.length > 0 ? (
              <>
                <h2 className="mb-2 px-1 text-base font-bold">
                  Prediction trades <span className="text-sm font-normal text-muted-foreground">(paper mUSDC · balance {paper.paperUsdc.toFixed(2)})</span>
                </h2>
                <div className="mb-4 flex flex-col gap-2">
                  {paper.predTrades.map((t) => {
                    const v = paperTradeValue(t, byPda, dbVerdicts);
                    const pnl = v.value !== null ? v.value - t.amountUsdc : null;
                    const up = pnl !== null && pnl >= 0;
                    return (
                      <Card key={t.id} className="py-0">
                        <CardContent className="px-4 py-3.5">
                          <div className="mb-1 flex items-start justify-between gap-2">
                            <span className="min-w-0 flex-1 text-sm font-semibold leading-snug">{t.name}</span>
                            <Badge variant={t.claimed ? "secondary" : v.resolved ? (v.won ? "default" : "secondary") : "outline"}>
                              {t.claimed ? "claimed" : v.resolved ? (v.cancelled ? "cancelled" : v.won ? "won" : "lost") : "open"}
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
                            <span className="whitespace-nowrap text-xs text-muted-foreground">
                              {v.resolved
                                ? v.cancelled
                                  ? "Cancelled"
                                  : "Resolved"
                                : byPda.get(t.pda)
                                  ? liveTimeLeft(byPda.get(t.pda)!, nowMs)
                                  : "Value at entry price — market not in the live list"}
                            </span>
                            {v.resolved && (v.won || v.cancelled) && !t.claimed ? (
                              <Button
                                type="button"
                                size="sm"
                                className="h-8"
                                disabled={actionBusy === `paper-claim:${t.id}`}
                                onClick={() => void claimPaper(t, v.cancelled)}
                              >
                                {actionBusy === `paper-claim:${t.id}` ? (
                                  <Loader2Icon className="size-4 animate-spin" />
                                ) : null}
                                {v.cancelled
                                  ? `Refund ${formatUsdcRaw(t.amountUsdc * 1_000_000)} mUSDC`
                                  : `Claim ${formatUsdcRaw(t.tokens * 1_000_000)} mUSDC`}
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
                  On-chain <span className="text-sm font-normal text-muted-foreground">(connected wallet + trading account)</span>
                </h2>
                <div className="flex flex-col gap-2">
                  {onChainRows.map(({ market, pos, account }) => {
                    const winner = market.state.winner;
                    const won =
                      market.account.resolved &&
                      ((winner === "yes" && pos.yes > 0) || (winner === "no" && pos.no > 0));
                    const busyKey = `claim:${account}:${market.pda.toBase58()}`;
                    return (
                      <Card
                        key={`${account}:${market.pda.toBase58()}`}
                        className="py-0"
                      >
                        <CardContent className="px-4 py-3.5">
                          <div className="mb-1 flex items-start justify-between gap-2">
                            <span className="min-w-0 flex-1 text-sm font-semibold leading-snug">{market.name}</span>
                            {market.account.resolved ? (
                              <Badge variant={won ? "default" : "secondary"}>
                                {winner === "yes"
                                  ? "YES won"
                                  : winner === "no"
                                    ? "NO won"
                                    : "Resolved"}
                              </Badge>
                            ) : (
                              <Badge variant="outline">{liveTimeLeft(market, nowMs)}</Badge>
                            )}
                          </div>
                          <div className="mb-1 flex gap-3 text-sm tabular-nums">
                            <span className="text-emerald-600">YES {formatUsdcRaw(pos.yes)}</span>
                            <span className="text-red-500">NO {formatUsdcRaw(pos.no)}</span>
                          </div>
                          <p className="mb-2 text-[11px] text-muted-foreground">
                            {accountLabel(account)}
                          </p>
                          {won ? (
                            <Button
                              type="button"
                              size="sm"
                              className="h-8"
                              disabled={actionBusy === busyKey}
                              onClick={() => void claimOnChain(market, account)}
                            >
                              {actionBusy === busyKey ? (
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
