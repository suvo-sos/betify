"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CircleAlertIcon, Loader2Icon } from "lucide-react";
import { PublicKey } from "@solana/web3.js";
import { decodeName, solscanTxUrl } from "@pm-amm/sdk";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  ActivityIcon,
  ArrowLeft01Icon,
  Calendar03Icon,
  CheckListIcon,
  CheckmarkCircle02Icon,
  CheckmarkSquare03Icon,
  Clock01Icon,
  HelpCircleIcon,
  PlayIcon,
  PlusSignIcon,
  RefreshIcon,
  Search01Icon,
  Wallet01Icon,
} from "@hugeicons/core-free-icons";
import { HugeIcon } from "@/components/huge-icon";
import { MarketThumb } from "@/components/market-banner";
import { MarketImageField } from "@/components/market-image-field";
import { useActiveWallet } from "@/lib/useActiveWallet";
import { useWallet } from "@solana/wallet-adapter-react";
import {
  claimPaperPredictionTrade,
  paperTradeValue,
  placePaperPredictionTrade,
  refundPaperPredictionTrade,
  useBetifyPaper,
  type PaperPredictionTrade,
} from "@/lib/betify-paper";
import {
  fetchLiveMarkets,
  fetchPinnedLiveMarkets,
  fetchPositions,
  fetchResolvedMarkets,
  formatTimeLeft,
  formatUsdcRaw,
  getReadOnlyClient,
  liveTimeLeft,
  loadMarketSnapshot,
  saveMarketSnapshot,
  toRawUsdc,
  type LiveMarket,
  type MarketPosition,
  type MarketSnapshot,
  useNow,
} from "@/lib/pm-amm";
import { fetchMarkets, marketState, minOutput, quoteSwap } from "@/lib/pm-amm-helpers";
import { resolveMarketWithAI, type ResolverResult, type ResolverStep } from "@/lib/resolver";
import { verifyMarketWithAI, type VerifyResult } from "@/lib/verifier-agent";
import { ResolverRun } from "@/components/resolver-run";
import { VerifyRun } from "@/components/verify-run";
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

/** One row from GET /api/markets/upcoming — a market the Verify agent
 * approved and listed as Upcoming (not on-chain yet, not tradeable). */
interface UpcomingRow {
  marketId: string;
  question: string;
  creator: string;
  createdAt: number;
  startTime: number | null;
  expiresAt: number;
  resolutionCriteria: string | null;
  resolutionSource: string | null;
  imageUrl: string | null;
  category: string | null;
  // Real traded volume (mUSDC) from the stats rollup. 0 when nobody
  // has traded — shown as $0, never invented.
  volumeUsdc: number;
}

/** The five market shelves, matching the D1 category values. */
const MARKET_CATEGORIES = ["Crypto", "Macro", "Politics", "Tech", "Culture"] as const;
type MarketCategory = (typeof MARKET_CATEGORIES)[number];

/** ms → "YYYY-MM-DDTHH:MM:SS" in LOCAL time, for datetime-local inputs. */
function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** datetime-local value → ms, or NaN when unparseable. */
/** The first handful of words of a verdict reason, for the header chip. */
function shortReason(reason: string | undefined): string {
  if (!reason) return "Rejected";
  const head = (reason.split(/[:.]/)[0] ?? reason).trim() || reason.trim();
  const words = head.split(/\s+/).slice(0, 6).join(" ");
  return words.length > 52 ? `${words.slice(0, 52).trimEnd()}…` : words;
}

function parseLocalInput(value: string): number {
  const t = new Date(value).getTime();
  return t;
}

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
  imageUrl?: string | null;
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
 * Trades sign with the connected wallet when one is connected
 * (Phantom/Solflare/WalletConnect on devnet — the wallet approves
 * each trade in a popup), and fall back to a burner wallet
 * (lib/burner.ts: a devnet wallet created in the browser and funded
 * with test mUSDC + SOL) when no wallet is connected, so anyone can
 * still trade in one tap with no wallet install. DEVNET ONLY — the
 * funds are play money with no real value.
 */
