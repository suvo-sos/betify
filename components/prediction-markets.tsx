"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { PublicKey } from "@solana/web3.js";
import { decodeName, solscanTxUrl } from "@pm-amm/sdk";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
  ArrowUpRight01Icon,
  Clock01Icon,
  Pin02Icon,
  PlusSignIcon,
  RefreshIcon,
  Search01Icon,
  Wallet01Icon,
} from "@hugeicons/core-free-icons";
import { HugeIcon } from "@/components/huge-icon";
import { toggleBoardPin, useBoardPlaced } from "@/lib/board";
import { useTouchLayout } from "@/lib/use-touch-layout";
import { useBurnerWallet } from "@/lib/useBurnerWallet";
import { useWallet } from "@solana/wallet-adapter-react";
import {
  placePaperPredictionTrade,
  useBetifyPaper,
  type PaperPredictionTrade,
} from "@/lib/betify-paper";
import {
  fetchLiveMarkets,
  fetchPositions,
  fetchResolvedMarkets,
  formatUsdcRaw,
  getReadOnlyClient,
  liveTimeLeft,
  toRawUsdc,
  type LiveMarket,
  type MarketPosition,
  useNow,
} from "@/lib/pm-amm";
import { fetchMarkets, marketState, minOutput, quoteSwap } from "@/lib/pm-amm-helpers";
import { gatekeepMarket } from "@/lib/gatekeeper";
import { resolveMarketWithAI, type ResolverResult, type ResolverStep } from "@/lib/resolver";
import { ResolverRun } from "@/components/resolver-run";
import { cn } from "@/lib/utils";

const POLL_MS = 20_000; // public devnet RPC rate-limits: poll >= 15s

// The Resolver waits this long after a market ends before it runs —
// the outcome needs time to land in the news before the agent checks.
const RESOLVE_DELAY_MS = 5 * 60 * 1000;

/** True once the 5-minute wait after expiry has passed. */
function resolveDue(expiresAtMs: number): boolean {
  return Date.now() - expiresAtMs >= RESOLVE_DELAY_MS;
}

/** Parse a saved run_trace JSON string back into steps (null if none). */
function parseRunTrace(raw: string | null): ResolverStep[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed.filter(
      (s): s is ResolverStep =>
        typeof s === "object" &&
        s !== null &&
        typeof (s as { kind?: unknown }).kind === "string" &&
        typeof (s as { text?: unknown }).text === "string",
    );
  } catch {
    return null;
  }
}

const DURATIONS: { label: string; secs: number }[] = [
  { label: "1 hour", secs: 3600 },
  { label: "6 hours", secs: 21600 },
  { label: "1 day", secs: 86400 },
  { label: "3 days", secs: 259200 },
  { label: "7 days", secs: 604800 },
];

/** One row from GET /api/markets/recent — an ended market from D1. */
interface RecentEndedRow {
  marketId: string;
  question: string;
  creator: string;
  expiresAt: number;
  resolved: boolean;
  verdict: string | null;
  resolvedAt: number | null;
  runTrace: string | null;
  bettors?: number;
  totalVolumeUsdc?: number;
}

/** One row from GET /api/payouts — a winner's payout for a market. */
interface PayoutRow {
  marketId: string;
  question: string;
  side: string;
  shares: number;
  payoutUsdc: number;
  claimed: boolean;
}

/**
 * A market this user has SEEN in the live list, remembered in localStorage
 * (key betify-seen-markets) so it can show up in "Recently ended" once it
 * expires. marketId is the PDA (base58) — the same key D1 uses — so a
 * market the user created (already in D1) dedupes cleanly. This is
 * deliberately local only: writing every devnet test market anyone
 * watches into D1 would bloat the DB.
 */
interface SeenMarket {
  marketId: string;
  question: string;
  expiresAtMs: number;
}

const SEEN_MARKETS_KEY = "betify-seen-markets";
const SEEN_MARKETS_MAX = 100;

/** Read the seen store; [] on first run, bad data, or private mode. */
function loadSeenMarkets(): SeenMarket[] {
  try {
    const raw = localStorage.getItem(SEEN_MARKETS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is SeenMarket =>
        typeof e === "object" &&
        e !== null &&
        typeof (e as SeenMarket).marketId === "string" &&
        typeof (e as SeenMarket).question === "string" &&
        typeof (e as SeenMarket).expiresAtMs === "number",
    );
  } catch {
    return [];
  }
}

/**
 * Merge freshly seen live markets into the stored list. Fresh entries
 * overwrite stale ones for the same PDA (same absolute on-chain end
 * time, re-read). Newest-ending first, capped — oldest dropped.
 */
function mergeSeenMarkets(prev: SeenMarket[], live: LiveMarket[]): SeenMarket[] {
  const byId = new Map<string, SeenMarket>();
  for (const e of prev) byId.set(e.marketId, e);
  for (const m of live) {
    const pda = m.pda.toBase58();
    byId.set(pda, {
      marketId: pda,
      question: m.name,
      expiresAtMs: m.expiresAtMs,
    });
  }
  return [...byId.values()]
    .sort((a, b) => b.expiresAtMs - a.expiresAtMs)
    .slice(0, SEEN_MARKETS_MAX);
}

/**
 * Prediction markets on the PREDICT pm-AMM (Solana devnet).
 *
 * Trades sign with a burner wallet (lib/burner.ts): a devnet wallet
 * created in the browser and funded with test mUSDC + SOL, so anyone
 * can trade in one tap with no wallet install. DEVNET ONLY — the
 * funds are play money with no real value.
 */
