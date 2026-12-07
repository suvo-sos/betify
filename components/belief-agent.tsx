"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { solscanTxUrl } from "@pm-amm/sdk";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ArtificialIntelligence01Icon,
  Clock01Icon,
  PlusSignIcon,
  Wallet01Icon,
} from "@hugeicons/core-free-icons";
import { HugeIcon } from "@/components/huge-icon";
import { MarketImageField } from "@/components/market-image-field";
import { useWallet } from "@solana/wallet-adapter-react";
import { useBurnerWallet } from "@/lib/useBurnerWallet";
import {
  fetchLiveMarkets,
  formatUsdcRaw,
  getReadOnlyClient,
  liveTimeLeft,
  toRawUsdc,
  type LiveMarket,
  useNow,
} from "@/lib/pm-amm";
import { minOutput, quoteSwap } from "@/lib/pm-amm-helpers";
import { parseBelief, type BeliefParse } from "@/lib/belief-agent";
import { gatekeepMarket } from "@/lib/gatekeeper";
import {
  placePaperPredictionTrade,
  useBetifyPaper,
  type PaperPredictionTrade,
} from "@/lib/betify-paper";
import { cn } from "@/lib/utils";

type Phase = "idle" | "thinking" | "matched" | "no-match" | "done";

const SUGGESTIONS = [
  "SOL goes above $70 this week",
  "India wins the World Cup",
  "BTC closes above $50,000",
];

/**
 * Belief → trade: type what you believe, the agent finds the market,
 * sizes the trade and places it. Paper trade by default (always works,
 * no SOL needed); on-chain via the burner wallet when it has SOL.
 */
