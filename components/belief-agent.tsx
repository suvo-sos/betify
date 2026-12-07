"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { solscanTxUrl } from "@pm-amm/sdk";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
    <div className="h-full overflow-y-auto bg-background">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-3 px-3 py-4 sm:px-4">
        {/* Belief input */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <HugeIcon
                icon={ArtificialIntelligence01Icon}
                size={18}
                className="text-primary"
              />
              Bet on what you believe
            </CardTitle>
            <CardDescription>
              Type a belief in plain words. The agent finds the market, picks
              YES or NO, and places the trade.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex gap-2">
              <Input
                value={belief}
                onChange={(e) => setBelief(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void runBelief();
                }}
                placeholder="What do you believe?"
                aria-label="What do you believe?"
              />
              <Button
                type="button"
                className="shrink-0"
                disabled={!belief.trim() || phase === "thinking"}
                onClick={() => void runBelief()}
              >
                {phase === "thinking" ? <Spinner /> : null}
                Ask
              </Button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {SUGGESTIONS.map((s) => (
                <Button
                  key={s}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-full text-xs"
                  onClick={() => setBelief(s)}
                >
                  {s}
                </Button>
              ))}
            </div>

            {!connected ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="secondary" className="tabular-nums">
                  {paper.paperUsdc.toFixed(2)} mUSDC
                </Badge>
                <Badge variant="outline">
                  {canTradeOnChain
                    ? `On-chain ready · ${burnerSol.toFixed(3)} SOL`
                    : "Paper only — faucet capped"}
                </Badge>
              </div>
            ) : null}
          </CardContent>
        </Card>

        {/* Thinking */}
        {phase === "thinking" ? (
          <Card className="py-0">
            <CardContent className="text-muted-foreground flex items-center gap-2 py-3 text-sm">
              <Spinner />
              {thinkingLine}
            </CardContent>
          </Card>
        ) : null}

        {/* Agent read */}
        {parse && phase !== "idle" && phase !== "thinking" ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">Agent read</CardTitle>
              <CardDescription className="flex flex-wrap items-center gap-1.5">
                <Badge variant="secondary">
                  {parse.via === "llm" ? "AI" : "Keyword"}
                </Badge>
                <Badge variant="outline">
                  {Math.round(parse.confidence * 100)}% confident
                </Badge>
                <Badge variant={parse.side === "yes" ? "default" : "outline"}>
                  {parse.side === "yes" ? "YES" : "NO"}
                </Badge>
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-1 text-sm">
              <p>&ldquo;{belief.trim()}&rdquo;</p>
              {parse.marketName ? (
                <p className="text-muted-foreground">
                  Matches{" "}
                  <span className="text-foreground font-semibold">
                    {parse.marketName}
                  </span>
                </p>
              ) : null}
              <p className="text-muted-foreground">{parse.reason}</p>
            </CardContent>
          </Card>
        ) : null}

        {/* Matched market + trade */}
        {phase === "matched" && market && parse ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-base leading-snug">
                {market.name}
              </CardTitle>
              <CardDescription className="flex items-center gap-1">
                <HugeIcon icon={Clock01Icon} size={13} />
                {liveTimeLeft(market, nowMs)}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-2">
                <Card className="gap-0 py-0 shadow-none">
                  <CardContent className="flex flex-col items-center gap-1 p-3">
                    <Badge variant={parse.side === "yes" ? "default" : "outline"}>
                      YES
                    </Badge>
                    <span className="text-lg font-bold tabular-nums">
                      {Math.round(market.state.price * 100)}%
                    </span>
                  </CardContent>
                </Card>
                <Card className="gap-0 py-0 shadow-none">
                  <CardContent className="flex flex-col items-center gap-1 p-3">
                    <Badge variant={parse.side === "no" ? "default" : "outline"}>
                      NO
                    </Badge>
                    <span className="text-lg font-bold tabular-nums">
                      {100 - Math.round(market.state.price * 100)}%
                    </span>
                  </CardContent>
                </Card>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label
                  htmlFor="belief-amount"
                  className="text-muted-foreground text-xs"
                >
                  Amount (paper mUSDC)
                </Label>
                <Input
                  id="belief-amount"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) =>
                    setAmount(e.target.value.replace(/[^0-9.]/g, ""))
                  }
                  placeholder="5"
                />
              </div>

              {quote && amountRaw > 0 ? (
                <Card className="gap-0 py-0 shadow-none">
                  <CardContent className="flex flex-col gap-2 p-3 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">You buy</span>
                      <span className="font-semibold tabular-nums">
                        ~{formatUsdcRaw(quote.out)}{" "}
                        {parse.side === "yes" ? "YES" : "NO"} @ {sidePct}%
                      </span>
                    </div>
                    <Separator />
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">Fee (2%)</span>
                      <span className="tabular-nums">
                        {formatUsdcRaw(quote.fee)} mUSDC
                      </span>
                    </div>
                  </CardContent>
                </Card>
              ) : null}

              {error ? (
                <Alert variant="destructive">
                  <AlertTitle>Trade failed</AlertTitle>
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              ) : null}

              <div className="flex flex-col gap-2">
                <Button
                  type="button"
                  size="lg"
                  disabled={!quote || busy || amountRaw <= 0 || !canTradeOnChain}
                  onClick={() => void placeOnChain()}
                >
                  {busy ? <Spinner /> : null}
                  {canTradeOnChain
                    ? `Place trade on-chain — ${parse.side === "yes" ? "YES" : "NO"} ${amount || "…"} mUSDC`
                    : "Place trade on-chain — no SOL for fees"}
                </Button>

                {!connected && canTradeOnChain ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    disabled={!quote || busy || amountRaw <= 0}
                    onClick={() => placePaper()}
                  >
                    or place a paper trade instead
                  </Button>
                ) : !connected ? (
                  <>
                    <Alert>
                      <AlertTitle>No SOL for fees</AlertTitle>
                      <AlertDescription>
                        Your test wallet has {burnerSol.toFixed(3)} SOL and the
                        faucet hit its daily cap, so no on-chain transaction
                        can be sent right now.
                      </AlertDescription>
                    </Alert>
                    <Button
                      type="button"
                      variant="outline"
                      size="lg"
                      disabled={!quote || busy || amountRaw <= 0}
                      onClick={() => placePaper()}
                    >
                      Place paper trade instead —{" "}
                      {parse.side === "yes" ? "YES" : "NO"} {amount || "…"} mUSDC
                    </Button>
                  </>
                ) : null}

                <Button
                  type="button"
                  variant="outline"
                  onClick={() => openCreate()}
                >
                  <HugeIcon icon={PlusSignIcon} size={14} />
                  Create a new market
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : null}

        {/* No match */}
        {phase === "no-match" && parse ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">No matching market</CardTitle>
              <CardDescription>
                Nothing live matches that belief yet. Creating needs SOL for
                fees
                {canTradeOnChain
                  ? " — your test wallet has some."
                  : " — your test wallet has none right now."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button
                type="button"
                disabled={!canTradeOnChain}
                onClick={() => openCreate()}
              >
                <HugeIcon icon={PlusSignIcon} size={14} />
                Create this market
              </Button>
            </CardContent>
          </Card>
        ) : null}

        {/* Done */}
        {phase === "done" && (placed || onChainSig) ? (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Badge variant="default">Placed</Badge>
                {placed ? "Paper trade" : "On-chain trade"}
              </CardTitle>
              <CardDescription>
                {placed
                  ? `${formatUsdcRaw(placed.tokens * 1_000_000)} ${placed.side === "yes" ? "YES" : "NO"} on “${placed.name}”.`
                  : "Your trade was sent to devnet."}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <p className="text-muted-foreground text-sm">
                {placed && !connected
                  ? `Paper balance now ${paper.paperUsdc.toFixed(2)} mUSDC.`
                  : "Check the Predictions view for your position."}
              </p>
              <div className="flex flex-wrap gap-2">
                {onChainSig ? (
                  <Button type="button" variant="outline" size="sm" asChild>
                    <a
                      href={solscanTxUrl(onChainSig, "devnet")}
                      target="_blank"
                      rel="noreferrer"
                    >
                      View on Solscan
                    </a>
                  </Button>
                ) : null}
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
              </div>
            </CardContent>
          </Card>
        ) : null}

        {/* Recent paper trades */}
        {!connected && recentBeliefTrades.length > 0 ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">Recent belief trades</CardTitle>
            </CardHeader>
            <CardContent>
              <ItemGroup>
                {recentBeliefTrades.map((t, i) => (
                  <Fragment key={t.id}>
                    {i > 0 ? <ItemSeparator /> : null}
                    <Item size="sm" className="px-0">
                      <ItemMedia>
                        <Badge
                          variant={t.side === "yes" ? "default" : "secondary"}
                        >
                          {t.side === "yes" ? "YES" : "NO"}
                        </Badge>
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle className="truncate">{t.name}</ItemTitle>
                        <ItemDescription className="tabular-nums">
                          {formatUsdcRaw(t.tokens * 1_000_000)} ·{" "}
                          {t.amountUsdc} mUSDC
                        </ItemDescription>
                      </ItemContent>
                    </Item>
                  </Fragment>
                ))}
              </ItemGroup>
            </CardContent>
          </Card>
        ) : null}
      </div>

      {/* Create market dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Create this market</DialogTitle>
            <DialogDescription>
              Your belief becomes a YES/NO market on devnet. You&apos;ll
              resolve it yourself when it ends.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="create-question">Question</Label>
              <Input id="create-question" value={createQuestion} readOnly />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="create-duration">Duration</Label>
              <Select
                value={String(durationSecs)}
                onValueChange={(v) => setDurationSecs(Math.max(3600, Number(v)))}
              >
                <SelectTrigger id="create-duration" className="w-full">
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

            <p className="text-muted-foreground text-xs">
              Starts at 50% YES · 50 mUSDC liquidity, funded from your test
              wallet.
            </p>

            <MarketImageField
              value={createImageUrl}
              onChange={setCreateImageUrl}
              disabled={createSig !== null}
            />

            {createError ? (
              <Alert variant="destructive">
                <AlertTitle>Couldn&apos;t create the market</AlertTitle>
                <AlertDescription>{createError}</AlertDescription>
              </Alert>
            ) : null}

            {gateChecking ? (
              <Alert>
                <AlertTitle className="flex items-center gap-2">
                  <Spinner />
                  Reviewing
                </AlertTitle>
                <AlertDescription>
                  The gatekeeper is checking your market.
                </AlertDescription>
              </Alert>
            ) : null}

            {gateRejection ? (
              <Alert variant="destructive">
                <AlertTitle>Rejected by the gatekeeper</AlertTitle>
                <AlertDescription>{gateRejection}</AlertDescription>
              </Alert>
            ) : null}

            {burnerReady && burner.balances && burner.balances.sol < 0.05 ? (
              <Alert>
                <AlertTitle>Not enough SOL</AlertTitle>
                <AlertDescription>
                  Creating a market costs ~0.04 SOL in fees — your test wallet
                  has {burner.balances.sol.toFixed(3)} SOL and the faucet is
                  capped.
                </AlertDescription>
              </Alert>
            ) : null}

            {createSig ? (
              <div className="flex flex-col gap-2">
                <p className="text-muted-foreground text-sm">
                  Market created
                  {createMarketId !== null ? ` (#${createMarketId})` : ""}.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="sm" asChild>
                    <a
                      href={solscanTxUrl(createSig, "devnet")}
                      target="_blank"
                      rel="noreferrer"
                    >
                      View on Solscan
                    </a>
                  </Button>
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
                </div>
              </div>
            ) : null}

            <Button
              type="button"
              size="lg"
              disabled={
                !burnerReady ||
                createBusy ||
                !canCreateMarket ||
                createSig !== null
              }
              onClick={() => void createMarket()}
            >
              {createBusy || gateChecking ? <Spinner /> : null}
              {gateChecking
                ? "Reviewing…"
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