export function PredictionMarkets({
  focusPda,
  onFocusConsumed,
}: {
  /** PDA (base58) of a market to open from the conviction board. */
  focusPda?: string | null;
  onFocusConsumed?: () => void;
} = {}) {
  const burner = useBurnerWallet({ storageKey: "betify-burner" });
  // Real wallet (adapter) — paper trading only shows when this is false.
  const { connected } = useWallet();
  const paper = useBetifyPaper();
  const [boardPlaced, setBoardPlaced] = useBoardPlaced();
  const isTouchLayout = useTouchLayout();
  const [markets, setMarkets] = useState<LiveMarket[]>([]);
  const [resolved, setResolved] = useState<LiveMarket[]>([]);
  const [positions, setPositions] = useState<Map<string, MarketPosition>>(new Map());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Live clock for the countdowns (see lib/pm-amm useNow/liveTimeLeft):
  // derived from the absolute on-chain end time, so every user sees the
  // same live time left. Used ONLY for display; the 20s poll still
  // refreshes prices/state.
  const nowMs = useNow();

  // Trade dialog
  const [selected, setSelected] = useState<LiveMarket | null>(null);
  const [tradeSide, setTradeSide] = useState<"yes" | "no">("yes");
  const [tradeAmount, setTradeAmount] = useState("5");
  const [tradeBusy, setTradeBusy] = useState(false);
  const [tradeError, setTradeError] = useState<string | null>(null);
  const [tradeSig, setTradeSig] = useState<string | null>(null);
  const [paperBusy, setPaperBusy] = useState(false);
  const [paperPlaced, setPaperPlaced] = useState<PaperPredictionTrade | null>(null);

  // Create dialog
  const [createOpen, setCreateOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [durationSecs, setDurationSecs] = useState(86400);
  const [pricePct, setPricePct] = useState("50");
  const [liquidity, setLiquidity] = useState("50");
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createSig, setCreateSig] = useState<string | null>(null);
  const [createMarketId, setCreateMarketId] = useState<number | null>(null);
  // Gatekeeper: an independent AI reviews the question before anything
  // goes on-chain. True while it is checking, and the rejection reason
  // when it says no.
  const [gateChecking, setGateChecking] = useState(false);
  const [gateRejection, setGateRejection] = useState<string | null>(null);

  // Claim / resolve
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSig, setActionSig] = useState<string | null>(null);

  // AI Resolve: the Resolver checks CNN / NYT / Reuters via Firecrawl,
  // then Kilo declares YES, NO or CANCEL. Keyed by market PDA; the
  // result stays visible until the next AI resolve.
  const [aiResolving, setAiResolving] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<
    (ResolverResult & { pda: string }) | null
  >(null);
  const aiResolvingRef = useRef<string | null>(null);
  aiResolvingRef.current = aiResolving;

  // Visible agent runs: the Resolver's steps (agent text, tool calls,
  // tool responses, verdict) keyed by market PDA, so each "Recently
  // ended" row shows its own run live as the steps arrive. runOpen
  // tracks which panels are expanded; runActive is the PDA whose run
  // is currently in progress (manual or auto).
  const [runSteps, setRunSteps] = useState<Record<string, ResolverStep[]>>({});
  const [runOpen, setRunOpen] = useState<Record<string, boolean>>({});
  const [runActive, setRunActive] = useState<string | null>(null);
  const pushStep = useCallback((pda: string, step: ResolverStep) => {
    setRunSteps((prev) => ({ ...prev, [pda]: [...(prev[pda] ?? []), step] }));
    setRunOpen((prev) => ({ ...prev, [pda]: true }));
  }, []);
  // Persist a finished run in D1 so the user can re-open it later from
  // "Recently ended". Fire-and-forget — a failed write never blocks.
  const saveRunTrace = useCallback(
    (pda: string, verdict: "yes" | "no" | "cancel", steps: ResolverStep[]) => {
      void fetch("/api/markets", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          marketId: pda,
          verdict,
          runTrace: JSON.stringify(steps),
        }),
      }).catch(() => undefined);
    },
    [],
  );

  // Auto-resolve: when a market you created expires while you are on
  // this page, the Resolver settles it by itself — no tap needed.
  // PDAs already auto-handled this session, so the 20s poll never
  // re-runs the Resolver on the same market. CANCELLED markets stay
  // expired+unresolved on-chain, so they need their own set too.
  const autoResolvedRef = useRef<Set<string>>(new Set());
  const autoCancelledRef = useRef<Set<string>>(new Set());
  const autoRunningRef = useRef(false);
  const [autoChecking, setAutoChecking] = useState(false);
  const [autoSettled, setAutoSettled] = useState(0);
  const [autoCancelled, setAutoCancelled] = useState(0);

  // Recently ended: ended markets from D1 (table prediction_markets),
  // most recent first. Loaded on mount and refreshed after any resolve.
  const [recentEnded, setRecentEnded] = useState<RecentEndedRow[]>([]);

  // Seen markets: every live market this user has watched, remembered
  // in localStorage so it can appear in "Recently ended" once it
  // expires — D1 only holds markets this burner created, so without
  // this the section is empty for anyone who never created one.
  const [seenMarkets, setSeenMarkets] = useState<SeenMarket[]>(() =>
    loadSeenMarkets(),
  );
  // Persist whenever it changes (the mount write is a harmless
  // round-trip). Never blocks the list on a storage failure.
  useEffect(() => {
    try {
      localStorage.setItem(SEEN_MARKETS_KEY, JSON.stringify(seenMarkets));
    } catch {
      // private mode — the in-memory list still works for this session.
    }
  }, [seenMarkets]);

  // Ended-seen: seen markets whose absolute on-chain end time has passed,
  // that are no longer in the live list, and that are not already in the
  // D1 rows (a market the user created must never show twice). Newest
  // first, top 10. Recomputed every second from the live clock, so a
  // market flips to "ended" the moment its time passes.
  const endedSeen = useMemo(() => {
    const liveIds = new Set(markets.map((m) => m.pda.toBase58()));
    const dbIds = new Set(recentEnded.map((r) => r.marketId));
    return seenMarkets
      .filter(
        (e) =>
          e.expiresAtMs <= nowMs &&
          !liveIds.has(e.marketId) &&
          !dbIds.has(e.marketId),
      )
      .sort((a, b) => b.expiresAtMs - a.expiresAtMs)
      .slice(0, 10);
  }, [seenMarkets, markets, recentEnded, nowMs]);

  // Your winnings: payouts computed by the scheduled agent-cron Worker
  // after each market's verdict (payout = winning-side shares, each
  // token worth 1 mUSDC). Unclaimed first, newest first.
  const [payouts, setPayouts] = useState<PayoutRow[]>([]);

  const burnerPublicKey = burner.publicKey;
  const burnerClient = burner.client;
  const [query, setQuery] = useState("");

  // Last time the displayed markets were recorded in D1 (POST
  // /api/markets/seen). Throttle: at most once per 60s per session,
  // so discovery never spams the DB.
  const lastSeenPostRef = useRef(0);

  // Full discovery: fetchAllMarkets is one heavy getProgramAccounts call
  // (10k+ accounts on devnet), so it runs on mount, on manual Refresh,
  // and after a trade — NOT on every poll.
  const discoverAll = useCallback(
    async (showSpinner = false) => {
      if (showSpinner) setRefreshing(true);
      try {
        const client = getReadOnlyClient();
        const [live, res] = await Promise.all([
          fetchLiveMarkets(client),
          fetchResolvedMarkets(client),
        ]);
        setMarkets(live);
        setResolved(res);
        // Remember what was seen, so expired markets can show up in
        // "Recently ended" later. Silent — never blocks the list.
        setSeenMarkets((prev) => mergeSeenMarkets(prev, live));
        // Record the displayed devnet markets in D1 (source 'seen')
        // so the scheduled agent ends them on time for EVERY user.
        // Fire-and-forget, throttled to once per 60s per session.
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
        setLoadError(null);
        setUpdatedAt(Date.now());
        if (burnerPublicKey) {
          const pos = await fetchPositions(client, [...live, ...res], burnerPublicKey);
          setPositions(pos);
        }
      } catch (e) {
        setLoadError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [burnerPublicKey],
  );

  // Light poll: re-read just the displayed markets in ONE batched call
  // and recompute their prices for `now` (no full discovery).
  const marketsRef = useRef<LiveMarket[]>([]);
  marketsRef.current = markets;
  const resolvedRef = useRef<LiveMarket[]>([]);
  resolvedRef.current = resolved;
  const refreshStates = useCallback(async () => {
    const current = marketsRef.current;
    if (current.length === 0) return;
    try {
      const client = getReadOnlyClient();
      const accounts = await fetchMarkets(
        client,
        current.map((m) => m.pda),
      );
      const now = Math.floor(Date.now() / 1000);
      setMarkets((prev) =>
        prev.map((m, i) => {
          const acc = accounts[i];
          if (!acc) return m;
          return { ...m, account: acc, state: marketState(acc, now) };
        }),
      );
      setUpdatedAt(Date.now());
      if (burnerPublicKey) {
        const pos = await fetchPositions(
          client,
          [...marketsRef.current, ...resolvedRef.current],
          burnerPublicKey,
        );
        setPositions(pos);
      }
    } catch {
      // keep the last prices on a failed poll
    }
  }, [burnerPublicKey]);

  // Ref to loadRecentEnded, assigned once it is defined below (it is
  // declared after this effect in the file). The 20s poll reads it so
  // "Recently ended" updates live — an ended prediction appears for
  // every user without anyone reloading the app.
  const loadRecentEndedRef = useRef<() => Promise<void>>(async () => {});

  // Initial discovery + 20s light polling, paused while the tab is hidden.
  const discoverRef = useRef(discoverAll);
  discoverRef.current = discoverAll;
  const refreshRef = useRef(refreshStates);
  refreshRef.current = refreshStates;
  useEffect(() => {
    void discoverRef.current();
    const tick = () => {
      if (document.visibilityState === "hidden") return;
      void refreshRef.current();
      void loadRecentEndedRef.current();
    };
    const t = setInterval(tick, POLL_MS);
    return () => clearInterval(t);
  }, []);

  /**
   * Auto-resolve: after the market list loads or refreshes, any market
   * this burner wallet created that has now expired gets settled by the
   * Resolver on its own — no tap needed. YES/NO goes through the
   * existing on-chain resolve() path; CANCEL makes no on-chain call
   * (pm-AMM has no on-chain cancel). Runs quietly in the background
   * and never twice for the same market in one session.
   */
  const autoResolveExpired = useCallback(async () => {
    if (autoRunningRef.current) return;
    if (burner.status !== "ready" || !burnerClient || !burnerPublicKey) return;
    // A resolve is one small tx — same SOL floor as a trade. Too low
    // and we leave it for the manual button.
    if (burner.balances !== null && burner.balances.sol < 0.005) return;
    const candidates = marketsRef.current.filter((m) => {
      if (m.account.resolved || !m.state.expired) return false;
      // The agent waits 5 minutes after expiry before it runs — the
      // outcome needs time to land in the news first. Too soon and
      // the market is skipped this poll and picked up later.
      if (!resolveDue(m.account.endTs.toNumber() * 1000)) return false;
      if (!m.account.authority.equals(burnerPublicKey)) return false;
      const pda = m.pda.toBase58();
      if (autoResolvedRef.current.has(pda)) return false;
      if (autoCancelledRef.current.has(pda)) return false;
      if (aiResolvingRef.current === pda) return false;
      return true;
    });
    if (candidates.length === 0) return;
    autoRunningRef.current = true;
    setAutoChecking(true);
    try {
      // One at a time: Firecrawl 429s on rapid calls, and resolves are
      // sequential txs.
      for (const market of candidates) {
        const pda = market.pda.toBase58();
        autoResolvedRef.current.add(pda);
        const steps: ResolverStep[] = [];
        setRunSteps((prev) => ({ ...prev, [pda]: [] }));
        setRunActive(pda);
        try {
          const result = await resolveMarketWithAI(market.name, (step) => {
            steps.push(step);
            pushStep(pda, step);
          });
          setAiResult({ ...result, pda });
          if (result.verdict === "yes" || result.verdict === "no") {
            await resolve(market, result.verdict);
            setAutoSettled((n) => n + 1);
          } else {
            autoCancelledRef.current.add(pda);
            setAutoCancelled((n) => n + 1);
          }
          // Save the run so the user can re-open it from
          // "Recently ended" (also marks the market resolved in D1).
          saveRunTrace(pda, result.verdict, steps);
        } catch {
          // One market failing must not block the rest; the manual
          // AI Resolve button stays as the fallback. Allow a retry on
          // the next poll by dropping it from the handled set.
          autoResolvedRef.current.delete(pda);
        } finally {
          setRunActive(null);
        }
      }
    } finally {
      autoRunningRef.current = false;
      setAutoChecking(false);
    }
  }, [burner.status, burnerClient, burnerPublicKey, burner.balances, resolve, pushStep, saveRunTrace]);

  // Auto-resolve trigger: runs after every market-list change — initial
  // discovery and each 20s poll — so a market that expires while you
  // are on the page settles itself. The callback no-ops when there is
  // nothing expired that you created.
  const autoResolveFnRef = useRef(autoResolveExpired);
  autoResolveFnRef.current = autoResolveExpired;
  useEffect(() => {
    void autoResolveFnRef.current();
  }, [markets]);

  // Search within the shown markets (soonest-ending 50).
  const filteredMarkets = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return markets;
    return markets.filter((m) => m.name.toLowerCase().includes(q));
  }, [markets, query]);

  // ---- trade quote (exact, via the pm-AMM helpers — never hand-rolled) ----
  const amountRaw = useMemo(() => {
    const n = parseFloat(tradeAmount);
    return Number.isFinite(n) && n > 0 ? toRawUsdc(n) : 0;
  }, [tradeAmount]);

  const quote = useMemo(() => {
    if (!selected || amountRaw <= 0) return null;
    try {
      const dir = tradeSide === "yes" ? "usdcToYes" : "usdcToNo";
      return quoteSwap(selected.account, dir, amountRaw);
    } catch {
      return null;
    }
  }, [selected, tradeSide, amountRaw]);

  async function buy() {
    if (!burnerClient || !selected || !quote || amountRaw <= 0) return;
    setTradeBusy(true);
    setTradeError(null);
    setTradeSig(null);
    try {
      const dir = tradeSide === "yes" ? "usdcToYes" : "usdcToNo";
      const sig = await burnerClient.send.swap(
        selected.pda,
        dir,
        amountRaw,
        minOutput(quote),
      );
      setTradeSig(sig);
      // Record the bet in D1 so the payout system knows who bet what:
      // the agent-cron computes each winner's payout from these rows
      // after the verdict. Fire-and-forget — a failed write only logs,
      // it never blocks the trade.
      if (burnerPublicKey) {
        void fetch("/api/bets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            marketId: selected.pda.toBase58(),
            user: burnerPublicKey.toBase58(),
            side: tradeSide,
            amountUsdc: amountRaw / 1e6,
            shares: minOutput(quote) / 1e6,
            txSig: sig,
          }),
        }).catch((e) => console.error("bet record failed", e));
      }
      await burner.refresh();
      await discoverAll();
    } catch (e) {
      setTradeError(e instanceof Error ? e.message : String(e));
    } finally {
      setTradeBusy(false);
    }
  }

  // Paper bet on the selected market — the easy path when no real wallet
  // is connected (no SOL needed). Same math as Belief's placePaper:
  // tokens come from the live pm-AMM quote, entry price is the YES %.
  // The trade lands in localStorage, so it shows in Positions at once
  // (useBetifyPaper listens for the change event there).
  function placePaperTrade() {
    if (!selected || !quote || amountRaw <= 0) return;
    setPaperBusy(true);
    setTradeError(null);
    try {
      const trade = placePaperPredictionTrade({
        pda: selected.pda.toBase58(),
        name: selected.name,
        side: tradeSide,
        amountUsdc: amountRaw / 1e6,
        tokens: quote.out / 1e6,
        entryPricePct: selected.state.price * 100,
        source: "manual",
      });
      setPaperPlaced(trade);
      paper.refresh();
    } catch (e) {
      setTradeError(e instanceof Error ? e.message : String(e));
    } finally {
      setPaperBusy(false);
    }
  }

  async function createMarket() {
    if (!burnerClient) return;
    const name = question.trim();
    const price = parseFloat(pricePct);
    const liq = parseFloat(liquidity);
    if (!name || name.length > 64) {
      setCreateError("Question must be 1–64 characters.");
      return;
    }
    if (!Number.isFinite(price) || price < 1 || price > 99) {
      setCreateError("Initial YES price must be 1–99%.");
      return;
    }
    if (!Number.isFinite(liq) || liq < 1) {
      setCreateError("Liquidity must be at least 1 mUSDC.");
      return;
    }
    setCreateBusy(true);
    setCreateError(null);
    setCreateSig(null);
    setCreateMarketId(null);
    setGateRejection(null);
    // 1) Gatekeeper first: an independent AI reads the question and
    // only clear, verifiable YES/NO markets go on-chain. A rejection
    // stops here — nothing is created.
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
      const res = await burnerClient.send.createMarket({
        name,
        durationSecs,
        initialPriceBps: Math.round(price * 100),
        depositUsdc: liq,
      });
      setCreateSig(res.signature);
      setCreateMarketId(res.marketId);
      // Record the market in D1 (fire-and-forget — a failed write must
      // never block the create flow). market_id is the market PDA: it is
      // the key every on-chain call needs, and the auto-resolver uses it
      // to find this market again after it expires. The gatekeeper's
      // approval + reason go with it, so the creation step is in the
      // agent workflow log too.
      if (burnerPublicKey) {
        void fetch("/api/markets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            marketId: res.marketPda,
            question: name,
            creator: burnerPublicKey.toBase58(),
            durationSecs,
            gatekeeperApproved: verdict.approved,
            gatekeeperReason: verdict.reason,
            status: "live",
          }),
        }).catch((e) => console.error("record market failed", e));
      }
      await burner.refresh();
      await discoverAll();
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreateBusy(false);
    }
  }

  async function claim(market: LiveMarket) {
    if (!burnerClient) return;
    const key = `claim:${market.pda.toBase58()}`;
    setActionBusy(key);
    setActionError(null);
    setActionSig(null);
    try {
      const sig = await burnerClient.send.claimWinnings(market.pda);
      setActionSig(sig);
      await burner.refresh();
      await discoverAll();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(null);
    }
  }

  /**
   * Claim a payout from the "Your winnings" block: the payout row only
   * carries the market PDA (not a LiveMarket), so claim by PDA directly
   * — same on-chain call as claim(). After the tx succeeds, mark the
   * payout claimed in D1 so it never shows as unclaimed again.
   */
  async function claimPayout(payout: PayoutRow) {
    if (!burnerClient || !burnerPublicKey) return;
    const key = `claim:${payout.marketId}`;
    setActionBusy(key);
    setActionError(null);
    setActionSig(null);
    try {
      const sig = await burnerClient.send.claimWinnings(
        new PublicKey(payout.marketId),
      );
      setActionSig(sig);
      await fetch("/api/payouts/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          marketId: payout.marketId,
          user: burnerPublicKey.toBase58(),
        }),
      }).catch((e) => console.error("payout claim mark failed", e));
      await burner.refresh();
      await discoverAll();
      await loadPayouts();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(null);
    }
  }

  /** Manual resolution by the market's creator (no oracle — you pick). */
  async function resolve(market: LiveMarket, side: "yes" | "no") {
    if (!burnerClient) return;
    const key = `resolve:${market.pda.toBase58()}:${side}`;
    setActionBusy(key);
    setActionError(null);
    setActionSig(null);
    try {
      const sig = await burnerClient.send.resolveMarket(market.pda, side);
      setActionSig(sig);
      await discoverAll();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(null);
    }
  }

  /**
   * Recently ended: the SHARED ended list from D1 (scope=all — every
   * creator, including devnet 'seen' markets the app recorded while
   * displaying them), most recent first (limit 10). Silent on failure
   * — the section just stays empty until the DB is reachable. The
   * "AI Resolve" button still only shows for the user's OWN markets
   * (the row's creator is compared to the burner address at render).
   */
  const loadRecentEnded = useCallback(async () => {
    try {
      const res = await fetch(`/api/markets/recent?scope=all&limit=10`);
      if (!res.ok) return;
      const data = (await res.json()) as { markets?: RecentEndedRow[] };
      setRecentEnded(data.markets ?? []);
    } catch {
      // leave the last list (or the empty state) in place
    }
  }, []);
  loadRecentEndedRef.current = loadRecentEnded;

  /**
   * Your winnings: payouts for this burner wallet, computed by the
   * scheduled agent-cron Worker after each market's verdict. Silent on
   * failure — the block just stays empty until the DB is reachable.
   */
  const loadPayouts = useCallback(async () => {
    if (!burnerPublicKey) return;
    try {
      const res = await fetch(
        `/api/payouts?user=${encodeURIComponent(burnerPublicKey.toBase58())}`,
      );
      if (!res.ok) return;
      const data = (await res.json()) as { payouts?: PayoutRow[] };
      setPayouts(data.payouts ?? []);
    } catch {
      // leave the last list (or the empty state) in place
    }
  }, [burnerPublicKey]);

  /**
   * AI Resolve for a market from the "Recently ended" section: fetch its
   * on-chain account by the PDA stored in D1, confirm it is still
   * unresolved, then run the existing aiResolve flow. If the account is
   * gone or already settled on-chain, mark it cancelled in D1 instead.
   */
  async function aiResolveDbRow(row: RecentEndedRow) {
    const pdaStr = row.marketId;
    let pda: PublicKey;
    try {
      pda = new PublicKey(pdaStr);
    } catch {
      return;
    }
    const client = getReadOnlyClient();
    const accounts = await fetchMarkets(client, [pda]);
    const account = accounts[0];
    if (!account || account.resolved) {
      await fetch("/api/markets", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ marketId: pdaStr, verdict: "cancel" }),
      }).catch(() => undefined);
      await loadRecentEnded();
      return;
    }
    const now = Math.floor(Date.now() / 1000);
    const market: LiveMarket = {
      pda,
      account,
      name: decodeName(account.name),
      state: marketState(account, now),
      marketId: account.marketId.toString(),
      expiresAtMs: account.endTs.toNumber() * 1000,
    };
    await aiResolve(market);
  }

  /**
   * AI Resolve: the Resolver (Firecrawl search across CNN / NYT /
   * Reuters, then Kilo) declares the winner. YES/NO goes through the
   * existing on-chain resolveMarket path; CANCEL makes no on-chain call
   * — pm-AMM has no on-chain cancel, so a cancellation is a refund
   * everyone settles off-chain.
   */
  async function aiResolve(market: LiveMarket) {
    const pda = market.pda.toBase58();
    setAiResolving(pda);
    setRunActive(pda);
    setAiResult(null);
    setActionError(null);
    // The run's steps, collected live so the "Recently ended" row shows
    // the agent working, and saved to D1 at the end so the user can
    // re-open the run later.
    const steps: ResolverStep[] = [];
    setRunSteps((prev) => ({ ...prev, [pda]: [] }));
    try {
      const result = await resolveMarketWithAI(market.name, (step) => {
        steps.push(step);
        pushStep(pda, step);
      });
      setAiResult({ ...result, pda });
      if (result.verdict === "yes" || result.verdict === "no") {
        await resolve(market, result.verdict);
      }
      // Record the outcome + the full run in D1 so the market never
      // re-appears as unresolved, and refresh the "Recently ended"
      // section.
      saveRunTrace(pda, result.verdict, steps);
    } finally {
      setAiResolving(null);
      setRunActive(null);
      void loadRecentEnded();
    }
  }

  /**
   * DB auto-resolve: fetchLiveMarkets filters OUT expired markets, so a
   * market that already ended before the page loaded never enters the
   * live list. D1 remembers every market we created — this pass fetches
   * the expired-but-unresolved ones for this burner wallet and settles
   * them with the Resolver, the same way as the live-list pass. Runs
   * once per mount, after the market list loads. Each market is PATCHed
   * in D1 afterwards, so the next load never re-processes it.
   */
  const dbResolveRanRef = useRef(false);
  const autoResolveDbExpired = useCallback(async () => {
    if (autoRunningRef.current) return false;
    if (burner.status !== "ready" || !burnerClient || !burnerPublicKey) return false;
    if (burner.balances !== null && burner.balances.sol < 0.005) return false;
    let rows: { marketId: string; question: string; creator: string; expiresAt: number }[];
    try {
      const res = await fetch(
        `/api/markets/expired?creator=${encodeURIComponent(burnerPublicKey.toBase58())}`,
      );
      if (!res.ok) return false;
      rows = ((await res.json()) as { markets?: typeof rows }).markets ?? [];
    } catch {
      return false;
    }
    if (rows.length === 0) return false;
    autoRunningRef.current = true;
    setAutoChecking(true);
    try {
      const client = getReadOnlyClient();
      // One at a time: Firecrawl 429s on rapid calls, and resolves are
      // sequential txs.
      for (const row of rows) {
        const pdaStr = row.marketId;
        if (autoResolvedRef.current.has(pdaStr)) continue;
        if (autoCancelledRef.current.has(pdaStr)) continue;
        if (aiResolvingRef.current === pdaStr) continue;
        // 5-minute wait after expiry — the outcome needs time to land
        // in the news. Too soon and the market is left for a later
        // pass (not marked handled, so it is retried).
        if (!resolveDue(row.expiresAt)) continue;
        autoResolvedRef.current.add(pdaStr);
        const markDb = (
          verdict: "yes" | "no" | "cancel",
          steps?: ResolverStep[],
        ) => {
          void fetch("/api/markets", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              marketId: pdaStr,
              verdict,
              ...(steps ? { runTrace: JSON.stringify(steps) } : {}),
            }),
          }).catch((e) => console.error("mark market resolved failed", e));
        };
        try {
          // Confirm it is still unresolved on-chain before resolving.
          let pda: PublicKey;
          try {
            pda = new PublicKey(pdaStr);
          } catch {
            markDb("cancel");
            autoCancelledRef.current.add(pdaStr);
            setAutoCancelled((n) => n + 1);
            continue;
          }
          const accounts = await fetchMarkets(client, [pda]);
          const account = accounts[0];
          if (!account || account.resolved) {
            // Gone, or already settled on-chain (e.g. by another device).
            markDb("cancel");
            autoCancelledRef.current.add(pdaStr);
            setAutoCancelled((n) => n + 1);
            continue;
          }
          const now = Math.floor(Date.now() / 1000);
          const market: LiveMarket = {
            pda,
            account,
            name: decodeName(account.name),
            state: marketState(account, now),
            marketId: account.marketId.toString(),
            expiresAtMs: account.endTs.toNumber() * 1000,
          };
          if (!market.state.expired) {
            // Not actually expired yet — leave it for the live-list pass.
            autoResolvedRef.current.delete(pdaStr);
            continue;
          }
          if (!account.authority.equals(burnerPublicKey)) {
            markDb("cancel");
            autoCancelledRef.current.add(pdaStr);
            setAutoCancelled((n) => n + 1);
            continue;
          }
          const steps: ResolverStep[] = [];
          setRunSteps((prev) => ({ ...prev, [pdaStr]: [] }));
          setRunActive(pdaStr);
          try {
            const result = await resolveMarketWithAI(row.question, (step) => {
              steps.push(step);
              pushStep(pdaStr, step);
            });
            setAiResult({ ...result, pda: pdaStr });
            if (result.verdict === "yes" || result.verdict === "no") {
              await resolve(market, result.verdict);
              markDb(result.verdict, steps);
              setAutoSettled((n) => n + 1);
            } else {
              autoCancelledRef.current.add(pdaStr);
              markDb("cancel", steps);
              setAutoCancelled((n) => n + 1);
            }
          } finally {
            setRunActive(null);
          }
        } catch {
          // One market failing must not block the rest; the manual
          // AI Resolve button stays as the fallback. Allow a retry on
          // the next load by dropping it from the handled set.
          autoResolvedRef.current.delete(pdaStr);
        }
      }
    } finally {
      autoRunningRef.current = false;
      setAutoChecking(false);
    }
    return true;
  }, [burner.status, burnerClient, burnerPublicKey, burner.balances, resolve, pushStep]);

  // DB auto-resolve trigger: once per mount, after the market list has
  // loaded and the burner wallet is ready. If the live-list pass is
  // busy at that moment, retry once after 5s instead of skipping it.
  // The "Recently ended" list loads after the DB pass, so settled or
  // cancelled markets show their verdict right away.
  const autoResolveDbFnRef = useRef(autoResolveDbExpired);
  autoResolveDbFnRef.current = autoResolveDbExpired;
  const loadPayoutsRef = useRef(loadPayouts);
  loadPayoutsRef.current = loadPayouts;
  useEffect(() => {
    if (burner.status !== "ready" || loading) return;
    if (dbResolveRanRef.current) return;
    dbResolveRanRef.current = true;
    void autoResolveDbFnRef.current().then((ran) => {
      if (!ran) {
        setTimeout(
          () =>
            void autoResolveDbFnRef
              .current()
              .then(() => {
                void loadRecentEndedRef.current();
                void loadPayoutsRef.current();
              }),
          5000,
        );
      } else {
        void loadRecentEndedRef.current();
        void loadPayoutsRef.current();
      }
    });
  }, [burner.status, loading]);

  // Board focus: tapping a board card navigates here with its PDA —
  // open that market's trade dialog and scroll its row into view.
  // Consumed once (found or not) so the 20s poll never re-opens it.
  useEffect(() => {
    if (!focusPda) return;
    if (loading) return;
    const m = markets.find((mk) => mk.pda.toBase58() === focusPda);
    if (m) {
      setSelected(m);
      setTradeSide("yes");
      setTradeAmount("5");
      setTradeError(null);
      setTradeSig(null);
      requestAnimationFrame(() => {
        document
          .getElementById(`market-${focusPda}`)
          ?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    }
    onFocusConsumed?.();
  }, [focusPda, markets, loading, onFocusConsumed]);

  // Positions joined with their market (live + resolved).
  const positionRows = useMemo(() => {
    const byPda = new Map<string, LiveMarket>();
    for (const m of [...markets, ...resolved]) byPda.set(m.pda.toBase58(), m);
    const rows: { market: LiveMarket; pos: MarketPosition }[] = [];
    for (const [key, pos] of positions) {
      const market = byPda.get(key);
      if (market && (pos.yes > 0 || pos.no > 0)) rows.push({ market, pos });
    }
    return rows;
  }, [markets, resolved, positions]);

  const burnerReady = burner.status === "ready";
  const burnerAddr = burnerPublicKey?.toBase58() ?? "";

  return (
    <div className="h-full overflow-y-auto bg-background px-3 py-4 sm:px-4">
      <div className="mx-auto w-full max-w-2xl">
        {/* Burner wallet — the devnet test wallet that signs trades.
            Only for real-wallet users: paper traders never need it, and
            the faucet cap just shows them a confusing error. */}
        {connected && (
          <Card className="mb-3 py-0">
          <CardContent className="flex items-center gap-3 px-4 py-3">
            <HugeIcon icon={Wallet01Icon} size={20} className="shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">
                {burnerReady
                  ? `Test wallet ${burnerAddr.slice(0, 4)}…${burnerAddr.slice(-4)}`
                  : burner.status === "error"
                    ? "Test wallet failed to fund"
                    : "Setting up your test wallet…"}
              </div>
              <div className="truncate text-xs text-muted-foreground">
                {burnerReady && burner.balances
                  ? `${formatUsdcRaw(burner.balances.usdc * 1_000_000)} mUSDC · ${burner.balances.sol.toFixed(3)} SOL · devnet play money`
                  : burner.status === "error"
                    ? burner.error ?? "Faucet error — retry below."
                    : "1,000 test mUSDC + SOL, free, no wallet needed."}
              </div>
            </div>
            {burner.status === "error" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => burner.reset()}
              >
                Retry
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="Refresh test wallet"
                onClick={() => void burner.refresh()}
                disabled={!burnerReady}
              >
                <HugeIcon icon={RefreshIcon} size={14} />
              </Button>
            )}
          </CardContent>
          </Card>
        )}

        {/* Header row — wraps on phones: title + badge on one line,
            Refresh + Create market drop below instead of overflowing. */}
        <div className="mb-3 flex flex-wrap items-center gap-2 px-1">
          <h2 className="flex-1 text-base font-bold">Live markets</h2>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label="Refresh markets"
            onClick={() => void discoverAll(true)}
            disabled={refreshing}
          >
            {refreshing ? (
              <Loader2Icon className="size-4 animate-spin" />
            ) : (
              <HugeIcon icon={RefreshIcon} size={14} />
            )}
          </Button>
          <Button type="button" size="sm" onClick={() => setCreateOpen(true)}>
            <HugeIcon icon={PlusSignIcon} size={14} />
            Create market
          </Button>
        </div>

        <div className="relative mb-3">
          <HugeIcon
            icon={Search01Icon}
            size={16}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search markets…"
            aria-label="Search markets"
            className="h-11 rounded-full pl-9"
          />
        </div>
        {loading ? (
          <p className="px-1 text-sm text-muted-foreground">Loading devnet markets…</p>
        ) : loadError ? (
          <Card className="py-0">
            <CardContent className="px-4 py-3.5 text-sm text-destructive">
              Couldn&apos;t load markets: {loadError}
            </CardContent>
          </Card>
        ) : markets.length === 0 ? (
          <Card className="py-0">
            <CardContent className="px-4 py-3.5 text-sm text-muted-foreground">
              No live markets on devnet right now — create the first one.
            </CardContent>
          </Card>
        ) : filteredMarkets.length === 0 ? (
          <p className="px-1 text-sm text-muted-foreground">
            No markets match “{query.trim()}”.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {filteredMarkets.map((m) => {
              const yesPct = Math.round(m.state.price * 100);
              const noPct = 100 - yesPct;
              const pinned = boardPlaced.some((p) => p.pda === m.pda.toBase58());
              return (
                <Card key={m.pda.toBase58()} id={`market-${m.pda.toBase58()}`} className="py-0">
                  <CardContent className="px-4 py-3.5">
                    <div className="mb-2 flex items-start justify-between gap-2">
                      <span className="min-w-0 flex-1 text-base font-semibold leading-snug">
                        {m.name}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 text-xs tabular-nums text-muted-foreground">
                        <HugeIcon icon={Clock01Icon} size={13} />
                        {liveTimeLeft(m, nowMs)}
                      </span>
                    </div>
                    <div className="mb-2 flex gap-2">
                      <span className="flex-1 rounded-md bg-emerald-500/10 px-2.5 py-2 text-center text-sm text-emerald-600">
                        <span className="font-medium">YES</span>{" "}
                        <span className="font-bold tabular-nums">{yesPct}%</span>
                      </span>
                      <span className="flex-1 rounded-md bg-red-500/10 px-2.5 py-2 text-center text-sm text-red-500">
                        <span className="font-medium">NO</span>{" "}
                        <span className="font-bold tabular-nums">{noPct}%</span>
                      </span>
                    </div>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        className="h-9 flex-1"
                        onClick={() => {
                          setSelected(m);
                          setTradeSide("yes");
                          setTradeAmount("5");
                          setTradeError(null);
                          setTradeSig(null);
                          setPaperPlaced(null);
                        }}
                      >
                        Trade
                        <HugeIcon icon={ArrowUpRight01Icon} size={15} />
                      </Button>
                      <Button
                        type="button"
                        variant={pinned ? "default" : "outline"}
                        size="icon"
                        className="h-9 w-9 shrink-0"
                        aria-label={pinned ? `Unpin ${m.name} from board` : `Pin ${m.name} to board`}
                        title={pinned ? "Pinned to board — tap to unpin" : "Pin to board"}
                        onClick={() =>
                          setBoardPlaced(
                            toggleBoardPin(
                              boardPlaced,
                              { pda: m.pda.toBase58(), name: m.name },
                              isTouchLayout,
                            ),
                          )
                        }
                      >
                        <HugeIcon icon={Pin02Icon} size={16} />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}

        {updatedAt ? (
          <p className="mt-3 px-1 text-xs text-muted-foreground">
            Updated {new Date(updatedAt).toLocaleTimeString()} · prices refresh every 20s
          </p>
        ) : null}

        {/* Recently ended — ended markets from D1 (own markets), plus
            live markets this user watched that have since expired. */}
        <Separator className="my-4" />
        <h2 className="mb-2 px-1 text-base font-bold">Recently ended</h2>
        {recentEnded.length === 0 && endedSeen.length === 0 ? (
          <p className="px-1 text-sm text-muted-foreground">No markets have ended yet.</p>
        ) : (
          <div className="flex flex-col gap-2">
            {recentEnded.map((row) => {
              const pda = row.marketId;
              const isOwn = burnerPublicKey != null && row.creator === burnerPublicKey.toBase58();
              const ended = new Date(row.expiresAt).toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
              });
              // The agent waits 5 minutes after expiry before it runs.
              // While inside that window, show the countdown instead of
              // "Waiting for AI to decide".
              const waitMs = row.expiresAt + RESOLVE_DELAY_MS - nowMs;
              const waitMin = Math.max(1, Math.ceil(waitMs / 60000));
              // The run to show for this row: the live run from this
              // session if there is one, else the saved run from D1.
              const liveSteps = runSteps[pda] ?? [];
              const savedSteps = parseRunTrace(row.runTrace);
              const stepsToShow =
                liveSteps.length > 0 ? liveSteps : savedSteps;
              const showRun =
                runOpen[pda] === true &&
                stepsToShow !== null &&
                stepsToShow.length > 0;
              return (
                <Card key={pda} className="py-0">
                  <CardContent className="px-4 py-3.5">
                    <div className="mb-1.5 flex items-start justify-between gap-2">
                      <span className="min-w-0 flex-1 text-sm font-semibold leading-snug">
                        {row.question}
                      </span>
                      {row.resolved ? (
                        <Badge
                          variant={
                            row.verdict === "yes" ? "default" : "secondary"
                          }
                        >
                          {row.verdict === "yes"
                            ? "YES won"
                            : row.verdict === "no"
                              ? "NO won"
                              : "Cancelled"}
                        </Badge>
                      ) : waitMs > 0 ? (
                        <Badge variant="outline">
                          AI will decide in {waitMin} min
                        </Badge>
                      ) : (
                        <Badge variant="outline">Waiting for AI to decide</Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                        <HugeIcon icon={Clock01Icon} size={12} className="shrink-0" />
                        Ended {ended}
                      </span>
                      <div className="flex items-center gap-2">
                        {stepsToShow !== null && stepsToShow.length > 0 ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-8"
                            onClick={() =>
                              setRunOpen((prev) => ({ ...prev, [pda]: !prev[pda] }))
                            }
                          >
                            {showRun ? "Hide agent run" : "View agent run"}
                          </Button>
                        ) : null}
                        {!row.resolved && isOwn ? (
                          <Button
                            type="button"
                            size="sm"
                            className="h-8"
                            disabled={aiResolving === pda}
                            onClick={() => void aiResolveDbRow(row)}
                          >
                            {aiResolving === pda ? (
                              <Loader2Icon className="size-4 animate-spin" />
                            ) : null}
                            {aiResolving === pda ? "AI is deciding…" : "AI Resolve"}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    {showRun && stepsToShow ? (
                      <ResolverRun steps={stepsToShow} running={runActive === pda} />
                    ) : null}
                  </CardContent>
                </Card>
              );
            })}
            {/* Watched markets that expired — no verdict here (only the
                creator's agent can resolve), and no AI Resolve button
                (only the creator can settle on-chain). Same card style
                as the D1 rows, plain "Ended" badge. */}
            {endedSeen.map((entry) => {
              const ended = new Date(entry.expiresAtMs).toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
              });
              return (
                <Card key={entry.marketId} className="py-0">
                  <CardContent className="px-4 py-3.5">
                    <div className="mb-1.5 flex items-start justify-between gap-2">
                      <span className="min-w-0 flex-1 text-sm font-semibold leading-snug">
                        {entry.question}
                      </span>
                      <Badge variant="outline">Ended</Badge>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                        <HugeIcon icon={Clock01Icon} size={12} className="shrink-0" />
                        Ended {ended}
                      </span>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}

        {/* Positions */}
        <Separator className="my-4" />
        <h2 className="mb-2 px-1 text-base font-bold">My positions</h2>
        {actionError ? (
          <p className="mb-2 px-1 text-sm text-destructive">{actionError}</p>
        ) : null}
        {actionSig ? (
          <p className="mb-2 px-1 text-sm text-muted-foreground">
            Done —{" "}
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
        {autoChecking ? (
          <p className="mb-2 px-1 text-xs text-muted-foreground">
            Resolver is checking expired markets…
          </p>
        ) : null}
        {autoSettled > 0 ? (
          <p className="mb-2 px-1 text-xs text-muted-foreground">
            AI Resolver settled {autoSettled} market{autoSettled === 1 ? "" : "s"} automatically.
          </p>
        ) : null}
        {autoCancelled > 0 ? (
          <p className="mb-2 px-1 text-xs text-muted-foreground">
            AI Resolver cancelled {autoCancelled} market{autoCancelled === 1 ? "" : "s"} — no clear
            winner, refund everyone off-chain.
          </p>
        ) : null}
        {/* Your winnings: payouts computed by the scheduled agent after
            each market's verdict (payout = winning-side shares, each
            token worth 1 mUSDC). One tap claims on-chain; the row is
            then marked claimed in D1 and never shows as unclaimed again. */}
        {payouts.length > 0 ? (
          <div className="mb-3">
            <h3 className="mb-2 px-1 text-sm font-bold">Your winnings</h3>
            <div className="flex flex-col gap-2">
              {payouts.map((payout) => (
                <Card key={`${payout.marketId}:${payout.side}`} className="py-0">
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
                    </div>
                    {payout.claimed ? (
                      <Badge variant="secondary">Claimed</Badge>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        className="h-9 shrink-0"
                        disabled={actionBusy === `claim:${payout.marketId}`}
                        onClick={() => void claimPayout(payout)}
                      >
                        {actionBusy === `claim:${payout.marketId}` ? (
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
        {positionRows.length === 0 ? (
          <p className="px-1 text-sm text-muted-foreground">
            No positions yet — buy YES or NO on a market above.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {positionRows.map(({ market, pos }) => {
              const pda = market.pda.toBase58();
              const winner = market.state.winner;
              const won =
                market.account.resolved &&
                ((winner === "yes" && pos.yes > 0) || (winner === "no" && pos.no > 0));
              const isAuthority =
                burnerPublicKey != null &&
                market.account.authority.equals(burnerPublicKey);
              const expiredUnresolved =
                !market.account.resolved && market.state.expired;
              return (
                <Card key={market.pda.toBase58()} className="py-0">
                  <CardContent className="px-4 py-3.5">
                    <div className="mb-1.5 flex items-start justify-between gap-2">
                      <span className="min-w-0 flex-1 text-sm font-semibold leading-snug">
                        {market.name}
                      </span>
                      {market.account.resolved ? (
                        <Badge variant={won ? "default" : "secondary"}>
                          {winner === "yes" ? "YES won" : "NO won"}
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="gap-1 tabular-nums">
                          <HugeIcon icon={Clock01Icon} size={12} />
                          {liveTimeLeft(market, nowMs)}
                        </Badge>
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
                        className="h-9"
                        disabled={actionBusy === `claim:${market.pda.toBase58()}`}
                        onClick={() => void claim(market)}
                      >
                        {actionBusy === `claim:${market.pda.toBase58()}` ? (
                          <Loader2Icon className="size-4 animate-spin" />
                        ) : null}
                        Claim winnings
                      </Button>
                    ) : expiredUnresolved && isAuthority ? (
                      <div className="flex flex-col gap-2">
                        <div className="flex gap-2">
                          <span className="flex-1 self-center text-xs text-muted-foreground">
                            Ended — you created this market. Resolve it:
                          </span>
                          {(["yes", "no"] as const).map((side) => (
                            <Button
                              key={side}
                              type="button"
                              variant={side === "yes" ? "default" : "outline"}
                              size="sm"
                              className="h-9"
                              disabled={actionBusy === `resolve:${pda}:${side}`}
                              onClick={() => void resolve(market, side)}
                            >
                              {side === "yes" ? "YES won" : "NO won"}
                            </Button>
                          ))}
                        </div>
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            className="h-9"
                            disabled={
                              aiResolving === pda ||
                              (actionBusy?.startsWith(`resolve:${pda}`) ?? false)
                            }
                            onClick={() => void aiResolve(market)}
                          >
                            {aiResolving === pda ? (
                              <Loader2Icon className="size-4 animate-spin" />
                            ) : null}
                            AI Resolve
                          </Button>
                          <span className="text-xs text-muted-foreground">
                            AI checks CNN, NYT &amp; Reuters, then declares
                            the winner.
                          </span>
                        </div>
                        {aiResolving === pda ? (
                          <p className="text-xs text-muted-foreground">
                            Resolver is checking sources…
                          </p>
                        ) : null}
                        {aiResult && aiResult.pda === pda ? (
                          <div className="rounded-md border px-3 py-2 text-xs">
                            {aiResult.verdict === "cancel" ? (
                              <p className="font-semibold text-amber-600">
                                Cancelled — no clear winner.
                              </p>
                            ) : (
                              <p className="font-semibold">
                                Resolver decided:{" "}
                                {aiResult.verdict === "yes" ? "YES won" : "NO won"}
                              </p>
                            )}
                            <p className="text-muted-foreground">
                              {aiResult.reason}
                            </p>
                            {aiResult.verdict === "cancel" ? (
                              <p className="text-muted-foreground">
                                Cancel = refund everyone off-chain. pm-AMM has
                                no on-chain cancel, so no on-chain call was
                                made.
                              </p>
                            ) : null}
                            {aiResult.sources.length > 0 ? (
                              <div className="mt-1 flex flex-col gap-0.5">
                                {aiResult.sources.slice(0, 5).map((u) => (
                                  <a
                                    key={u}
                                    href={u}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="truncate text-primary underline underline-offset-2"
                                  >
                                    {u}
                                  </a>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}

        {/* Trade dialog */}
        <Dialog
          open={selected !== null}
          onOpenChange={(open) => {
            if (!open) setSelected(null);
          }}
        >
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle className="pr-6 leading-snug">{selected?.name}</DialogTitle>
              <DialogDescription>
                {selected ? (
                  <>
                    YES {Math.round(selected.state.price * 100)}% · NO{" "}
                    {100 - Math.round(selected.state.price * 100)}% ·{" "}
                    <span className="inline-flex items-center gap-1 tabular-nums">
                      <HugeIcon icon={Clock01Icon} size={13} />
                      {liveTimeLeft(selected, nowMs)}
                    </span>
                  </>
                ) : null}
              </DialogDescription>
            </DialogHeader>
            {selected ? (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-2 gap-2">
                  {(["yes", "no"] as const).map((side) => (
                    <Button
                      key={side}
                      type="button"
                      variant={tradeSide === side ? "default" : "outline"}
                      className={cn(
                        "h-11 text-base font-bold",
                        tradeSide === side && side === "yes" && "bg-emerald-600 hover:bg-emerald-700",
                        tradeSide === side && side === "no" && "bg-red-500 hover:bg-red-600",
                      )}
                      onClick={() => setTradeSide(side)}
                    >
                      {side === "yes" ? "YES" : "NO"}
                    </Button>
                  ))}
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-muted-foreground">
                    Amount (mUSDC)
                  </label>
                  <Input
                    inputMode="decimal"
                    value={tradeAmount}
                    onChange={(e) => setTradeAmount(e.target.value.replace(/[^0-9.]/g, ""))}
                    placeholder="5"
                  />
                </div>
                {quote && amountRaw > 0 ? (
                  <div className="rounded-md bg-muted px-3 py-2 text-sm">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">You receive</span>
                      <span className="font-semibold tabular-nums">
                        ~{formatUsdcRaw(quote.out)} {tradeSide === "yes" ? "YES" : "NO"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Fee (2%)</span>
                      <span className="tabular-nums">{formatUsdcRaw(quote.fee)} mUSDC</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Avg price</span>
                      <span className="tabular-nums">
                        {(quote.avgPrice * 100).toFixed(1)}%
                      </span>
                    </div>
                  </div>
                ) : null}
                {tradeError ? (
                  <p className="text-sm text-destructive">{tradeError}</p>
                ) : null}
                {tradeSig ? (
                  <p className="text-sm text-muted-foreground">
                    Bought —{" "}
                    <a
                      href={solscanTxUrl(tradeSig, "devnet")}
                      target="_blank"
                      rel="noreferrer"
                      className="underline"
                    >
                      view on Solscan
                    </a>
                  </p>
                ) : null}
                {/* On-chain trade — only when a real wallet is connected.
                    With no wallet the dialog is paper-only: no dead Buy
                    button, no faucet/SOL error in the way. */}
                {connected && (
                  <>
                {burnerReady && burner.balances && burner.balances.sol < 0.005 ? (
                  <p className="text-sm text-amber-600">
                    No SOL for fees — your test wallet has {burner.balances.sol.toFixed(3)} SOL
                    and the faucet hit its daily cap (retry in ~5h). On-chain trades will fail
                    until SOL arrives.
                  </p>
                ) : null}
                {/* Paper bet — the easy path with no real wallet connected:
                    no SOL needed, one tap, and the bet shows in Positions.
                    Hidden once a real wallet is connected. */}
                {!connected ? (
                  <>
                    <div className="flex items-center justify-between rounded-md bg-muted px-3 py-2 text-sm">
                      <span className="text-muted-foreground">Paper balance</span>
                      <span className="font-semibold tabular-nums">
                        {paper.paperUsdc.toFixed(2)} mUSDC
                      </span>
                    </div>
                    <Button
                      type="button"
                      className="h-11"
                      disabled={
                        !quote ||
                        paperBusy ||
                        amountRaw <= 0 ||
                        amountRaw / 1e6 > paper.paperUsdc
                      }
                      onClick={() => void placePaperTrade()}
                    >
                      {paperBusy ? (
                        <Loader2Icon className="size-4 animate-spin" />
                      ) : null}
                      {amountRaw / 1e6 > paper.paperUsdc
                        ? "Not enough paper mUSDC"
                        : `Bet ${amountRaw / 1e6} paper mUSDC on ${tradeSide === "yes" ? "YES" : "NO"}`}
                    </Button>
                    {paperPlaced ? (
                      <p className="text-sm text-emerald-600">
                        Paper bet placed — ~
                        {formatUsdcRaw(paperPlaced.tokens * 1_000_000)}{" "}
                        {paperPlaced.side === "yes" ? "YES" : "NO"} tokens.
                        See it in Positions.
                      </p>
                    ) : null}
                  </>
                ) : null}
                <Button
                  type="button"
                  className="h-11"
                  disabled={
                    !burnerReady ||
                    !quote ||
                    tradeBusy ||
                    amountRaw <= 0 ||
                    (burnerReady && burner.balances !== null && burner.balances.sol < 0.005)
                  }
                  onClick={() => void buy()}
                >
                  {tradeBusy ? (
                    <Loader2Icon className="size-4 animate-spin" />
                  ) : null}
                  {!burnerReady
                    ? "Setting up test wallet…"
                    : burner.balances !== null && burner.balances.sol < 0.005
                      ? "Buy — needs SOL for fees"
                      : `Buy ${tradeSide === "yes" ? "YES" : "NO"}`}
                </Button>
                <p className="text-center text-xs text-muted-foreground">
                  Real on-chain trade on Solana devnet — play money, no real value.
                </p>
                  </>
                )}
              </div>
            ) : null}
          </DialogContent>
        </Dialog>

        {/* Create market dialog */}
        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle>Create a market</DialogTitle>
              <DialogDescription>
                A YES/NO question anyone can trade on devnet. You&apos;ll resolve
                it yourself when it ends.
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  Question
                </label>
                <Input
                  value={question}
                  onChange={(e) => {
                    setQuestion(e.target.value);
                    setGateRejection(null);
                  }}
                  placeholder="Will SOL be above $70 by Friday?"
                  maxLength={64}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  Duration
                </label>
                <Select
                  value={String(durationSecs)}
                  onValueChange={(v) => setDurationSecs(Number(v))}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DURATIONS.map((d) => (
                      <SelectItem key={d.secs} value={String(d.secs)}>
                        {d.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-muted-foreground">
                    Initial YES price %
                  </label>
                  <Input
                    inputMode="decimal"
                    value={pricePct}
                    onChange={(e) => setPricePct(e.target.value.replace(/[^0-9.]/g, ""))}
                    placeholder="50"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-muted-foreground">
                    Liquidity (mUSDC)
                  </label>
                  <Input
                    inputMode="decimal"
                    value={liquidity}
                    onChange={(e) => setLiquidity(e.target.value.replace(/[^0-9.]/g, ""))}
                    placeholder="50"
                  />
                </div>
              </div>
              {createError ? (
                <p className="text-sm text-destructive">{createError}</p>
              ) : null}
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
                disabled={
                  !burnerReady ||
                  createBusy ||
                  (burnerReady && burner.balances !== null && burner.balances.sol < 0.05)
                }
                onClick={() => void createMarket()}
              >
                {createBusy ? <Loader2Icon className="size-4 animate-spin" /> : null}
                {gateChecking
                  ? "Gatekeeper is reviewing…"
                  : !burnerReady
                    ? "Setting up test wallet…"
                    : burner.balances !== null && burner.balances.sol < 0.05
                      ? "Create market — needs SOL"
                      : "Create market"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