export function BeliefAgent({
  onNavigate,
}: {
  onNavigate?: (view: "predictions" | "positions") => void;
}) {
  const burner = useBurnerWallet({ storageKey: "betify-burner" });
  const paper = useBetifyPaper();
  // A real wallet connected via the adapter (Phantom / Solflare /
  // MetaMask) hides all paper trading UI — paper is only for users
  // who skipped login. The burner wallet does NOT count here.
  const { connected } = useWallet();
  // Live clock for the matched-market countdown (absolute on-chain end
  // time — same live countdown every user sees).
  const nowMs = useNow();
  const [belief, setBelief] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [thinkingLine, setThinkingLine] = useState("");
  const [parse, setParse] = useState<BeliefParse | null>(null);
  const [market, setMarket] = useState<LiveMarket | null>(null);
  const [markets, setMarkets] = useState<LiveMarket[]>([]);
  const [marketsLoaded, setMarketsLoaded] = useState(false);
  const [amount, setAmount] = useState("5");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [placed, setPlaced] = useState<PaperPredictionTrade | null>(null);
  const [onChainSig, setOnChainSig] = useState<string | null>(null);

  // Create-market form (shown when no live market matches, and on
  // demand from the matched phase too — the user can always create).
  const [createOpen, setCreateOpen] = useState(false);
  const [durationSecs, setDurationSecs] = useState(86400);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createSig, setCreateSig] = useState<string | null>(null);
  // Cover image for the new market (Cloudinary upload or pasted link),
  // optional. Sent with the record POST when the market is created.
  const [createImageUrl, setCreateImageUrl] = useState<string | null>(null);
  const [gateChecking, setGateChecking] = useState(false);
  const [gateRejection, setGateRejection] = useState<string | null>(null);
  const [createMarketId, setCreateMarketId] = useState<number | null>(null);

  const burnerReady = burner.status === "ready";
  const burnerPublicKey = burner.publicKey;
  const burnerSol = burner.balances?.sol ?? 0;
  const canTradeOnChain = burnerReady && burner.client !== null && burnerSol >= 0.005;
  const canCreateMarket =
    burnerReady && burner.balances !== null && burner.balances.sol >= 0.05;

  // The question the create dialog is pre-filled with: the market name
  // the agent parsed out of the belief when it has one, else the belief
  // itself. Same question the create flow sends on-chain.
  const createQuestion = useMemo(
    () => (parse?.marketName ?? belief.trim()).slice(0, 64),
    [parse, belief],
  );

  function openCreate() {
    setCreateError(null);
    setCreateSig(null);
    setCreateMarketId(null);
    setGateRejection(null);
    setCreateImageUrl(null);
    setCreateOpen(true);
  }

  // Last time the displayed markets were recorded in D1 (POST
  // /api/markets/seen). Throttle: at most once per 60s, so discovery
  // never spams the DB. Without this, a user who only ever opens
  // Belief leaves the markets they bet on out of D1 entirely, and the
  // scheduled agent-cron would never resolve them or pay winners.
  const lastSeenPostRef = useRef(0);

  const loadMarkets = useCallback(async () => {
    try {
      const live = await fetchLiveMarkets(getReadOnlyClient(), 50);
      setMarkets(live);
      setMarketsLoaded(true);
      if (live.length > 0 && Date.now() - lastSeenPostRef.current >= 60_000) {
        lastSeenPostRef.current = Date.now();
        fetch("/api/markets/seen", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            markets: live.map((m) => ({
              marketId: m.pda.toBase58(),
              question: m.name,
              expiresAt: m.expiresAtMs,
            })),
          }),
        }).catch(() => undefined);
      }
    } catch {
      setMarketsLoaded(false);
    }
  }, []);

  useEffect(() => {
    void loadMarkets();
  }, [loadMarkets]);

  const amountRaw = useMemo(() => {
    const n = parseFloat(amount);
    return Number.isFinite(n) && n > 0 ? toRawUsdc(n) : 0;
  }, [amount]);

  const quote = useMemo(() => {
    if (!market || amountRaw <= 0 || !parse) return null;
    try {
      const dir = parse.side === "yes" ? "usdcToYes" : "usdcToNo";
      return quoteSwap(market.account, dir, amountRaw);
    } catch {
      return null;
    }
  }, [market, parse, amountRaw]);

  async function runBelief() {
    const text = belief.trim();
    if (!text) return;
    setPhase("thinking");
    setError(null);
    setPlaced(null);
    setOnChainSig(null);
    setParse(null);
    setMarket(null);
    setThinkingLine("Reading live markets…");
    if (!marketsLoaded || markets.length === 0) await loadMarkets();
    setThinkingLine("Agent is matching your belief to a market…");
    const names = markets.map((m) => m.name);
    const result = await parseBelief(text, names);
    setParse(result);
    setAmount(String(result.sizeUsdc));
    if (result.marketIndex !== null) {
      setMarket(markets[result.marketIndex]);
      setPhase("matched");
    } else {
      setPhase("no-match");
    }
  }

  function placePaper() {
    if (!market || !parse || !quote || amountRaw <= 0) return;
    setBusy(true);
    setError(null);
    try {
      const amountUsdc = parseFloat(amount);
      const trade = placePaperPredictionTrade({
        pda: market.pda.toBase58(),
        name: market.name,
        side: parse.side,
        amountUsdc,
        tokens: quote.out / 1_000_000,
        entryPricePct: market.state.price * 100,
        source: "belief",
      });
      setPlaced(trade);
      setPhase("done");
      paper.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function placeOnChain() {
    if (!market || !parse || !quote || amountRaw <= 0 || !burner.client) return;
    setBusy(true);
    setError(null);
    setOnChainSig(null);
    try {
      const dir = parse.side === "yes" ? "usdcToYes" : "usdcToNo";
      const sig = await burner.client.send.swap(
        market.pda,
        dir,
        amountRaw,
        minOutput(quote),
      );
      setOnChainSig(sig);
      // Record the bet in D1, exactly like Predictions' buy(): without
      // this row the payout system has no record of the bet, so a
      // Belief winner would never get a payout row — the agent-cron
      // computes payouts from prediction_bets only. Fire-and-forget.
      // shares is the quote's expected output (quote.out), NOT
      // minOutput: minOutput is the 1%-slashed floor the swap accepts,
      // so recording it would understate the payout by ~1% versus
      // what the on-chain claim pays.
      if (burnerPublicKey) {
        void fetch("/api/bets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            marketId: market.pda.toBase58(),
            user: burnerPublicKey.toBase58(),
            side: parse.side,
            amountUsdc: amountRaw / 1e6,
            shares: quote.out / 1e6,
            txSig: sig,
          }),
        }).catch((e) => console.error("bet record failed", e));
      }
      await burner.refresh();
      setPhase("done");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function createMarket() {
    if (!burner.client) return;
    const name = createQuestion;
    if (!name) return;
    // Minimum market duration is 1 hour — nothing shorter.
    if (durationSecs < 3600) {
      setCreateError("Minimum 1 hour.");
      return;
    }
    setCreateBusy(true);
    setCreateError(null);
    setCreateSig(null);
    setCreateMarketId(null);
    setGateRejection(null);
    // 1) Gatekeeper first: an independent AI reads the question and
    // only clear, verifiable YES/NO markets go on-chain. A rejection
    // stops here — nothing is created. Same flow as Predictions.
    setGateChecking(true);
    const verdict = await gatekeepMarket(name);
    setGateChecking(false);
    if (!verdict.approved) {
      setGateRejection(verdict.reason);
      // Record the rejection in D1 anyway: the room never goes
      // on-chain, so it gets a synthetic id and status "rejected" —
      // the gatekeeper's decision is still part of the record.
      if (burnerPublicKey) {
        void fetch("/api/markets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            marketId: `rejected-${burnerPublicKey.toBase58().slice(0, 8)}-${Date.now()}`,
            question: name,
            creator: burnerPublicKey.toBase58(),
            durationSecs,
            imageUrl: createImageUrl ?? undefined,
            gatekeeperApproved: false,
            gatekeeperReason: verdict.reason,
            status: "rejected",
          }),
        }).catch((e) => console.error("record gatekeeper rejection failed", e));
      }
      setCreateBusy(false);
      return;
    }
    // 2) SOL check, then create on-chain.
    if (burner.balances !== null && burner.balances.sol < 0.05) {
      setCreateError(
        "Creating a market costs ~0.04 SOL in fees — not enough SOL in the test wallet.",
      );
      setCreateBusy(false);
      return;
    }
    try {
      const res = await burner.client.send.createMarket({
        name,
        durationSecs,
        initialPriceBps: 5000,
        depositUsdc: 50,
      });
      setCreateSig(res.signature);
      setCreateMarketId(res.marketId);
      // Record the market in D1 (fire-and-forget) so it shows up in
      // Predictions / Recently ended, with the gatekeeper's approval.
      if (burnerPublicKey) {
        void fetch("/api/markets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            marketId: res.marketPda,
            question: name,
            creator: burnerPublicKey.toBase58(),
            durationSecs,
            imageUrl: createImageUrl ?? undefined,
            gatekeeperApproved: verdict.approved,
            gatekeeperReason: verdict.reason,
            status: "live",
          }),
        }).catch((e) => console.error("record market failed", e));
      }
      await burner.refresh();
      await loadMarkets();
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreateBusy(false);
    }
  }

  const recentBeliefTrades = useMemo(
    () => paper.predTrades.filter((t) => t.source === "belief").slice(0, 5),
    [paper.predTrades],
  );

  const sidePct = market
    ? parse?.side === "yes"
      ? Math.round(market.state.price * 100)
      : 100 - Math.round(market.state.price * 100)
    : 0;

  return (
    <div className="h-full overflow-y-auto bg-background px-3 py-4 sm:px-4">
      <div className="mx-auto w-full max-w-2xl">
        <Card className="mb-3 py-0">
          <CardContent className="px-4 py-4">
            <div className="mb-1 flex items-center gap-2">
              <HugeIcon icon={ArtificialIntelligence01Icon} size={20} className="text-primary" />
              <h2 className="text-base font-bold">Bet on what you believe</h2>
            </div>
            <p className="mb-3 text-sm text-muted-foreground">
              Type a belief in plain words. The agent finds the market, picks
              YES or NO, and places the trade.
            </p>
            <div className="flex gap-2">
              <Input
                value={belief}
                onChange={(e) => setBelief(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void runBelief();
                }}
                placeholder="What do you believe?"
                aria-label="What do you believe?"
                className="h-11 rounded-full"
              />
              <Button
                type="button"
                className="h-11 shrink-0 rounded-full px-5"
                disabled={!belief.trim() || phase === "thinking"}
                onClick={() => void runBelief()}
              >
                {phase === "thinking" ? (
                  <Loader2Icon className="size-4 animate-spin" />
                ) : null}
                Ask
              </Button>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {SUGGESTIONS.map((s) => (
                <Button
                  key={s}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 rounded-full text-xs"
                  onClick={() => {
                    setBelief(s);
                  }}
                >
                  {s}
                </Button>
              ))}
            </div>
            {!connected ? (
              <p className="mt-2 text-xs text-muted-foreground">
                Paper mUSDC balance: {paper.paperUsdc.toFixed(2)} ·{" "}
                {canTradeOnChain
                  ? `Test wallet ready (${burnerSol.toFixed(3)} SOL) — trades go on-chain`
                  : "On-chain needs SOL — the faucet hit its daily cap. Paper is the fallback for now."}
              </p>
            ) : null}
          </CardContent>
        </Card>

        {phase === "thinking" ? (
          <Card className="py-0">
            <CardContent className="flex items-center gap-2 px-4 py-3.5 text-sm text-muted-foreground">
              <Loader2Icon className="size-4 animate-spin" />
              {thinkingLine}
            </CardContent>
          </Card>
        ) : null}

        {parse && phase !== "idle" && phase !== "thinking" ? (
          <Card className="mb-3 py-0">
            <CardContent className="px-4 py-3.5">
              <div className="mb-2 flex items-center gap-2">
                <Badge variant="secondary">
                  Agent thinks · {parse.via === "llm" ? "AI" : "keyword match"}
                </Badge>
                <Badge variant="outline">
                  {Math.round(parse.confidence * 100)}% confident
                </Badge>
              </div>
              <p className="mb-1 text-sm">
                <span className="text-muted-foreground">Belief: </span>“{belief.trim()}”
              </p>
              <p className="mb-1 text-sm">
                <span className="text-muted-foreground">Read: </span>
                {parse.side === "yes" ? "the event happens" : "the event does NOT happen"}
                {parse.marketName ? (
                  <>
                    {" "}— matches <span className="font-semibold">{parse.marketName}</span>
                  </>
                ) : null}
              </p>
              <p className="text-sm text-muted-foreground">{parse.reason}</p>
            </CardContent>
          </Card>
        ) : null}

        {phase === "matched" && market && parse ? (
          <Card className="mb-3 py-0">
            <CardContent className="px-4 py-3.5">
              <div className="mb-2 flex items-start justify-between gap-2">
                <span className="min-w-0 flex-1 text-base font-semibold leading-snug">
                  {market.name}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
                  <HugeIcon icon={Clock01Icon} size={13} />
                  {liveTimeLeft(market, nowMs)}
                </span>
              </div>
              <div className="mb-3 flex gap-2">
                <span
                  className={cn(
                    "flex-1 rounded-md px-2.5 py-1.5 text-center",
                    parse.side === "yes" ? "bg-emerald-500/15" : "bg-emerald-500/10",
                  )}
                >
                  <span className="block text-[14.3px] font-medium text-emerald-600">YES</span>
                  <span className="block text-base font-bold tabular-nums text-emerald-600">
                    {Math.round(market.state.price * 100)}%
                  </span>
                </span>
                <span
                  className={cn(
                    "flex-1 rounded-md px-2.5 py-1.5 text-center",
                    parse.side === "no" ? "bg-red-500/15" : "bg-red-500/10",
                  )}
                >
                  <span className="block text-[14.3px] font-medium text-red-500">NO</span>
                  <span className="block text-base font-bold tabular-nums text-red-500">
                    {100 - Math.round(market.state.price * 100)}%
                  </span>
                </span>
              </div>
              <div className="mb-3">
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  Amount (paper mUSDC)
                </label>
                <Input
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
                  placeholder="5"
                />
              </div>
              {quote && amountRaw > 0 ? (
                <div className="mb-3 rounded-md bg-muted px-3 py-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">You buy</span>
                    <span className="font-semibold tabular-nums">
                      ~{formatUsdcRaw(quote.out)} {parse.side === "yes" ? "YES" : "NO"} @ {sidePct}%
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Fee (2%)</span>
                    <span className="tabular-nums">{formatUsdcRaw(quote.fee)} mUSDC</span>
                  </div>
                </div>
              ) : null}
              {error ? <p className="mb-2 text-sm text-destructive">{error}</p> : null}
              <div className="flex flex-col gap-2">
                <Button
                  type="button"
                  className="h-11"
                  disabled={!quote || busy || amountRaw <= 0 || !canTradeOnChain}
                  onClick={() => void placeOnChain()}
                >
                  {busy ? <Loader2Icon className="size-4 animate-spin" /> : null}
                  {canTradeOnChain
                    ? `Place trade on-chain — ${parse.side === "yes" ? "YES" : "NO"} ${amount || "…"} mUSDC`
                    : "Place trade on-chain — no SOL for fees"}
                </Button>
                {!connected && canTradeOnChain ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-11"
                    disabled={!quote || busy || amountRaw <= 0}
                    onClick={() => placePaper()}
                  >
                    or place a paper trade instead
                  </Button>
                ) : !connected ? (
                  <>
                    <p className="text-center text-xs text-muted-foreground">
                      Your test wallet has {burnerSol.toFixed(3)} SOL — the faucet hit its daily
                      cap, so no on-chain transaction can be sent right now.
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-11"
                      disabled={!quote || busy || amountRaw <= 0}
                      onClick={() => placePaper()}
                    >
                      Place paper trade instead — {parse.side === "yes" ? "YES" : "NO"} {amount || "…"} mUSDC
                    </Button>
                  </>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  className="h-11"
                  onClick={() => openCreate()}
                >
                  <HugeIcon icon={PlusSignIcon} size={14} />
                  Create a new market
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : null}

        {phase === "no-match" && parse ? (
          <Card className="mb-3 py-0">
            <CardContent className="px-4 py-3.5">
              <p className="mb-2 text-sm font-semibold">No live market matches that belief yet.</p>
              <p className="mb-3 text-sm text-muted-foreground">
                Create it as a new market on devnet — anyone can trade it once
                it&apos;s live. Creating needs SOL for fees
                {canTradeOnChain ? " (your test wallet has some)." : " (your test wallet has none right now)."}
              </p>
              <Button
                type="button"
                className="h-10"
                disabled={!canTradeOnChain}
                onClick={() => openCreate()}
              >
                <HugeIcon icon={PlusSignIcon} size={14} />
                Create this market
              </Button>
            </CardContent>
          </Card>
        ) : null}

        {phase === "done" && (placed || onChainSig) ? (
          <Card className="mb-3 py-0">
            <CardContent className="px-4 py-3.5">
              <p className="mb-1 text-sm font-semibold">
                {placed
                  ? `Paper trade placed — ${formatUsdcRaw(placed.tokens * 1_000_000)} ${placed.side === "yes" ? "YES" : "NO"} on “${placed.name}”.`
                  : "On-chain trade placed."}
              </p>
              {onChainSig ? (
                <p className="mb-1 text-sm text-muted-foreground">
                  <a
                    href={solscanTxUrl(onChainSig, "devnet")}
                    target="_blank"
                    rel="noreferrer"
                    className="underline"
                  >
                    View on Solscan
                  </a>
                </p>
              ) : null}
              <p className="mb-2 text-sm text-muted-foreground">
                {placed && !connected
                  ? `Paper balance now ${paper.paperUsdc.toFixed(2)} mUSDC.`
                  : "Check the Predictions view for your position."}
              </p>
              {onNavigate ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onNavigate("positions")}
                >
                  <HugeIcon icon={Wallet01Icon} size={14} />
                  View in Positions
                </Button>
              ) : null}
            </CardContent>
          </Card>
        ) : null}

        {!connected && recentBeliefTrades.length > 0 ? (
          <>
            <Separator className="my-4" />
            <h2 className="mb-2 px-1 text-base font-bold">Recent belief trades</h2>
            <div className="flex flex-col gap-2">
              {recentBeliefTrades.map((t) => (
                <Card key={t.id} className="py-0">
                  <CardContent className="flex items-center gap-3 px-4 py-3">
                    <Badge variant={t.side === "yes" ? "default" : "secondary"} className="shrink-0">
                      {t.side === "yes" ? "YES" : "NO"}
                    </Badge>
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{t.name}</span>
                    <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
                      {formatUsdcRaw(t.tokens * 1_000_000)} tokens · {t.amountUsdc} mUSDC
                    </span>
                  </CardContent>
                </Card>
              ))}
            </div>
          </>
        ) : null}
      </div>

      {/* Create market dialog (no-match path, and the matched phase's
          "Create a new market" button) */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Create this market</DialogTitle>
            <DialogDescription>
              Your belief becomes a YES/NO market on devnet. You&apos;ll
              resolve it yourself when it ends.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">Question</label>
              <Input value={createQuestion} readOnly />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">Duration</label>
              <Select
                value={String(durationSecs)}
                onValueChange={(v) => setDurationSecs(Math.max(3600, Number(v)))}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[
                    { label: "1 hour", secs: 3600 },
                    { label: "6 hours", secs: 21600 },
                    { label: "1 day", secs: 86400 },
                    { label: "3 days", secs: 259200 },
                    { label: "7 days", secs: 604800 },
                  ].map((d) => (
                    <SelectItem key={d.secs} value={String(d.secs)}>
                      {d.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs text-muted-foreground">
              Starts at 50% YES · 50 mUSDC liquidity, funded from your test wallet.
            </p>
            <MarketImageField
              value={createImageUrl}
              onChange={setCreateImageUrl}
              disabled={createSig !== null}
            />
            {createError ? <p className="text-sm text-destructive">{createError}</p> : null}
            {gateChecking ? (
              <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                <Loader2Icon className="size-4 animate-spin" />
                Gatekeeper is reviewing your market…
              </p>
            ) : null}
            {gateRejection ? (
              <p className="text-sm text-destructive">
                Gatekeeper rejected this market: {gateRejection}
              </p>
            ) : null}
            {createSig ? (
              <>
                <p className="text-sm text-muted-foreground">
                  Market created{createMarketId !== null ? ` (#${createMarketId})` : ""} —{" "}
                  <a
                    href={solscanTxUrl(createSig, "devnet")}
                    target="_blank"
                    rel="noreferrer"
                    className="underline"
                  >
                    view on Solscan
                  </a>
                </p>
                {onNavigate ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setCreateOpen(false);
                      onNavigate("predictions");
                    }}
                  >
                    View in Predictions
                  </Button>
                ) : null}
              </>
            ) : null}
            {burnerReady && burner.balances && burner.balances.sol < 0.05 ? (
              <p className="text-sm text-amber-600">
                Creating a market costs ~0.04 SOL in fees — your test wallet has{" "}
                {burner.balances.sol.toFixed(3)} SOL and the faucet is capped.
              </p>
            ) : null}
            <Button
              type="button"
              className="h-11"
              disabled={!burnerReady || createBusy || !canCreateMarket || createSig !== null}
              onClick={() => void createMarket()}
            >
              {createBusy || gateChecking ? <Loader2Icon className="size-4 animate-spin" /> : null}
              {gateChecking
                ? "Gatekeeper is reviewing…"
                : createSig
                  ? "Market created"
                  : !burnerReady
                    ? "Setting up test wallet…"
                    : !canCreateMarket
                      ? "Create market — needs SOL"
                      : "Create market"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