export function PredictionMarkets({
  focusPda,
  onFocusConsumed,
}: {
  /** PDA (base58) of a market to open in the trade dialog. */
  focusPda?: string | null;
  onFocusConsumed?: () => void;
} = {}) {
  const signer = useActiveWallet({ storageKey: "betify-burner" });
  // Real wallet (adapter) — paper trading only shows when this is false.
  const { connected } = useWallet();
  const paper = useBetifyPaper();
  // Paint the last successful list from localStorage before discovery runs,
  // so a cold load shows markets instantly instead of sitting on
  // "Loading devnet markets…" while the RPC answers (or 429s).
  const snapshotRef = useRef<MarketSnapshot | null | undefined>(undefined);
  if (snapshotRef.current === undefined) {
    snapshotRef.current = loadMarketSnapshot();
  }
  const initialSnapshot = snapshotRef.current;
  const [markets, setMarkets] = useState<LiveMarket[]>(() => initialSnapshot?.live ?? []);
  const [resolved, setResolved] = useState<LiveMarket[]>(() => initialSnapshot?.resolved ?? []);
  const [positions, setPositions] = useState<Map<string, MarketPosition>>(new Map());
  const [loading, setLoading] = useState(!initialSnapshot);
  const [loadError, setLoadError] = useState<string | null>(null);
  // True once the first full discovery has answered. The Live tab must
  // not show "No live markets" before then: discovery takes ~40s on the
  // public RPC, and the 8s stuck-timeout drops the spinner early — so
  // without this gate a slow (or stale-snapshot) load flashes a false
  // empty state while the markets are still being fetched.
  const [hasDiscovered, setHasDiscovered] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);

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
  const [creatorCopied, setCreatorCopied] = useState(false);

  // Create dialog — the user proposes a market: question, end time
  // (to the second), resolution criteria + source. The start is NOT
  // picked by the user: every market starts exactly 5 minutes after
  // it is created, and runs at least 1 hour. The Verify button runs
  // the Verifier agent's 5-check review; an approved market lists as
  // Upcoming only when the user taps the Create Button. The on-chain
  // create (price + liquidity + SOL) happens later, at the Open step
  // in the Upcoming section.
  const [createOpen, setCreateOpen] = useState(false);
  // The dialog has two steps: the form (details) and the Verify tab
  // (agent run + verdict + Create).
  const [createTab, setCreateTab] = useState<"form" | "verify">("form");
  const [question, setQuestion] = useState("");
  const [endAt, setEndAt] = useState("");
  const [resolutionCriteria, setResolutionCriteria] = useState("");
  // Which shelf the market sits on. Sent with the record POST.
  const [createCategory, setCreateCategory] = useState<MarketCategory>("Crypto");
  // Cover image for the new market (Cloudinary upload or pasted link),
  // optional. Sent with the record POST when the market is listed.
  const [createImageUrl, setCreateImageUrl] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  // Form check: tapping Verify without filling the fields keeps the
  // user on the form, names the next field to fill (formError) and
  // paints that field red (invalidField = its input id).
  const [formError, setFormError] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<string | null>(null);
  // Verifier: the agent run (steps shown live under the dialog) and
  // its verdict. True while it is checking.
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifySteps, setVerifySteps] = useState<ResolverStep[]>([]);
  const [verifyResult, setVerifyResult] = useState<VerifyResult | null>(null);
  // Create Button: the approved market is listed as Upcoming ONLY
  // when the user taps Create. True once it is listed; true while
  // the POST is in flight.
  const [verifyListed, setVerifyListed] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  // The verdict in a few words, shown in the dialog header next to the
  // help icon instead of a full-width Alert. The full reason stays in
  // the tooltip (title) and in the trace's verdict line.
  const verifyShort = verifyListed
    ? "Listed"
    : verifyResult
      ? verifyResult.error
        ? "Could not check"
        : verifyResult.approved
          ? "Approved"
          : shortReason(verifyResult.reason)
      : null;
  const verifyBad =
    verifyResult !== null &&
    !verifyListed &&
    (Boolean(verifyResult.error) || !verifyResult.approved);
  // Rejected (the agent judged the market, and said no): the footer
  // button turns into "Try again" and walks the user back to step 1 so
  // they can fix the question/criteria/source and verify again. A run
  // that could not complete (error) is not a rejection — that one
  // re-runs Verify in place instead.
  const verifyRejected =
    verifyResult !== null &&
    !verifyResult.approved &&
    !verifyResult.error &&
    !verifyListed;

  // Open dialog — an approved Upcoming market, opened on-chain by its
  // creator at/after the start time. Price + liquidity are on-chain
  // create params, so they live here, not in the verify dialog.
  const [openRow, setOpenRow] = useState<UpcomingRow | null>(null);
  const [pricePct, setPricePct] = useState("50");
  const [liquidity, setLiquidity] = useState("50");
  const [openBusy, setOpenBusy] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [openSig, setOpenSig] = useState<string | null>(null);

  // Paper bet on an Upcoming market — the only way to bet before it
  // opens on-chain. No live pm-AMM quote exists yet, so the bet is
  // priced at even odds (50%): $10 buys 20 tokens, and a win pays
  // 1 mUSDC per token. The trade is keyed by the market's marketId
  // (not a PDA — there is none yet), so the agent's D1 verdict
  // settles it the same way it settles a live-market paper trade.
  const [upcomingPaperAmount, setUpcomingPaperAmount] = useState("10");
  const [upcomingPaperSide, setUpcomingPaperSide] = useState<"yes" | "no">("yes");
  const [upcomingPaperBusy, setUpcomingPaperBusy] = useState(false);
  const [upcomingPaperPlaced, setUpcomingPaperPlaced] = useState<PaperPredictionTrade | null>(null);
  const [upcomingPaperError, setUpcomingPaperError] = useState<string | null>(null);

  // Claim / resolve
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSig, setActionSig] = useState<string | null>(null);

  // AI Resolve: the server agent (router-first, 5 checks) verifies
  // the outcome — end-time price for price markets, one web search
  // otherwise — then declares YES, NO or CANCEL. Keyed by market PDA;
  // the result stays visible until the next AI resolve.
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

  // Upcoming: markets the Verify agent approved (status='upcoming'),
  // listed but not on-chain yet. Loaded on mount, on the 20s poll,
  // and after any verify or open.
  const [upcoming, setUpcoming] = useState<UpcomingRow[]>([]);

  // Category filter + sort for the Upcoming list (Opinion-style
  // browse). "All" shows every category. Sort is client-side over
  // the real volume from the API — 0 for markets nobody traded yet.
  const [categoryFilter, setCategoryFilter] = useState<"All" | MarketCategory>("All");
  const [upcomingSort, setUpcomingSort] = useState<"ending" | "volume" | "newest">("ending");

  // Cover images for live on-chain markets (PDA → image URL from D1).
  // The live list is driven by the chain, so D1 images are merged in
  // via GET /api/markets/images — fetched once per PDA, never on the
  // 20s poll. A market with no image is simply absent here and the
  // card falls back to the coin logo.
  const [liveImages, setLiveImages] = useState<Map<string, string>>(new Map());
  const liveImagesFetchedRef = useRef<Set<string>>(new Set());
  const loadLiveImages = useCallback(async (pdas: string[]) => {
    const fresh = pdas.filter((p) => !liveImagesFetchedRef.current.has(p));
    if (fresh.length === 0) return;
    fresh.forEach((p) => liveImagesFetchedRef.current.add(p));
    try {
      const res = await fetch(
        `/api/markets/images?pdas=${fresh.map(encodeURIComponent).join(",")}`,
      );
      if (!res.ok) return;
      const data = (await res.json()) as { images?: Record<string, string> };
      const found = data.images ?? {};
      if (Object.keys(found).length === 0) return;
      setLiveImages((prev) => {
        const next = new Map(prev);
        for (const [pda, url] of Object.entries(found)) next.set(pda, url);
        return next;
      });
    } catch {
      // Images are decoration — a failed lookup never blocks the list.
    }
  }, []);

  // Seen markets: every live market this user has watched, remembered
  // in localStorage so it can appear in "Recently ended" once it
  // expires — D1 only holds markets this wallet created, so without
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

  const signerPublicKey = signer.publicKey;
  const signerClient = signer.client;
  // Whether the viewer created the market open in the dialog — only
  // the creator can open it on-chain; anyone can place a paper bet.
  const openIsOwn =
    openRow !== null &&
    signerPublicKey !== null &&
    openRow.creator === signerPublicKey.toBase58();
  const [query, setQuery] = useState("");

  // Which list the tab group shows. Only the selected tab's list
  // renders — Live, Upcoming, or Ended.
  const [listTab, setListTab] = useState<"live" | "upcoming" | "ended">("live");

  // Last time the displayed markets were recorded in D1 (POST
  // /api/markets/seen). Throttle: at most once per 60s per session,
  // so discovery never spams the DB.
  const lastSeenPostRef = useRef(0);

  // Full discovery: fetchAllMarkets is one heavy getProgramAccounts call
  // (10k+ accounts on devnet), so it runs on mount and after a trade —
  // NOT on every poll.
  const discoverAll = useCallback(async () => {
    try {
      const client = getReadOnlyClient();
      const [live, res] = await Promise.all([
        fetchLiveMarkets(client),
        fetchResolvedMarkets(client),
      ]);
      // Pin Betify's own live markets (from D1) at the top. On-chain
      // discovery only keeps the 50 soonest-ending of the thousands of
      // live devnet markets, so our own markets — which end days or
      // months out — get crowded out and never show in the Live tab.
      // Fetch their accounts in one batched call and prepend the ones
      // still live (deduped against the discovery list). A failed
      // pin fetch must never break the list — the discovery list
      // still shows on its own.
      let combined = live;
      try {
        const ownRes = await fetch("/api/markets/live?limit=50");
        if (ownRes.ok) {
          const ownData = (await ownRes.json()) as {
            markets?: { marketId: string }[];
          };
          const ownPdas = (ownData.markets ?? []).map((m) => m.marketId);
          if (ownPdas.length > 0) {
            const pinned = await fetchPinnedLiveMarkets(client, ownPdas);
            if (pinned.length > 0) {
              const liveIds = new Set(live.map((m) => m.pda.toBase58()));
              const extra = pinned.filter(
                (m) => !liveIds.has(m.pda.toBase58()),
              );
              if (extra.length > 0) combined = [...extra, ...live];
            }
          }
        }
      } catch {
        // pinned markets unavailable — discovery list stands alone
      }
      setMarkets(combined);
      setResolved(res);
      // Cover images for the displayed live markets (once per PDA).
      void loadLiveImages(combined.map((m) => m.pda.toBase58()));
      // Keep the displayed list for the next cold load (best-effort).
      void saveMarketSnapshot(client, combined, res);
      // Remember what was seen, so expired markets can show up in
      // "Recently ended" later. Silent — never blocks the list.
      setSeenMarkets((prev) => mergeSeenMarkets(prev, combined));
      // Record the displayed devnet markets in D1 (source 'seen')
      // so the scheduled agent ends them on time for EVERY user.
      // Fire-and-forget, throttled to once per 60s per session.
      if (combined.length > 0 && Date.now() - lastSeenPostRef.current >= 60_000) {
        lastSeenPostRef.current = Date.now();
        fetch("/api/markets/seen", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            markets: combined.map((m) => ({
              marketId: m.pda.toBase58(),
              question: m.name,
              expiresAt: m.expiresAtMs,
            })),
          }),
        }).catch(() => undefined);
      }
      setLoadError(null);
      setUpdatedAt(Date.now());
      if (signerPublicKey) {
        const pos = await fetchPositions(client, [...combined, ...res], signerPublicKey);
        setPositions(pos);
      }
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setHasDiscovered(true);
      setLoading(false);
    }
  }, [signerPublicKey, loadLiveImages]);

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
      if (signerPublicKey) {
        const pos = await fetchPositions(
          client,
          [...marketsRef.current, ...resolvedRef.current],
          signerPublicKey,
        );
        setPositions(pos);
      }
    } catch {
      // keep the last prices on a failed poll
    }
  }, [signerPublicKey]);

  // Ref to loadRecentEnded, assigned once it is defined below (it is
  // declared after this effect in the file). The 20s poll reads it so
  // "Recently ended" updates live — an ended prediction appears for
  // every user without anyone reloading the app.
  const loadRecentEndedRef = useRef<() => Promise<void>>(async () => {});
  // Same pattern for the Upcoming list.
  const loadUpcomingRef = useRef<() => Promise<void>>(async () => {});
  // Same pattern for "Your winnings" — the 20s poll reads it so a
  // payout computed by the agent-cron shows up without a reload.
  const loadPayoutsRef = useRef<() => Promise<void>>(async () => {});

  // Initial discovery + 20s light polling, paused while the tab is hidden.
  const discoverRef = useRef(discoverAll);
  discoverRef.current = discoverAll;
  const refreshRef = useRef(refreshStates);
  refreshRef.current = refreshStates;
  useEffect(() => {
    void discoverRef.current();
    void loadUpcomingRef.current();
    // Never sit on "Loading devnet markets…" forever: the public RPC can
    // retry a 429 for minutes. If discovery has not answered by then, drop
    // the spinner and let the (cached or empty) list show.
    const stuck = setTimeout(() => setLoading(false), 8_000);
    const tick = () => {
      if (document.visibilityState === "hidden") return;
      void refreshRef.current();
      void loadRecentEndedRef.current();
      void loadUpcomingRef.current();
      // Payouts can appear while the page is open (the scheduled
      // agent-cron resolves markets on its own clock), so refresh
      // "Your winnings" on the same poll — otherwise a winner only
      // sees the payout after a reload.
      void loadPayoutsRef.current();
    };
    const t = setInterval(tick, POLL_MS);
    return () => {
      clearInterval(t);
      clearTimeout(stuck);
    };
  }, []);

  /**
   * Auto-resolve: after the market list loads or refreshes, any market
   * this wallet created that has now expired gets settled by the
   * Resolver on its own — no tap needed. YES/NO goes through the
   * existing on-chain resolve() path; CANCEL makes no on-chain call
   * (pm-AMM has no on-chain cancel). Runs quietly in the background
   * and never twice for the same market in one session.
   */
  const autoResolveExpired = useCallback(async () => {
    if (autoRunningRef.current) return;
    if (signer.status !== "ready" || !signerClient || !signerPublicKey) return;
    // A resolve is one small tx — same SOL floor as a trade. Too low
    // and we leave it for the manual button.
    if (signer.balances !== null && signer.balances.sol < 0.005) return;
    const candidates = marketsRef.current.filter((m) => {
      if (m.account.resolved || !m.state.expired) return false;
      // The agent waits 5 minutes after expiry before it runs — the
      // outcome needs time to land in the news first. Too soon and
      // the market is skipped this poll and picked up later.
      if (!resolveDue(m.account.endTs.toNumber() * 1000)) return false;
      if (!m.account.authority.equals(signerPublicKey)) return false;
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
          const result = await resolveMarketWithAI(
            { question: market.name, expiresAtMs: market.expiresAtMs },
            (step) => {
              steps.push(step);
              pushStep(pda, step);
            },
          );
          setAiResult({ ...result, pda });
          if (result.error) {
            // Broken check, not a real cancellation — leave the market
            // unresolved so the next poll retries it.
            autoResolvedRef.current.delete(pda);
          } else if (result.verdict === "yes" || result.verdict === "no") {
            await resolve(market, result.verdict);
            setAutoSettled((n) => n + 1);
            // Save the run so the user can re-open it from
            // "Recently ended" (also marks the market resolved in D1).
            saveRunTrace(pda, result.verdict, steps);
          } else {
            autoCancelledRef.current.add(pda);
            setAutoCancelled((n) => n + 1);
            saveRunTrace(pda, result.verdict, steps);
          }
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
  }, [signer.status, signerClient, signerPublicKey, signer.balances, resolve, pushStep, saveRunTrace]);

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

  /** Open the trade dialog for `m`, preselecting the side that was tapped. */
  const openTrade = useCallback((m: LiveMarket, side: "yes" | "no") => {
    setSelected(m);
    setTradeSide(side);
    setTradeAmount("5");
    setTradeError(null);
    setTradeSig(null);
    setPaperPlaced(null);
    setCreatorCopied(false);
  }, []);

  // Search within the upcoming / ended lists, same as live.
  // Category filter + sort apply on top of the search.
  const filteredUpcoming = useMemo(() => {
    const q = query.trim().toLowerCase();
    let rows = upcoming;
    if (categoryFilter !== "All") {
      rows = rows.filter((row) => row.category === categoryFilter);
    }
    if (q) {
      rows = rows.filter((row) => row.question.toLowerCase().includes(q));
    }
    const sorted = [...rows];
    if (upcomingSort === "volume") {
      // Most traded first by real volume; ties fall back to soonest end.
      sorted.sort((a, b) => b.volumeUsdc - a.volumeUsdc || a.expiresAt - b.expiresAt);
    } else if (upcomingSort === "newest") {
      sorted.sort((a, b) => b.createdAt - a.createdAt);
    } else {
      sorted.sort((a, b) => a.expiresAt - b.expiresAt);
    }
    return sorted;
  }, [upcoming, query, categoryFilter, upcomingSort]);

  const filteredEnded = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return recentEnded;
    return recentEnded.filter((row) => row.question.toLowerCase().includes(q));
  }, [recentEnded, query]);

  const filteredEndedSeen = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return endedSeen;
    return endedSeen.filter((entry) => entry.question.toLowerCase().includes(q));
  }, [endedSeen, query]);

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

  // ---- selected market facts for the trade dialog ----
  // Creator = the on-chain market authority (the key that created
  // the market and can resolve it). Liquidity = current YES+NO
  // reserves, rescaled to now the way the program sees them.
  const creatorAddr = selected?.account.authority.toBase58() ?? "";
  const isOwnMarket =
    !!selected && !!signerPublicKey && selected.account.authority.equals(signerPublicKey);
  const marketPda = selected?.pda.toBase58() ?? "";

  async function copyCreatorAddr() {
    if (!creatorAddr) return;
    try {
      await navigator.clipboard.writeText(creatorAddr);
      setCreatorCopied(true);
      window.setTimeout(() => setCreatorCopied(false), 2000);
    } catch {
      // Clipboard unavailable (permissions) — the truncated address
      // is still shown in the dialog, so there is nothing else to do.
    }
  }

  async function buy() {
    if (!signerClient || !selected || !quote || amountRaw <= 0) return;
    setTradeBusy(true);
    setTradeError(null);
    setTradeSig(null);
    try {
      const dir = tradeSide === "yes" ? "usdcToYes" : "usdcToNo";
      const sig = await signerClient.send.swap(
        selected.pda,
        dir,
        amountRaw,
        minOutput(quote),
      );
      setTradeSig(sig);
      // Record the bet in D1 so the payout system knows who bet what:
      // the agent-cron computes each winner's payout from these rows
      // after the verdict. Fire-and-forget — a failed write only logs,
      // it never blocks the trade. shares is the quote's expected
      // output (quote.out), NOT minOutput: minOutput is the 1%-slashed
      // floor the swap accepts, so recording it would understate the
      // winner's payout by ~1% versus what the on-chain claim pays.
      if (signerPublicKey) {
        void fetch("/api/bets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            marketId: selected.pda.toBase58(),
            user: signerPublicKey.toBase58(),
            side: tradeSide,
            amountUsdc: amountRaw / 1e6,
            shares: quote.out / 1e6,
            txSig: sig,
          }),
        }).catch((e) => console.error("bet record failed", e));
      }
      await signer.refresh();
      await discoverAll();
    } catch (e) {
      setTradeError(e instanceof Error ? e.message : String(e));
    } finally {
      setTradeBusy(false);
    }
  }

  // Paper bet on the selected market — the easy path when no real wallet
  // is connected (no SOL needed). Tokens:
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

  // Paper bet on an Upcoming market (from the Open dialog) — even
  // odds (50%) since there is no live quote yet. $10 buys 20 tokens.
  // Keyed by marketId so the agent's D1 verdict settles it.
  function placeUpcomingPaperTrade() {
    if (!openRow) return;
    const amount = parseFloat(upcomingPaperAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setUpcomingPaperError("Enter an amount above 0.");
      return;
    }
    setUpcomingPaperBusy(true);
    setUpcomingPaperError(null);
    try {
      const trade = placePaperPredictionTrade({
        pda: openRow.marketId,
        name: openRow.question,
        side: upcomingPaperSide,
        amountUsdc: amount,
        tokens: amount / 0.5,
        entryPricePct: 50,
        source: "manual",
      });
      setUpcomingPaperPlaced(trade);
      paper.refresh();
    } catch (e) {
      setUpcomingPaperError(e instanceof Error ? e.message : String(e));
    } finally {
      setUpcomingPaperBusy(false);
    }
  }

  /**
   * The form's own requirement list, checked BEFORE the Verifier runs.
   * Returns the first thing still missing (with the id of the field to
   * focus), or null when the draft is complete.
   */
  function draftProblem(): { field: string; message: string } | null {
    const name = question.trim();
    const criteria = resolutionCriteria.trim();
    const startMs = Date.now() + 5 * 60 * 1000;
    const endMs = parseLocalInput(endAt);
    if (!name || name.length > 64) {
      return {
        field: "market-question",
        message: "Fill in the question first: what the market asks, 1 to 64 characters.",
      };
    }
    if (!Number.isFinite(endMs) || endMs <= startMs) {
      return {
        field: "market-ends",
        message: "Pick an end time that is after the start (5 minutes from now).",
      };
    }
    if (endMs - startMs < 3600_000) {
      return {
        field: "market-ends",
        message: "A market has to run at least 1 hour.",
      };
    }
    if (!criteria) {
      return {
        field: "market-criteria",
        message: "Fill in the resolution criteria: what exactly makes this YES?",
      };
    }
    return null;
  }

  /**
   * Verify Button on the form: fill-check first, then hand over to the
   * Verifier tab. An incomplete form never leaves the form.
   */
  function startVerify() {
    const problem = draftProblem();
    if (problem) {
      setFormError(problem.message);
      setInvalidField(problem.field);
      const el = document.getElementById(problem.field);
      (el as HTMLInputElement | HTMLTextAreaElement | null)?.focus({
        preventScroll: true,
      });
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    setFormError(null);
    setInvalidField(null);
    setCreateTab("verify");
    void verifyMarket();
  }

  /**
   * Verify only: runs the Verifier agent's 5-check review on the
   * proposed market. Needs NO SOL — it is an AI check, never a chain
   * transaction. Approved → the dialog shows a Create Button; the
   * market is listed as Upcoming ONLY when the user taps it (see
   * createVerifiedMarket). Rejected → recorded as status='rejected'
   * with the reason, never listed, and creating stops (no Create
   * Button).
   */
  async function verifyMarket() {
    const name = question.trim();
    const criteria = resolutionCriteria.trim();
    // No source field any more: the Verify agent works out which public
    // sources cover the event from its own research.
    const source = "";
    // Start is fixed by rule: exactly 5 minutes after creation — the
    // user never picks it and cannot backdate it.
    const startMs = Date.now() + 5 * 60 * 1000;
    const endMs = parseLocalInput(endAt);
    const problem = draftProblem();
    if (problem) {
      // Incomplete draft: back to the form, where the message and the
      // red field are visible.
      setFormError(problem.message);
      setInvalidField(problem.field);
      setCreateError(null);
      setCreateTab("form");
      return;
    }
    if (!signerPublicKey) {
      setCreateError("Setting up test wallet… try again in a moment.");
      return;
    }
    setCreateError(null);
    setVerifyResult(null);
    setVerifyListed(false);
    setVerifySteps([]);
    setVerifyBusy(true);
    try {
      const result = await verifyMarketWithAI(
        { question: name, criteria, source, startAtMs: startMs, endAtMs: endMs },
        (step) => {
          setVerifySteps((prev) => [...prev, step]);
        },
      );
      setVerifyResult(result);
      // An ERROR is not a verdict: the agent failed to check, so the
      // market is NOT recorded as rejected — a good market must not
      // land in D1 as rejected just because the judge call broke. The
      // dialog shows "could not check, try again" and Verify stays
      // usable for the retry.
      if (result.error) {
        return;
      }
      // Approved → NO auto-list. The user taps Create to list it.
      // Rejected → recorded as status='rejected' (audit record, never
      // listed) and creating stops.
      if (!result.approved) {
        const marketId = `rejected-${signerPublicKey.toBase58().slice(0, 8)}-${Date.now()}`;
        try {
          await fetch("/api/markets", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              marketId,
              question: name,
              creator: signerPublicKey.toBase58(),
              startAt: startMs,
              expiresAt: endMs,
              resolutionCriteria: criteria,
              resolutionSource: source,
              imageUrl: createImageUrl ?? undefined,
              verifierApproved: false,
              verifierReason: result.reason,
              verifierChecks: result.checks ?? [],
              status: "rejected",
              category: createCategory,
            }),
          });
        } catch (e) {
          console.error("record verify rejection failed", e);
        }
      }
    } finally {
      setVerifyBusy(false);
    }
  }

  /**
   * Create the verified market: lists the approved market as
   * Upcoming in D1. Only reachable after the Verifier approved all
   * 5 checks (the Create Button only renders then). The on-chain
   * Open step at start time is unchanged.
   */
  async function createVerifiedMarket() {
    if (!verifyResult?.approved || verifyListed || createBusy) return;
    const name = question.trim();
    const criteria = resolutionCriteria.trim();
    const source = "";
    // Same fixed start as the verify step (recomputed at click time).
    const startMs = Date.now() + 5 * 60 * 1000;
    const endMs = parseLocalInput(endAt);
    if (!Number.isFinite(endMs) || endMs - startMs < 3600_000) {
      setCreateError("Market must run at least 1 hour.");
      return;
    }
    if (!signerPublicKey) {
      setCreateError("Setting up test wallet… try again in a moment.");
      return;
    }
    setCreateError(null);
    setCreateBusy(true);
    try {
      const marketId = `upcoming-${signerPublicKey.toBase58().slice(0, 8)}-${Date.now()}`;
      const recordRes = await fetch("/api/markets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          marketId,
          question: name,
          creator: signerPublicKey.toBase58(),
          startAt: startMs,
          expiresAt: endMs,
          resolutionCriteria: criteria,
          resolutionSource: source,
          imageUrl: createImageUrl ?? undefined,
          verifierApproved: true,
          verifierReason: verifyResult.reason,
          verifierChecks: verifyResult.checks ?? [],
          status: "upcoming",
          category: createCategory,
        }),
      });
      if (!recordRes.ok) throw new Error(`record ${recordRes.status}`);
      setVerifyListed(true);
      await loadUpcoming();
    } catch (e) {
      console.error("create verified market failed", e);
      setCreateError(
        "Saving this market failed — check your connection and tap Create again.",
      );
    } finally {
      setCreateBusy(false);
    }
  }

  /** Open the create dialog with fresh defaults: starts in 5 minutes
   * (fixed by rule), ends 24 hours after that. Clears any previous
   * verify run. */
  function openCreateDialog() {
    const start = Date.now() + 5 * 60 * 1000;
    const end = start + 24 * 60 * 60 * 1000;
    setEndAt(toLocalInput(end));
    setCreateImageUrl(null);
    setFormError(null);
    setInvalidField(null);
    setVerifySteps([]);
    setVerifyResult(null);
    setVerifyListed(false);
    setCreateBusy(false);
    setCreateError(null);
    setCreateTab("form");
    setCreateOpen(true);
  }

  /**
   * Open an approved Upcoming market on-chain. The Verifier already
   * passed, so this runs the on-chain create directly: SOL check →
   * send.createMarket (duration = end − start) → flip the D1 row to
   * the real PDA + status 'live' → record the live row. The market
   * then appears in the live list like any other market.
   */
  async function confirmOpenMarket() {
    if (!signerClient || !signerPublicKey || !openRow) return;
    const price = parseFloat(pricePct);
    const liq = parseFloat(liquidity);
    if (!Number.isFinite(price) || price < 1 || price > 99) {
      setOpenError("Initial YES price must be 1–99%.");
      return;
    }
    if (!Number.isFinite(liq) || liq < 1) {
      setOpenError("Liquidity must be at least 1 mUSDC.");
      return;
    }
    const durationSecs = Math.floor(
      (openRow.expiresAt - (openRow.startTime ?? Date.now())) / 1000,
    );
    if (durationSecs < 3600) {
      setOpenError("This market has less than 1 hour left — it can no longer open.");
      return;
    }
    if (signer.balances !== null && signer.balances.sol < 0.05) {
      setOpenError(
        "Opening a market costs ~0.04 SOL in fees — not enough SOL in the test wallet.",
      );
      return;
    }
    setOpenBusy(true);
    setOpenError(null);
    setOpenSig(null);
    try {
      const res = await signerClient.send.createMarket({
        name: openRow.question,
        durationSecs,
        initialPriceBps: Math.round(price * 100),
        depositUsdc: liq,
      });
      setOpenSig(res.signature);
      // Flip the Upcoming row to the real PDA + live (same row, so it
      // leaves the Upcoming section and never shows as a ghost ended
      // market). The on-chain market ends at open-time + duration, NOT
      // at the originally planned end — opening late would otherwise
      // leave D1's expires_at in the past while the market is still
      // live on-chain, so the agent-cron would "resolve" a market
      // that is still tradeable. Pass the real end time. Then record
      // the live row (fire-and-forget).
      let flipOk = true;
      try {
        const flipRes = await fetch("/api/markets", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            marketId: openRow.marketId,
            newMarketId: res.marketPda,
            expiresAt: Date.now() + durationSecs * 1000,
          }),
        });
        flipOk = flipRes.ok;
      } catch (e) {
        console.error("open market flip failed", e);
        flipOk = false;
      }
      void fetch("/api/markets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          marketId: res.marketPda,
          question: openRow.question,
          creator: signerPublicKey.toBase58(),
          durationSecs,
          status: "live",
        }),
      }).catch((e) => console.error("record market failed", e));
      await signer.refresh();
      await discoverAll();
      await loadUpcoming();
      await loadRecentEnded();
      if (!flipOk) {
        // The market IS live on-chain — but its Upcoming row is still
        // there, so say so plainly instead of closing and leaving a
        // ghost row whose Open button would create a duplicate market.
        setOpenError(
          "Market opened on-chain, but the Upcoming entry could not be updated — it may still show in Upcoming. Check Predictions for the live market before opening it again.",
        );
      } else {
        // Close the dialog on success: the market is live now, and
        // leaving the dialog open would let a second tap create a
        // duplicate market with the same question.
        setOpenRow(null);
      }
    } catch (e) {
      setOpenError(e instanceof Error ? e.message : String(e));
    } finally {
      setOpenBusy(false);
    }
  }

  /** Claim / refund a paper trade from "My positions" (same as the
      Positions drawer). */
  function claimPaperTrade(trade: PaperPredictionTrade, refund = false) {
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

  async function claim(market: LiveMarket) {
    if (!signerClient) return;
    const key = `claim:${market.pda.toBase58()}`;
    setActionBusy(key);
    setActionError(null);
    setActionSig(null);
    try {
      const sig = await signerClient.send.claimWinnings(market.pda);
      setActionSig(sig);
      // The on-chain claim does not touch D1: mark the payout row
      // claimed too, or "Your winnings" keeps showing this market as
      // unclaimed and the next tap pays SOL for a claim tx that can
      // only fail (already claimed on-chain).
      if (signerPublicKey) {
        await fetch("/api/payouts/claim", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            marketId: market.pda.toBase58(),
            user: signerPublicKey.toBase58(),
          }),
        }).catch((e) => console.error("payout claim mark failed", e));
      }
      await signer.refresh();
      await discoverAll();
      await loadPayouts();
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
    if (!signerClient || !signerPublicKey) return;
    const key = `claim:${payout.marketId}`;
    setActionBusy(key);
    setActionError(null);
    setActionSig(null);
    try {
      const sig = await signerClient.send.claimWinnings(
        new PublicKey(payout.marketId),
      );
      setActionSig(sig);
      await fetch("/api/payouts/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          marketId: payout.marketId,
          user: signerPublicKey.toBase58(),
        }),
      }).catch((e) => console.error("payout claim mark failed", e));
      await signer.refresh();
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
    if (!signerClient) return;
    const key = `resolve:${market.pda.toBase58()}:${side}`;
    setActionBusy(key);
    setActionError(null);
    setActionSig(null);
    try {
      const sig = await signerClient.send.resolveMarket(market.pda, side);
      setActionSig(sig);
      // Record the verdict in D1 (AWAITED, not fire-and-forget):
      // without this the market stays resolved=0 in D1 forever, so
      // the scheduled agent-cron would later pick it up and re-decide
      // it with the AI — possibly the OPPOSITE side — and pay the
      // wrong winners. The PATCH also computes the winners' payout
      // rows, so a manually resolved market pays its winners like any
      // other. Only on success: a failed tx must never mark the
      // market. If this write fails, say so — the chain says one
      // thing and D1 says another until it is recorded, and the
      // recovery is to tap AI Resolve, which reads the real on-chain
      // winner and records it.
      try {
        const recordRes = await fetch("/api/markets", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ marketId: market.pda.toBase58(), verdict: side }),
        });
        if (!recordRes.ok) throw new Error(`record ${recordRes.status}`);
      } catch (e) {
        console.error("mark market resolved failed", e);
        setActionError(
          "Resolved on-chain, but the result could not be saved — tap AI Resolve to record the real winner before the agent decides it again.",
        );
      }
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
   * (the row's creator is compared to the signer address at render).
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
   * Upcoming: the Verify-approved markets from D1 (status='upcoming'),
   * soonest starting first. Silent on failure — the section just stays
   * empty until the DB is reachable.
   */
  const loadUpcoming = useCallback(async () => {
    try {
      const res = await fetch(`/api/markets/upcoming?limit=20`);
      if (!res.ok) return;
      const data = (await res.json()) as { markets?: UpcomingRow[] };
      setUpcoming(data.markets ?? []);
    } catch {
      // leave the last list (or the empty state) in place
    }
  }, []);
  loadUpcomingRef.current = loadUpcoming;

  // Deep link from a market detail page: /home?market=<id> opens
  // that market's paper-bet / open dialog once the list loads.
  // Runs once per market id; the param is cleared from the URL so a
  // refresh does not re-open it.
  const deepLinkOpenedRef = useRef<string | null>(null);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const id = new URLSearchParams(window.location.search).get("market");
    if (!id || deepLinkOpenedRef.current === id) return;
    const row = upcoming.find((r) => r.marketId === id);
    if (!row) return;
    deepLinkOpenedRef.current = id;
    setOpenRow(row);
    setOpenError(null);
    setOpenSig(null);
    window.history.replaceState(null, "", window.location.pathname);
  }, [upcoming]);

  /**
   * Your winnings: payouts for this wallet, computed by the
   * scheduled agent-cron Worker after each market's verdict. Silent on
   * failure — the block just stays empty until the DB is reachable.
   */
  const loadPayouts = useCallback(async () => {
    if (!signerPublicKey) return;
    try {
      const res = await fetch(
        `/api/payouts?user=${encodeURIComponent(signerPublicKey.toBase58())}`,
      );
      if (!res.ok) return;
      const data = (await res.json()) as { payouts?: PayoutRow[] };
      setPayouts(data.payouts ?? []);
    } catch {
      // leave the last list (or the empty state) in place
    }
  }, [signerPublicKey]);

  /**
   * AI Resolve for a market from the "Recently ended" section: fetch its
   * on-chain account by the PDA stored in D1, confirm it is still
   * unresolved, then run the existing aiResolve flow. If the account is
   * gone, mark it cancelled in D1 instead. If it is already settled
   * on-chain (e.g. by another device), record the ACTUAL on-chain
   * winner — never "cancel": the market did settle, and cancelling it
   * would hide the winner and pay nobody.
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
    if (!account) {
      await fetch("/api/markets", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ marketId: pdaStr, verdict: "cancel" }),
      }).catch(() => undefined);
      await loadRecentEnded();
      return;
    }
    if (account.resolved) {
      const verdict =
        account.winningSide === 1
          ? "yes"
          : account.winningSide === 2
            ? "no"
            : "cancel";
      await fetch("/api/markets", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ marketId: pdaStr, verdict }),
      }).catch(() => undefined);
      await loadRecentEnded();
      await loadPayouts();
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
   * AI Resolve: the server agent (router-first, 5 checks) declares
   * the winner. YES/NO goes through the existing on-chain
   * resolveMarket path; CANCEL makes no on-chain call — pm-AMM has
   * no on-chain cancel, so a cancellation is a refund everyone
   * settles off-chain.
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
      const result = await resolveMarketWithAI(
        { question: market.name, expiresAtMs: market.expiresAtMs },
        (step) => {
          steps.push(step);
          pushStep(pda, step);
        },
      );
      setAiResult({ ...result, pda });
      if (result.verdict === "yes" || result.verdict === "no") {
        await resolve(market, result.verdict);
      }
      // Record the outcome + the full run in D1 so the market never
      // re-appears as unresolved, and refresh the "Recently ended"
      // section. A broken check (result.error) is NOT recorded — the
      // market stays unresolved and can be retried.
      if (!result.error) {
        saveRunTrace(pda, result.verdict, steps);
      }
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
   * the expired-but-unresolved ones for this wallet and settles
   * them with the Resolver, the same way as the live-list pass. Runs
   * once per mount, after the market list loads. Each market is PATCHed
   * in D1 afterwards, so the next load never re-processes it.
   */
  const dbResolveRanRef = useRef(false);
  const autoResolveDbExpired = useCallback(async () => {
    if (autoRunningRef.current) return false;
    if (signer.status !== "ready" || !signerClient || !signerPublicKey) return false;
    if (signer.balances !== null && signer.balances.sol < 0.005) return false;
    let rows: {
      marketId: string;
      question: string;
      creator: string;
      expiresAt: number;
      criteria?: string;
      source?: string;
    }[];
    try {
      const res = await fetch(
        `/api/markets/expired?creator=${encodeURIComponent(signerPublicKey.toBase58())}`,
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
          if (!account) {
            // Gone from the chain — nothing to settle on-chain, so
            // cancelling it in D1 is the only honest record.
            markDb("cancel");
            autoCancelledRef.current.add(pdaStr);
            setAutoCancelled((n) => n + 1);
            continue;
          }
          if (account.resolved) {
            // Already settled on-chain (e.g. by another device, or a
            // manual YES/NO). Record the ACTUAL on-chain winner — a
            // "cancel" here would hide the winner, pay nobody, and
            // contradict the chain. The PATCH computes the payouts.
            const verdict =
              account.winningSide === 1
                ? "yes"
                : account.winningSide === 2
                  ? "no"
                  : "cancel";
            markDb(verdict);
            if (verdict === "cancel") {
              autoCancelledRef.current.add(pdaStr);
              setAutoCancelled((n) => n + 1);
            } else {
              setAutoSettled((n) => n + 1);
            }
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
          if (!account.authority.equals(signerPublicKey)) {
            // Not this wallet's market — this device must not decide
            // it at all. Do NOT mark it cancelled: that would poison
            // the D1 row for its real creator. Leave it for the
            // scheduled agent-cron (which resolves any live market)
            // and the creator's own device.
            continue;
          }
          const steps: ResolverStep[] = [];
          setRunSteps((prev) => ({ ...prev, [pdaStr]: [] }));
          setRunActive(pdaStr);
          try {
            const result = await resolveMarketWithAI(
              {
                question: row.question,
                criteria: row.criteria,
                source: row.source,
                expiresAtMs: row.expiresAt,
              },
              (step) => {
                steps.push(step);
                pushStep(pdaStr, step);
              },
            );
            setAiResult({ ...result, pda: pdaStr });
            if (result.error) {
              // Broken check, not a real cancellation — do not mark
              // the market cancelled; drop it from the handled set so
              // the next pass retries it.
              autoResolvedRef.current.delete(pdaStr);
            } else if (result.verdict === "yes" || result.verdict === "no") {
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
  }, [signer.status, signerClient, signerPublicKey, signer.balances, resolve, pushStep]);

  // DB auto-resolve trigger: once per mount, after the market list has
  // loaded and the signing wallet is ready. If the live-list pass is
  // busy at that moment, retry once after 5s instead of skipping it.
  // The "Recently ended" list loads after the DB pass, so settled or
  // cancelled markets show their verdict right away.
  const autoResolveDbFnRef = useRef(autoResolveDbExpired);
  autoResolveDbFnRef.current = autoResolveDbExpired;
  loadPayoutsRef.current = loadPayouts;
  useEffect(() => {
    if (signer.status !== "ready" || loading) return;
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
  }, [signer.status, loading]);

  // Focus: navigating here with a market PDA opens that market's
  // trade dialog and scrolls its row into view. Consumed once (found
  // or not) so the 20s poll never re-opens it.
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
      setCreatorCopied(false);
      requestAnimationFrame(() => {
        document
          .getElementById(`market-${focusPda}`)
          ?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    }
    onFocusConsumed?.();
  }, [focusPda, markets, loading, onFocusConsumed]);

  // Positions joined with their market (live + resolved).
  // Live + resolved markets keyed by PDA, for joining positions and
  // paper trades back to their market (price, countdown, verdict).
  const liveByPda = useMemo(() => {
    const byPda = new Map<string, LiveMarket>();
    for (const m of [...markets, ...resolved]) byPda.set(m.pda.toBase58(), m);
    return byPda;
  }, [markets, resolved]);

  const positionRows = useMemo(() => {
    const rows: { market: LiveMarket; pos: MarketPosition }[] = [];
    for (const [key, pos] of positions) {
      const market = liveByPda.get(key);
      if (market && (pos.yes > 0 || pos.no > 0)) rows.push({ market, pos });
    }
    return rows;
  }, [liveByPda, positions]);

  // D1 verdicts (YES/NO/cancel) for recently ended markets — settles
  // paper trades in "My positions" the same way the Positions drawer
  // does, so a paper winner shows as won there too.
  const paperVerdicts = useMemo(() => {
    const map = new Map<string, "yes" | "no" | "cancel">();
    for (const row of recentEnded) {
      if (
        row.resolved &&
        (row.verdict === "yes" || row.verdict === "no" || row.verdict === "cancel")
      ) {
        map.set(row.marketId, row.verdict);
      }
    }
    return map;
  }, [recentEnded]);

  const signerReady = signer.status === "ready";
  const signerAddr = signerPublicKey?.toBase58() ?? "";

  return (
    <div className="h-full overflow-y-auto bg-background px-3 py-4 sm:px-4">
      <div className="mx-auto w-full max-w-2xl">
        {/* Signing wallet — the wallet that signs trades. A connected
            wallet signs for real (each trade asks for approval in the
            wallet); without one, the burner test wallet signs instead.
            Only for real-wallet users: paper traders never need it, and
            the faucet cap just shows them a confusing error. */}
        {connected && (
          <Card className="mb-3 py-0">
          <CardContent className="flex items-center gap-3 px-4 py-3">
            <HugeIcon icon={Wallet01Icon} size={20} className="shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">
                {signerReady
                  ? signer.isConnectedWallet
                    ? `Your wallet ${signerAddr.slice(0, 4)}…${signerAddr.slice(-4)}`
                    : `Test wallet ${signerAddr.slice(0, 4)}…${signerAddr.slice(-4)}`
                  : signer.status === "error"
                    ? "Test wallet failed to fund"
                    : "Setting up your test wallet…"}
              </div>
              <div className="truncate text-xs text-muted-foreground">
                {signerReady && signer.balances
                  ? signer.isConnectedWallet
                    ? `${formatUsdcRaw(signer.balances.usdc * 1_000_000)} mUSDC · ${signer.balances.sol.toFixed(3)} SOL · devnet, signs your trades`
                    : `${formatUsdcRaw(signer.balances.usdc * 1_000_000)} mUSDC · ${signer.balances.sol.toFixed(3)} SOL · devnet play money`
                  : signer.status === "error"
                    ? signer.error ?? "Faucet error — retry below."
                    : signer.isConnectedWallet
                      ? "Loading balances…"
                      : "1,000 test mUSDC + SOL, free, no wallet needed."}
              </div>
            </div>
            {signer.status === "error" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => signer.burner.reset()}
              >
                Retry
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="Refresh wallet"
                onClick={() => void signer.refresh()}
                disabled={!signerReady}
              >
                <HugeIcon icon={RefreshIcon} size={14} />
              </Button>
            )}
          </CardContent>
          </Card>
        )}

        {/* Toolbar — compact Live / Upcoming / Ended pills, the search
            field, and the Create button in one row. The selected tab is
            accent-blue instead of the default white. */}
        <div className="mb-3 flex flex-wrap items-center gap-2 px-1">
          <ButtonGroup>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn(
                "h-8 w-auto gap-1.5 rounded-full px-3 text-[13px] font-semibold transition-colors duration-200 ease-out hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground",
                listTab === "live" &&
                  "border-transparent bg-sidebar-accent text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
              )}
              aria-pressed={listTab === "live"}
              onClick={() => setListTab("live")}
            >
              <HugeIcon icon={ActivityIcon} size={14} />
              Live
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn(
                "h-8 w-auto gap-1.5 rounded-full px-3 text-[13px] font-semibold transition-colors duration-200 ease-out hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground",
                listTab === "upcoming" &&
                  "border-transparent bg-sidebar-accent text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
              )}
              aria-pressed={listTab === "upcoming"}
              onClick={() => setListTab("upcoming")}
            >
              <HugeIcon icon={Clock01Icon} size={14} />
              Upcoming
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn(
                "h-8 w-auto gap-1.5 rounded-full px-3 text-[13px] font-semibold transition-colors duration-200 ease-out hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground",
                listTab === "ended" &&
                  "border-transparent bg-sidebar-accent text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
              )}
              aria-pressed={listTab === "ended"}
              onClick={() => setListTab("ended")}
            >
              <HugeIcon icon={CheckmarkCircle02Icon} size={14} />
              Ended
            </Button>
          </ButtonGroup>
          <div className="relative min-w-0 flex-1 basis-40">
            <HugeIcon
              icon={Search01Icon}
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search markets…"
              aria-label="Search markets"
              className="h-8 rounded-full pl-8 pr-3 text-[13px]"
            />
          </div>
          <Button
            type="button"
            size="sm"
            className="h-8 shrink-0 rounded-full px-3 text-[13px]"
            onClick={() => openCreateDialog()}
          >
            <HugeIcon icon={PlusSignIcon} size={14} />
            Create
          </Button>
        </div>

        {listTab === "live" ? (
          <>
            {loading ? (
              <p className="px-1 text-sm text-muted-foreground">Loading devnet markets…</p>
            ) : loadError ? (
              <Card className="py-0">
                <CardContent className="px-4 py-3.5 text-sm text-destructive">
                  Couldn&apos;t load markets: {loadError}
                </CardContent>
              </Card>
            ) : markets.length === 0 && !hasDiscovered ? (
              <p className="px-1 text-sm text-muted-foreground">Loading devnet markets…</p>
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
                  const pda = m.pda.toBase58();
                  const creator = m.account.authority.toBase58();
                  return (
                    <Card
                      key={pda}
                      id={`market-${pda}`}
                      className="overflow-hidden rounded-2xl border-border/60 py-0 shadow-sm transition-shadow hover:shadow-md"
                    >
                      <CardContent className="flex items-stretch p-0">
                        {/* Left 20%: the market's own cover image at full
                            card height, else the coin logo. The question
                            and the YES / NO buttons own the other 80%. */}
                        <MarketThumb
                          imageUrl={liveImages.get(pda) ?? null}
                          question={m.name}
                        />
                        <div className="flex min-w-0 flex-1 flex-col p-3.5">
                          <div className="mb-1 flex items-start justify-between gap-2">
                            <span className="line-clamp-2 min-h-[2.75em] min-w-0 flex-1 text-[17px] font-semibold leading-snug">
                              {m.name}
                            </span>
                            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] tabular-nums text-muted-foreground">
                              <HugeIcon icon={Clock01Icon} size={12} />
                              {liveTimeLeft(m, nowMs)}
                            </span>
                          </div>
                          <div className="mt-auto flex flex-wrap items-center gap-x-2.5 gap-y-0.5 pt-1 text-[11px] text-muted-foreground">
                            <span className="whitespace-nowrap">
                              By {creator.slice(0, 4)}…{creator.slice(-4)}
                            </span>
                            <span className="whitespace-nowrap tabular-nums">
                              ~{formatUsdcRaw(m.state.x + m.state.y)} mUSDC liquidity
                            </span>
                          </div>
                          {/* YES / NO as one slim joined group, directly
                              under the creator/liquidity line at the
                              bottom of the row. */}
                          <ButtonGroup className="mt-1.5 w-full">
                            <Button
                              type="button"
                              variant="outline"
                              className="h-6 flex-1 rounded-l-full border-transparent bg-emerald-500/90 px-2 text-xs font-semibold text-white hover:bg-emerald-500 hover:text-white"
                              aria-label={`Trade YES at ${yesPct}%`}
                              onClick={() => openTrade(m, "yes")}
                            >
                              <span className="font-medium">YES</span>
                              <span className="font-bold tabular-nums">{yesPct}%</span>
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              className="h-6 flex-1 rounded-r-full border-transparent bg-red-500/90 px-2 text-xs font-semibold text-white hover:bg-red-500 hover:text-white"
                              aria-label={`Trade NO at ${noPct}%`}
                              onClick={() => openTrade(m, "no")}
                            >
                              <span className="font-medium">NO</span>
                              <span className="font-bold tabular-nums">{noPct}%</span>
                            </Button>
                          </ButtonGroup>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}

            {updatedAt ? (
              <p className="mt-3 px-1 text-xs text-muted-foreground">
                {`Updated ${new Date(updatedAt).toLocaleTimeString()} · prices refresh every 20s`}
              </p>
            ) : null}
          </>
        ) : null}

        {/* Upcoming tab — markets the Verify agent approved. Listed
            but not on-chain yet, not tradeable. The creator opens the
            market on-chain at/after the start time. No empty state:
            when nothing is upcoming the tab is simply empty. */}
        {listTab === "upcoming" ? (
          <>
            {/* Category filter chips + sort, Opinion-style browse. */}
            <div className="mb-2 flex flex-wrap items-center gap-1.5">
              {(["All", ...MARKET_CATEGORIES] as const).map((cat) => (
                <Button
                  key={cat}
                  type="button"
                  size="sm"
                  variant={categoryFilter === cat ? "default" : "outline"}
                  className="h-7 rounded-full px-3 text-[11px]"
                  onClick={() => setCategoryFilter(cat)}
                >
                  {cat}
                </Button>
              ))}
              <span className="ml-auto flex items-center gap-1 text-[11px] text-muted-foreground">
                Sort:
                <select
                  value={upcomingSort}
                  onChange={(e) =>
                    setUpcomingSort(e.target.value as "ending" | "volume" | "newest")
                  }
                  className="h-7 rounded-md border bg-background px-1.5 text-[11px]"
                  aria-label="Sort upcoming markets"
                >
                  <option value="ending">Ending soon</option>
                  <option value="volume">Most volume</option>
                  <option value="newest">Newest</option>
                </select>
              </span>
            </div>
            {filteredUpcoming.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                No {categoryFilter === "All" ? "" : `${categoryFilter} `}markets right now.
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {filteredUpcoming.map((row) => {
              const isOwn =
                signerPublicKey !== null && row.creator === signerPublicKey.toBase58();
              const startMs = row.startTime ?? row.createdAt;
              const startsInSecs = Math.max(0, Math.floor((startMs - nowMs) / 1000));
              const canOpen = startMs <= nowMs;
              return (
                <Card key={row.marketId} className="overflow-hidden py-0">
                  <CardContent className="flex items-stretch p-0">
                    <MarketThumb imageUrl={row.imageUrl} question={row.question} />
                    <div className="flex min-w-0 flex-1 flex-col p-3.5">
                      <div className="mb-1.5 flex items-start justify-between gap-2">
                        <Link
                          href={`/market/${encodeURIComponent(row.marketId)}`}
                          className="line-clamp-2 min-h-[2.75em] min-w-0 flex-1 text-[17px] font-semibold leading-snug hover:underline"
                        >
                          {row.question}
                        </Link>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          <Badge variant="outline">Upcoming</Badge>
                          {row.category ? (
                            <Badge variant="secondary" className="text-[10px]">
                              {row.category}
                            </Badge>
                          ) : null}
                        </span>
                      </div>
                      <div className="mb-2 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground">
                        <span className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
                          <HugeIcon icon={Clock01Icon} size={12} />
                          {canOpen
                            ? "Starts now"
                            : `Starts in ${formatTimeLeft(startsInSecs).replace(" left", "")}`}
                        </span>
                        <span>Starts {new Date(startMs).toLocaleString()}</span>
                        <span>Ends {new Date(row.expiresAt).toLocaleString()}</span>
                        <span>
                          By {row.creator.slice(0, 4)}…{row.creator.slice(-4)}
                        </span>
                        {/* Real traded volume (mUSDC). $0 when nobody has
                            traded yet — shown as-is, never invented. */}
                        <span className="whitespace-nowrap tabular-nums">
                          Volume ${row.volumeUsdc.toLocaleString()}
                        </span>
                      </div>
                      {row.resolutionSource ? (
                        <p className="mb-2 truncate text-[11px] text-muted-foreground">
                          Decided by {row.resolutionSource}
                        </p>
                      ) : null}
                      {isOwn ? (
                        <Button
                          type="button"
                          size="sm"
                          className="h-7 self-start rounded-full px-3 text-[11px]"
                          disabled={!canOpen || openBusy}
                          onClick={() => {
                            setOpenRow(row);
                            setOpenError(null);
                            setOpenSig(null);
                          }}
                        >
                          {canOpen
                            ? "Open market"
                            : `Starts in ${formatTimeLeft(startsInSecs).replace(" left", "")}`}
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          className="h-7 self-start rounded-full px-3 text-[11px]"
                          onClick={() => {
                            setOpenRow(row);
                            setOpenError(null);
                            setOpenSig(null);
                          }}
                        >
                          Paper bet
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
                })}
              </div>
            )}
          </>
        ) : null}

        {/* Ended tab — ended markets from D1 (own markets), plus
            live markets this user watched that have since expired. */}
        {listTab === "ended" ? (
          <>
            {filteredEnded.length === 0 && filteredEndedSeen.length === 0 ? (
              <p className="px-1 text-sm text-muted-foreground">
                {query.trim()
                  ? `No ended markets match “${query.trim()}”.`
                  : "No markets have ended yet."}
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {filteredEnded.map((row) => {
                  const pda = row.marketId;
                  const isOwn = signerPublicKey != null && row.creator === signerPublicKey.toBase58();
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
                    <Card key={pda} className="overflow-hidden py-0">
                      <div className="flex items-stretch">
                        <MarketThumb imageUrl={row.imageUrl} question={row.question} />
                        <div className="flex min-w-0 flex-1 flex-col p-3.5">
                          <div className="mb-1.5 flex items-start justify-between gap-2">
                            <span className="line-clamp-2 min-h-[2.75em] min-w-0 flex-1 text-[17px] font-semibold leading-snug">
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
                                    : row.verdict === "cancel"
                                      ? "Suspended"
                                      : "Resolved"}
                              </Badge>
                            ) : waitMs > 0 ? (
                              <Badge variant="outline">
                                {`AI will decide in ${waitMin} min`}
                              </Badge>
                            ) : (
                              <Badge variant="outline">Waiting for AI to decide</Badge>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1 whitespace-nowrap text-[11px] text-muted-foreground">
                              <HugeIcon icon={Clock01Icon} size={12} className="shrink-0" />
                              {`Ended ${ended}`}
                            </span>
                            <div className="flex items-center gap-1.5">
                              {stepsToShow !== null && stepsToShow.length > 0 ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 px-2 text-[11px]"
                                  onClick={() =>
                                    setRunOpen((prev) => ({ ...prev, [pda]: !prev[pda] }))
                                  }
                                >
                                  {showRun ? "Hide run" : "View run"}
                                </Button>
                              ) : null}
                              {!row.resolved && isOwn ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  className="h-7 rounded-full px-3 text-[11px]"
                                  disabled={aiResolving === pda}
                                  onClick={() => void aiResolveDbRow(row)}
                                >
                                  {aiResolving === pda ? (
                                    <Loader2Icon className="size-3.5 animate-spin" />
                                  ) : null}
                                  {aiResolving === pda ? "Deciding…" : "AI Resolve"}
                                </Button>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      </div>
                      {showRun && stepsToShow ? (
                        <div className="mt-0 border-t border-border/60 p-3">
                          <ResolverRun steps={stepsToShow} running={runActive === pda} />
                        </div>
                      ) : null}
                    </Card>
                  );
                })}
                {/* Watched markets that expired — no verdict here (only the
                    creator's agent can resolve), and no AI Resolve button
                    (only the creator can settle on-chain). Same card style
                    as the D1 rows, plain "Ended" badge. */}
                {filteredEndedSeen.map((entry) => {
                  const ended = new Date(entry.expiresAtMs).toLocaleString(undefined, {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  });
                  return (
                    <Card key={entry.marketId} className="overflow-hidden py-0">
                      <CardContent className="flex items-stretch p-0">
                        <MarketThumb imageUrl={null} question={entry.question} />
                        <div className="flex min-w-0 flex-1 flex-col p-3.5">
                          <div className="mb-1.5 flex items-start justify-between gap-2">
                            <span className="line-clamp-2 min-h-[2.75em] min-w-0 flex-1 text-[17px] font-semibold leading-snug">
                              {entry.question}
                            </span>
                            <Badge variant="outline">Ended</Badge>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1 whitespace-nowrap text-[11px] text-muted-foreground">
                              <HugeIcon icon={Clock01Icon} size={12} className="shrink-0" />
                              {`Ended ${ended}`}
                            </span>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </>
        ) : null}

        {/* Positions */}
        <Separator className="my-4" />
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
        {positionRows.length === 0 && paper.predTrades.length === 0 ? null : (
          <>
            {/* Paper trades — same data as the Positions drawer. The
                on-chain rows below only hold this wallet's balances, so
                without this a paper-only trader saw "No positions
                yet" right after betting. */}
            {!connected && paper.predTrades.length > 0 ? (
              <>
                <h3 className="mb-2 px-1 text-sm font-bold">
                  Prediction trades{" "}
                  <span className="text-sm font-normal text-muted-foreground">
                    (paper mUSDC · balance {paper.paperUsdc.toFixed(2)})
                  </span>
                </h3>
                <div className="mb-3 flex flex-col gap-2">
                  {paper.predTrades.map((t) => {
                    const v = paperTradeValue(t, liveByPda, paperVerdicts);
                    const pnl = v.value !== null ? v.value - t.amountUsdc : null;
                    const up = pnl !== null && pnl >= 0;
                    return (
                      <Card key={t.id} className="py-0">
                        <CardContent className="px-4 py-3.5">
                          <div className="mb-1 flex items-start justify-between gap-2">
                            <span className="min-w-0 flex-1 text-sm font-semibold leading-snug">
                              {t.name}
                            </span>
                            <Badge
                              variant={
                                t.claimed
                                  ? "secondary"
                                  : v.resolved
                                    ? v.won
                                      ? "default"
                                      : "secondary"
                                    : "outline"
                              }
                            >
                              {t.claimed
                                ? "claimed"
                                : v.resolved
                                  ? v.cancelled
                                    ? "cancelled"
                                    : v.won
                                      ? "won"
                                      : "lost"
                                  : "open"}
                            </Badge>
                          </div>
                          <div className="mb-1 flex flex-wrap gap-x-3 gap-y-0.5 text-sm tabular-nums">
                            <span className={t.side === "yes" ? "text-emerald-600" : "text-red-500"}>
                              {t.side === "yes" ? "YES" : "NO"} {formatUsdcRaw(t.tokens * 1_000_000)}
                            </span>
                            <span className="text-muted-foreground">in {t.amountUsdc} mUSDC</span>
                            <span
                              className={cn(
                                "font-semibold",
                                pnl === null
                                  ? "text-muted-foreground"
                                  : up
                                    ? "text-emerald-600"
                                    : "text-red-500",
                              )}
                            >
                              {pnl === null
                                ? "value —"
                                : `${pnl >= 0 ? "+" : "-"}$${Math.abs(pnl).toFixed(2)}`}
                            </span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="whitespace-nowrap text-xs text-muted-foreground">
                              {v.resolved
                                ? v.cancelled
                                  ? "Cancelled"
                                  : "Resolved"
                                : liveByPda.get(t.pda)
                                  ? liveTimeLeft(liveByPda.get(t.pda)!, nowMs)
                                  : "Value at entry price — market not in the live list"}
                            </span>
                            {v.resolved && (v.won || v.cancelled) && !t.claimed ? (
                              <Button
                                type="button"
                                size="sm"
                                className="h-8"
                                disabled={actionBusy === `paper-claim:${t.id}`}
                                onClick={() => void claimPaperTrade(t, v.cancelled)}
                              >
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
            <div className="flex flex-col gap-2">
              {positionRows.map(({ market, pos }) => {
              const pda = market.pda.toBase58();
              const winner = market.state.winner;
              const won =
                market.account.resolved &&
                ((winner === "yes" && pos.yes > 0) || (winner === "no" && pos.no > 0));
              const isAuthority =
                signerPublicKey != null &&
                market.account.authority.equals(signerPublicKey);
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
                          {winner === "yes"
                            ? "YES won"
                            : winner === "no"
                              ? "NO won"
                              : "Resolved"}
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
                            The agent verifies the outcome, then declares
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
          </>
        )}

        {/* Trade dialog */}
        <Dialog
          open={selected !== null}
          onOpenChange={(open) => {
            if (!open) setSelected(null);
          }}
        >
          <DialogContent className="max-w-sm max-h-[85dvh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="pr-6 leading-snug">{selected?.name}</DialogTitle>
              <DialogDescription>
                {selected ? (
                  <>
                    YES {Math.round(selected.state.price * 100)}% · NO{" "}
                    {100 - Math.round(selected.state.price * 100)}% ·{" "}
                    <span className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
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
                {/* Market details — facts about this market, read
                    on-chain. Same for paper and on-chain trades: the
                    market is the same either way. Volume is NOT shown:
                    pm-AMM does not store traded volume on the market
                    account, so any number here would be invented. */}
                <div className="rounded-md bg-muted px-3 py-2 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="shrink-0 text-muted-foreground">Created by</span>
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="font-mono tabular-nums">
                        {creatorAddr.slice(0, 4)}…{creatorAddr.slice(-4)}
                      </span>
                      {isOwnMarket ? (
                        <span className="text-xs text-muted-foreground">(you)</span>
                      ) : null}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 shrink-0 px-1.5 text-xs"
                        onClick={() => void copyCreatorAddr()}
                      >
                        {creatorCopied ? "Copied" : "Copy"}
                      </Button>
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-muted-foreground">Ends</span>
                    <span className="tabular-nums">
                      {new Date(selected.expiresAtMs).toLocaleString(undefined, {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-muted-foreground">Liquidity</span>
                    <span className="tabular-nums">
                      ~{formatUsdcRaw(selected.state.x + selected.state.y)} mUSDC
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-muted-foreground">Trading fee</span>
                    <span className="tabular-nums">2% of your amount</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-muted-foreground">Market ID</span>
                    <span className="font-mono tabular-nums">
                      {marketPda.slice(0, 4)}…{marketPda.slice(-4)}
                    </span>
                  </div>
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
                        {/* quote.avgPrice is tokens-per-mUSDC (out / in),
                            not a price — showing it as a % read 193.5%
                            on a 50% market. The average price per token
                            is the inverse: what you pay for one token. */}
                        {quote.out > 0
                          ? `${((amountRaw / quote.out) * 100).toFixed(1)}%`
                          : "—"}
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
                ) : (
                  <>
                    {/* On-chain trade — only when a real wallet is connected.
                        With no wallet the dialog is paper-only: no dead Buy
                        button, no faucet/SOL error in the way. */}
                    {signerReady && signer.balances && signer.balances.sol < 0.005 ? (
                      <p className="text-sm text-amber-600">
                        No SOL for fees — your test wallet has {signer.balances.sol.toFixed(3)} SOL
                        and the faucet hit its daily cap. On-chain trades will fail
                        until SOL arrives.
                      </p>
                    ) : null}
                    <Button
                      type="button"
                      className="h-11"
                      disabled={
                        !signerReady ||
                        !quote ||
                        tradeBusy ||
                        amountRaw <= 0 ||
                        (signerReady && signer.balances !== null && signer.balances.sol < 0.005)
                      }
                      onClick={() => void buy()}
                    >
                      {tradeBusy ? (
                        <Loader2Icon className="size-4 animate-spin" />
                      ) : null}
                      {!signerReady
                        ? signer.status === "error"
                          ? "Test wallet failed to fund"
                          : "Setting up test wallet…"
                        : signer.balances !== null && signer.balances.sol < 0.005
                          ? "Buy — needs SOL for fees"
                          : `Buy ${tradeSide === "yes" ? "YES" : "NO"}`}
                    </Button>
                  </>
                )}
              </div>
            ) : null}
          </DialogContent>
        </Dialog>

        {/* Create market dialog — propose a market, the Verify agent
            checks it against the web, approved markets list as
            Upcoming. No SOL needed to verify. */}
        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          {/* Fixed-size frame (same height/width on both tabs) with the
              body inside a shadcn ScrollArea: the verifier run grows with
              its source cards, and without a constrained, scrollable body
              the Verify / Close buttons fell below the viewport with no
              way to reach them. Header stays pinned. */}
          <DialogContent
            className="w-full max-w-[calc(100%-2rem)] sm:max-w-[52rem] h-[min(78dvh,40rem)] grid-rows-[auto_minmax(0,1fr)_auto] rounded-2xl bg-white dark:bg-[#252525] overflow-hidden"
            aria-describedby={undefined}
          >
            <DialogHeader className="mb-1 gap-2 pb-1">
              <DialogTitle className="sr-only">Create a market</DialogTitle>
              <div className="flex min-w-0 items-center gap-2">
                <ButtonGroup>
                  <Button
                    type="button"
                    size="sm"
                    variant={createTab === "form" ? "default" : "outline"}
                    className="h-7 rounded-l-full px-3 text-sm"
                    aria-pressed={createTab === "form"}
                    onClick={() => setCreateTab("form")}
                  >
                    Create a market
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={createTab === "verify" ? "default" : "outline"}
                    className="h-7 rounded-r-full px-3 text-sm"
                    aria-pressed={createTab === "verify"}
                    onClick={() => setCreateTab("verify")}
                  >
                    Verify
                  </Button>
                </ButtonGroup>
                <TooltipProvider delayDuration={150}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label="How creating a market works"
                        className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <HugeIcon icon={HelpCircleIcon} size={13} />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className="max-w-64">
                      Propose a YES/NO market. The Verify agent runs a 5-check
                      review against the web. If every check passes, tap Create to
                      list it as Upcoming, then open it on-chain when it starts.
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                {verifyShort ? (
                  <span
                    title={verifyResult?.reason ?? verifyResult?.error ?? undefined}
                    className={cn(
                      "ml-auto min-w-0 truncate text-right text-[11px] font-medium",
                      verifyBad
                        ? "text-destructive"
                        : "text-emerald-600 dark:text-emerald-400",
                    )}
                  >
                    {verifyShort}
                  </span>
                ) : null}
              </div>
            </DialogHeader>

            <ScrollArea className="min-h-0 pr-2">
              {createTab === "form" ? (
                <div className="flex min-w-0 flex-col gap-8">
                  {formError ? (
                    <Alert
                      variant="destructive"
                      className="gap-x-2 px-2.5 py-1.5 text-xs [&>svg]:size-3.5"
                    >
                      <CircleAlertIcon />
                      <AlertDescription className="text-xs leading-snug">
                        {formError}
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  <div className="grid gap-3">
                    <Label
                      htmlFor="market-question"
                      className="text-sm font-medium text-foreground"
                    >
                      <HugeIcon icon={HelpCircleIcon} size={15} />
                      Question
                    </Label>
                    <Input
                      id="market-question"
                      className="text-foreground placeholder:text-muted-foreground/60"
                      aria-invalid={invalidField === "market-question"}
                      value={question}
                      onChange={(e) => {
                        setQuestion(e.target.value);
                        setFormError(null);
                        setInvalidField(null);
                        // Editing the inputs invalidates the old verdict
                        // (the approval was for the previous values).
                        setVerifyResult(null);
                        setVerifyListed(false);
                      }}
                      placeholder="Will SOL be above $70 by Friday?"
                      maxLength={64}
                    />
                  </div>

                  <div className="grid gap-3">
                    <Label
                      htmlFor="market-category"
                      className="text-sm font-medium text-foreground"
                    >
                      Category
                    </Label>
                    <select
                      id="market-category"
                      value={createCategory}
                      onChange={(e) => {
                        setCreateCategory(e.target.value as MarketCategory);
                        setVerifyResult(null);
                        setVerifyListed(false);
                      }}
                      className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground"
                    >
                      {MARKET_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="grid gap-3">
                      <Label className="text-sm font-medium text-foreground">
                        <HugeIcon icon={PlayIcon} size={15} />
                        Starts
                      </Label>
                      <div className="flex h-9 items-center rounded-md border border-input bg-muted/40 px-3 text-sm text-foreground">
                        In 5 minutes
                      </div>
                    </div>
                    <div className="grid gap-3">
                      <Label
                        htmlFor="market-ends"
                        className="text-sm font-medium text-foreground"
                      >
                        <HugeIcon icon={Calendar03Icon} size={15} />
                        Ends
                      </Label>
                      <Input
                        id="market-ends"
                        className="text-foreground placeholder:text-muted-foreground/60"
                        aria-invalid={invalidField === "market-ends"}
                        type="datetime-local"
                        step="1"
                        value={endAt}
                        onChange={(e) => {
                          setEndAt(e.target.value);
                          setFormError(null);
                          setInvalidField(null);
                          setVerifyResult(null);
                          setVerifyListed(false);
                        }}
                      />
                    </div>
                  </div>

                  <div className="grid gap-3">
                    <Label
                      htmlFor="market-criteria"
                      className="text-sm font-medium text-foreground"
                    >
                      <HugeIcon icon={CheckListIcon} size={15} />
                      Resolution criteria
                    </Label>
                    <Textarea
                      id="market-criteria"
                      className="text-foreground placeholder:text-muted-foreground/60"
                      aria-invalid={invalidField === "market-criteria"}
                      value={resolutionCriteria}
                      onChange={(e) => {
                        setResolutionCriteria(e.target.value);
                        setFormError(null);
                        setInvalidField(null);
                        setVerifyResult(null);
                        setVerifyListed(false);
                      }}
                      placeholder="What exactly makes this YES? e.g. The Fed announces a rate increase on Dec 9, 2026."
                      maxLength={500}
                      rows={3}
                    />
                  </div>

                  <MarketImageField
                    value={createImageUrl}
                    onChange={setCreateImageUrl}
                    disabled={verifyListed}
                  />

                  {createError ? (
                    <Alert variant="destructive">
                      <AlertTitle>Couldn&apos;t create the market</AlertTitle>
                      <AlertDescription>{createError}</AlertDescription>
                    </Alert>
                  ) : null}

                </div>
              ) : (
                <div className="flex min-w-0 flex-col gap-3">
                  {createError ? (
                    <Alert variant="destructive">
                      <AlertTitle>Couldn&apos;t create the market</AlertTitle>
                      <AlertDescription>{createError}</AlertDescription>
                    </Alert>
                  ) : null}
                  {verifyResult && verifyResult.error ? (
                    <Alert className="border-amber-500/40 bg-amber-500/5 text-amber-700 dark:text-amber-400">
                      <AlertTitle>Couldn&apos;t check this market</AlertTitle>
                      <AlertDescription className="text-amber-700/90 dark:text-amber-400/90">
                        {verifyResult.error} Tap Verify to try again.
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  {verifyListed ? (
                    <Alert className="border-emerald-500/40 bg-emerald-500/5 text-emerald-700 dark:text-emerald-400">
                      <AlertTitle>Listed as Upcoming</AlertTitle>
                      <AlertDescription className="text-emerald-700/90 dark:text-emerald-400/90">
                        Open it on-chain when it starts.
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  <VerifyRun steps={verifySteps} running={verifyBusy} />
                </div>
              )}
            </ScrollArea>
            <div className="flex items-center justify-end gap-2 border-t pt-4">
              {createTab === "verify" ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9 rounded-full px-4 text-xs"
                  onClick={() => setCreateTab("form")}
                >
                  Back
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                className="h-9 rounded-full bg-[#ACEF3E] px-4 text-xs text-[#0c0e13] hover:bg-[#9fe040] dark:bg-[#ACEF3E] dark:text-[#0c0e13] dark:hover:bg-[#9fe040]"
                disabled={
                  createTab === "form"
                    ? !signerPublicKey || verifyBusy
                    : verifyBusy ||
                      createBusy ||
                      verifyListed ||
                      (!verifyRejected && !signerPublicKey)
                }
                onClick={() => {
                  if (createTab === "form") {
                    startVerify();
                    return;
                  }
                  if (verifyListed) return;
                  if (verifyResult?.approved) {
                    void createVerifiedMarket();
                    return;
                  }
                  if (verifyRejected) {
                    setCreateTab("form");
                    return;
                  }
                  void verifyMarket();
                }}
              >
                {createTab === "form" ? (
                  verifyBusy ? "Checking…" : "Verify market"
                ) : createBusy ? (
                  "Creating…"
                ) : verifyBusy ? (
                  "Checking…"
                ) : verifyListed ? (
                  "Listed"
                ) : verifyResult?.approved ? (
                  "Create market"
                ) : verifyRejected ? (
                  "Try again"
                ) : !signerPublicKey ? (
                  "Wallet…"
                ) : (
                  "Verify market"
                )}
                {verifyBusy || createBusy ? (
                  <Loader2Icon className="size-3.5 animate-spin" />
                ) : verifyResult?.approved && !verifyListed && createTab === "verify" ? (
                  <HugeIcon icon={PlusSignIcon} size={13} />
                ) : verifyRejected && createTab === "verify" ? (
                  <HugeIcon icon={ArrowLeft01Icon} size={13} />
                ) : (
                  <HugeIcon icon={CheckmarkSquare03Icon} size={13} />
                )}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Open market dialog — an approved Upcoming market, opened
            on-chain by its creator. Price + liquidity are on-chain
            create params, so they live here, not in the verify dialog. */}
        <Dialog
          open={openRow !== null}
          onOpenChange={(open) => {
            if (!open) {
              setOpenRow(null);
              setUpcomingPaperPlaced(null);
              setUpcomingPaperError(null);
            }
          }}
        >
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle>{openIsOwn ? "Open market" : "Paper bet"}</DialogTitle>
              <DialogDescription>{openRow?.question}</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-3">
              {openIsOwn ? (
                <>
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
              {openError ? (
                <p className="text-sm text-destructive">{openError}</p>
              ) : null}
              {openSig ? (
                <p className="text-sm text-muted-foreground">
                  Market opened —{" "}
                  <a
                    href={solscanTxUrl(openSig, "devnet")}
                    target="_blank"
                    rel="noreferrer"
                    className="underline"
                  >
                    view on Solscan
                  </a>
                </p>
              ) : null}
              {signerReady && signer.balances && signer.balances.sol < 0.05 ? (
                <p className="text-sm text-amber-600">
                  Opening a market costs ~0.04 SOL in fees — your test wallet has{" "}
                  {signer.balances.sol.toFixed(3)} SOL and the faucet is capped.
                </p>
              ) : null}
              <Button
                type="button"
                className="h-11"
                disabled={
                  !signerReady ||
                  openBusy ||
                  openSig !== null ||
                  (signerReady && signer.balances !== null && signer.balances.sol < 0.05)
                }
                onClick={() => void confirmOpenMarket()}
              >
                {openBusy ? <Loader2Icon className="size-4 animate-spin" /> : null}
                {openBusy
                  ? "Opening…"
                  : !signerReady
                    ? signer.status === "error"
                      ? "Test wallet failed to fund"
                      : "Setting up test wallet…"
                    : signer.balances !== null && signer.balances.sol < 0.05
                      ? "Open market — needs SOL"
                      : "Open market"}
              </Button>
                </>
              ) : null}

              {/* Paper bet — bet on this market before it opens
                  on-chain. No SOL needed, even odds (50%), and the
                  bet shows in Positions. The agent's verdict settles
                  it when the market ends. */}
              <div className="mt-1 border-t pt-3">
                <div className="mb-2 flex items-center justify-between text-sm">
                  <span className="font-medium">Paper bet — no SOL needed</span>
                  <span className="text-muted-foreground">
                    Balance {paper.paperUsdc.toFixed(2)} mUSDC
                  </span>
                </div>
                <div className="flex gap-2">
                  <Input
                    inputMode="decimal"
                    value={upcomingPaperAmount}
                    onChange={(e) =>
                      setUpcomingPaperAmount(e.target.value.replace(/[^0-9.]/g, ""))
                    }
                    placeholder="10"
                    aria-label="Paper bet amount in mUSDC"
                    className="h-11"
                  />
                  <ButtonGroup>
                    <Button
                      type="button"
                      variant={upcomingPaperSide === "yes" ? "default" : "outline"}
                      className="h-11"
                      onClick={() => setUpcomingPaperSide("yes")}
                    >
                      YES
                    </Button>
                    <Button
                      type="button"
                      variant={upcomingPaperSide === "no" ? "default" : "outline"}
                      className="h-11"
                      onClick={() => setUpcomingPaperSide("no")}
                    >
                      NO
                    </Button>
                  </ButtonGroup>
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  Even odds — ${upcomingPaperAmount || "0"} buys{" "}
                  {((parseFloat(upcomingPaperAmount) || 0) / 0.5).toFixed(1)}{" "}
                  {upcomingPaperSide === "yes" ? "YES" : "NO"} tokens.
                </p>
                {upcomingPaperError ? (
                  <p className="mt-1.5 text-sm text-destructive">{upcomingPaperError}</p>
                ) : null}
                <Button
                  type="button"
                  variant="secondary"
                  className="mt-2 h-11 w-full"
                  disabled={
                    upcomingPaperBusy ||
                    !Number.isFinite(parseFloat(upcomingPaperAmount)) ||
                    parseFloat(upcomingPaperAmount) <= 0 ||
                    parseFloat(upcomingPaperAmount) > paper.paperUsdc
                  }
                  onClick={() => void placeUpcomingPaperTrade()}
                >
                  {upcomingPaperBusy ? (
                    <Loader2Icon className="size-4 animate-spin" />
                  ) : null}
                  {parseFloat(upcomingPaperAmount) > paper.paperUsdc
                    ? "Not enough paper mUSDC"
                    : `Bet ${upcomingPaperAmount || "0"} paper mUSDC on ${upcomingPaperSide === "yes" ? "YES" : "NO"}`}
                </Button>
                {upcomingPaperPlaced ? (
                  <p className="mt-1.5 text-sm text-emerald-600">
                    Paper bet placed — ~
                    {formatUsdcRaw(upcomingPaperPlaced.tokens * 1_000_000)}{" "}
                    {upcomingPaperPlaced.side === "yes" ? "YES" : "NO"} tokens.
                    See it in Positions.
                  </p>
                ) : null}
              </div>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
