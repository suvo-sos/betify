/**
 * pm-AMM (PREDICT) devnet client for Betify.
 *
 * DEVNET ONLY. The program ID is the same on mainnet, but this module
 * always points at the devnet mock-USDC mint and the devnet RPC — never
 * mainnet, never real USDC.
 *
 * Signing: the trade flow signs with the burner wallet (lib/burner.ts),
 * because the app's connected wallets (Phantom/Solflare) are mainnet and
 * a devnet swap through one would fail. `createClientFromWalletAdapter`
 * is here for the connected-wallet path if the wallet is ever switched
 * to devnet.
 */

import { AnchorProvider, type Wallet as AnchorWallet } from "@anchor-lang/core";
import { Connection, PublicKey } from "@solana/web3.js";
import { useEffect, useState } from "react";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PmAmmClient, decodeName } from "@pm-amm/sdk";
import type { MarketAccount } from "@pm-amm/sdk";
import type { WalletContextState } from "@solana/wallet-adapter-react";
import { DEVNET } from "./burner";
import { fetchMarkets, marketState, type MarketState } from "./pm-amm-helpers";

export { DEVNET };
export const PM_AMM_PROGRAM_ID = DEVNET.programId;
export const PM_AMM_USDC_MINT = DEVNET.usdcMint;
export const PM_AMM_RPC = DEVNET.rpc;
export const PM_AMM_FAUCET_URL = DEVNET.faucetUrl;

/** mUSDC has 6 decimals: 1 mUSDC = 1_000_000 raw units. */
export const USDC_DECIMALS = 6;

let connection: Connection | null = null;

/** Shared devnet connection (singleton — the public RPC rate-limits). */
export function getConnection(): Connection {
  if (!connection) connection = new Connection(DEVNET.rpc, "confirmed");
  return connection;
}

let readOnlyClient: PmAmmClient | null = null;

/** Read-only client for listing markets and prices (no signing). */
export function getReadOnlyClient(): PmAmmClient {
  if (!readOnlyClient) {
    readOnlyClient = PmAmmClient.readOnly(
      getConnection(),
      DEVNET.programId,
      DEVNET.usdcMint,
    );
  }
  return readOnlyClient;
}

/**
 * Signing client from a wallet-adapter wallet. Returns null when the
 * wallet isn't connected. NOTE: only useful when that wallet is on
 * devnet — the app's Phantom/Solflare are mainnet by default.
 */
export function createClientFromWalletAdapter(
  wallet: WalletContextState,
): PmAmmClient | null {
  if (!wallet.publicKey || !wallet.signTransaction || !wallet.signAllTransactions) {
    return null;
  }
  const provider = new AnchorProvider(
    getConnection(),
    wallet as unknown as AnchorWallet,
    { commitment: "confirmed" },
  );
  return PmAmmClient.fromProvider(provider, DEVNET.programId, DEVNET.usdcMint);
}

// ---- markets -------------------------------------------------------------

export interface LiveMarket {
  pda: PublicKey;
  account: MarketAccount;
  name: string;
  state: MarketState;
  /** On-chain market id as a string — u64 ids can exceed 2^53, so never .toNumber() them. */
  marketId: string;
  /** Absolute on-chain end time in ms (account.endTs). The live countdown
   * is derived from this, never from a per-load snapshot, so every user
   * sees the same time left for the same market. */
  expiresAtMs: number;
}

/**
 * All market accounts, decoded — same result as `client.fetchAllMarkets()`
 * but fetched in batches. Anchor's `all()` hands every pubkey to a single
 * `getMultipleAccounts` call, and devnet already holds more than the RPC's
 * 100-account cap ("Too many inputs provided; max 100"), which made the
 * whole Predictions list fail. Here the program accounts are fetched once
 * (pubkeys only), then decoded 100 at a time.
 */
const MULTI_ACCOUNT_LIMIT = 100;
/** The public devnet RPC 429s on bursts, so share one fetch between the
 * Predictions / Positions views and keep the result briefly. */
const MARKET_CACHE_TTL_MS = 20_000;
const BATCH_DELAY_MS = 150;

const marketCache = new Map<
  string,
  { at: number; rows: { publicKey: PublicKey; account: MarketAccount }[] }
>();
const marketInFlight = new Map<
  string,
  Promise<{ publicKey: PublicKey; account: MarketAccount }[]>
>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchAllMarketAccounts(
  client: PmAmmClient,
  dataSize?: number,
): Promise<{ publicKey: PublicKey; account: MarketAccount }[]> {
  const cacheKey = `${client.programId.toBase58()}:${dataSize ?? "all"}`;
  const hit = marketCache.get(cacheKey);
  if (hit && Date.now() - hit.at < MARKET_CACHE_TTL_MS) return hit.rows;
  const running = marketInFlight.get(cacheKey);
  if (running) return running;

  const job = (async () => {
    const conn = client.connection;
    const listed = await conn.getProgramAccounts(client.programId, {
      dataSlice: { offset: 0, length: 0 },
      filters: dataSize ? [{ dataSize }] : [],
    });
    const out: { publicKey: PublicKey; account: MarketAccount }[] = [];
    for (let i = 0; i < listed.length; i += MULTI_ACCOUNT_LIMIT) {
      if (i > 0) await sleep(BATCH_DELAY_MS);
      const batch = listed
        .slice(i, i + MULTI_ACCOUNT_LIMIT)
        .map((entry) => entry.pubkey);
      const infos = await conn.getMultipleAccountsInfo(batch, "confirmed");
      infos.forEach((info, idx) => {
        if (!info) return;
        try {
          out.push({
            publicKey: batch[idx],
            account: client.program.coder.accounts.decode("market", info.data) as MarketAccount,
          });
        } catch {
          // Not a decodable market account — skip it rather than fail the list.
        }
      });
    }
    marketCache.set(cacheKey, { at: Date.now(), rows: out });
    return out;
  })();

  marketInFlight.set(cacheKey, job);
  try {
    return await job;
  } finally {
    marketInFlight.delete(cacheKey);
  }
}

/** Decoded account + display fields for one market, for `now` (unix secs). */
function toLiveMarket(
  publicKey: PublicKey,
  account: MarketAccount,
  now: number,
): LiveMarket {
  return {
    pda: publicKey,
    account,
    name: decodeName(account.name),
    state: marketState(account, now),
    marketId: account.marketId.toString(),
    expiresAtMs: account.endTs.toNumber() * 1000,
  };
}

/**
 * Live (unresolved, unexpired) devnet markets, soonest-ending first.
 * Devnet holds thousands of test markets (10k+ accounts at last check,
 * ~1.4k live), so the list is capped — pass `limit` to take the
 * soonest-ending N.
 */
export async function fetchLiveMarkets(
  client: PmAmmClient = getReadOnlyClient(),
  limit = 50,
): Promise<LiveMarket[]> {
  const all = await fetchAllMarketAccounts(client, 443);
  const now = Math.floor(Date.now() / 1000);
  return all
    .map(({ publicKey, account }) => toLiveMarket(publicKey, account, now))
    .filter((m) => !m.account.resolved && !m.state.expired && m.state.secondsLeft > 0)
    .sort((a, b) => a.state.secondsLeft - b.state.secondsLeft)
    .slice(0, limit);
}

/**
 * Betify's own live markets, by PDA. The on-chain discovery in
 * fetchLiveMarkets only keeps the 50 soonest-ending of the thousands
 * of live devnet markets, so our own markets (which end days or months
 * out) get crowded out and never show in the Live tab. The Live tab
 * pins these at the top: fetch their accounts in one batched call and
 * keep only the ones still live (unresolved, unexpired). A PDA that
 * isn't a market, is resolved, or already ended is dropped, never
 * an error — a stale D1 row must not break the list.
 */
export async function fetchPinnedLiveMarkets(
  client: PmAmmClient = getReadOnlyClient(),
  pdas: string[],
): Promise<LiveMarket[]> {
  const keys: PublicKey[] = [];
  for (const p of pdas) {
    try {
      keys.push(new PublicKey(p));
    } catch {
      // Not a valid PDA — skip it.
    }
  }
  if (keys.length === 0) return [];
  const now = Math.floor(Date.now() / 1000);
  let accounts: (MarketAccount | null)[];
  try {
    accounts = await fetchMarkets(client, keys);
  } catch {
    return [];
  }
  const out: LiveMarket[] = [];
  accounts.forEach((account, i) => {
    if (!account) return;
    const m = toLiveMarket(keys[i], account, now);
    if (!m.account.resolved && !m.state.expired && m.state.secondsLeft > 0) {
      out.push(m);
    }
  });
  return out;
}

/** Resolved markets (for the claim list), newest-resolved first. */
export async function fetchResolvedMarkets(
  client: PmAmmClient = getReadOnlyClient(),
): Promise<LiveMarket[]> {
  const all = await fetchAllMarketAccounts(client, 443);
  const now = Math.floor(Date.now() / 1000);
  return all
    .map(({ publicKey, account }) => toLiveMarket(publicKey, account, now))
    .filter((m) => m.account.resolved && (m.account.winningSide === 1 || m.account.winningSide === 2))
    .sort((a, b) => b.account.endTs.toNumber() - a.account.endTs.toNumber())
    .slice(0, 20);
}

// ---- snapshot cache ------------------------------------------------------
//
// Discovery costs a getProgramAccounts over ~1.4k accounts plus dozens of
// getMultipleAccounts batches, and the public devnet RPC 429s under load.
// Without a snapshot every cold load sits on "Loading devnet markets…"
// until that whole run finishes. So the last successful list (only the
// rows actually displayed: <=50 live + <=20 resolved) is written to
// localStorage as base64 account data, and the next load paints it
// immediately while discovery refreshes in the background.

const SNAPSHOT_KEY = "betify-markets-snapshot-v1";
/** A snapshot older than this is ignored — prices would be too stale. */
const SNAPSHOT_MAX_AGE_MS = 6 * 60 * 60 * 1000;

interface SnapshotRow {
  pda: string;
  /** Base64 of the raw MarketAccount bytes (anchor layout, incl. discriminator). */
  data: string;
}

interface SnapshotPayload {
  at: number;
  live: SnapshotRow[];
  resolved: SnapshotRow[];
}

export interface MarketSnapshot {
  at: number;
  live: LiveMarket[];
  resolved: LiveMarket[];
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** Persist the displayed markets for the next cold load. Best-effort. */
export async function saveMarketSnapshot(
  client: PmAmmClient,
  live: LiveMarket[],
  resolved: LiveMarket[],
): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    const rows = async (list: LiveMarket[]): Promise<SnapshotRow[]> => {
      const out: SnapshotRow[] = [];
      for (const m of list) {
        const data = await client.program.coder.accounts.encode("market", m.account);
        out.push({
          pda: m.pda.toBase58(),
          data: bytesToBase64(new Uint8Array(data)),
        });
      }
      return out;
    };
    const payload: SnapshotPayload = {
      at: Date.now(),
      live: await rows(live),
      resolved: await rows(resolved),
    };
    window.localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(payload));
  } catch {
    // A full quota or a layout change just means no cache this time.
  }
}

/** The last saved list, decoded and re-scored for `now`. Null when none. */
export function loadMarketSnapshot(
  client: PmAmmClient = getReadOnlyClient(),
): MarketSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return null;
    const payload = JSON.parse(raw) as SnapshotPayload;
    if (!payload || typeof payload.at !== "number") return null;
    if (Date.now() - payload.at > SNAPSHOT_MAX_AGE_MS) return null;

    const now = Math.floor(Date.now() / 1000);
    const decodeRows = (rows: SnapshotRow[] | undefined): LiveMarket[] =>
      (rows ?? []).flatMap((row) => {
        try {
          const account = client.program.coder.accounts.decode(
            "market",
            base64ToBytes(row.data) as unknown as Buffer,
          ) as MarketAccount;
          return [toLiveMarket(new PublicKey(row.pda), account, now)];
        } catch {
          // One undecodable row (layout change) must not kill the cache.
          return [];
        }
      });

    const live = decodeRows(payload.live)
      .filter((m) => !m.account.resolved && !m.state.expired && m.state.secondsLeft > 0)
      .slice(0, 50);
    const resolved = decodeRows(payload.resolved).slice(0, 20);
    if (live.length === 0 && resolved.length === 0) return null;
    return { at: payload.at, live, resolved };
  } catch {
    return null;
  }
}

// ---- positions -----------------------------------------------------------

export interface MarketPosition {
  pda: PublicKey;
  /** YES tokens held, raw 6-dp units. */
  yes: number;
  /** NO tokens held, raw 6-dp units. */
  no: number;
}

/**
 * The owner's YES/NO balances for a list of markets, in ONE RPC call
 * (getMultipleParsedAccounts over the YES/NO associated token accounts).
 * Markets with no position are omitted from the map.
 */
export async function fetchPositions(
  client: PmAmmClient,
  markets: { pda: PublicKey; account: MarketAccount }[],
  owner: PublicKey,
): Promise<Map<string, MarketPosition>> {
  const out = new Map<string, MarketPosition>();
  if (markets.length === 0) return out;

  const atas: PublicKey[] = [];
  for (const m of markets) {
    atas.push(getAssociatedTokenAddressSync(m.account.yesMint, owner));
    atas.push(getAssociatedTokenAddressSync(m.account.noMint, owner));
  }
  // Two ATAs per market (YES + NO) means ~70 markets already exceed the
  // RPC's 100-key cap on a single getMultipleAccounts call, which fails the
  // WHOLE market load ("Too many inputs provided; max 100"). Read them 100
  // at a time instead, keeping the global index so YES/NO still line up.
  const BATCH = 100;
  for (let start = 0; start < atas.length; start += BATCH) {
    if (start > 0) await sleep(BATCH_DELAY_MS);
    const batch = atas.slice(start, start + BATCH);
    const res = await client.connection.getMultipleParsedAccounts(batch, {
      commitment: "confirmed",
    });
    res.value.forEach((info, i) => {
      const index = start + i;
      const m = markets[Math.floor(index / 2)];
      const isYes = index % 2 === 0;
      let amount = 0;
      try {
        const parsed = info?.data as unknown as {
          parsed?: { info?: { tokenAmount?: { amount?: string } } };
        };
        amount = Number(parsed?.parsed?.info?.tokenAmount?.amount ?? 0);
      } catch {
        amount = 0;
      }
      if (amount <= 0) return;
      const key = m.pda.toBase58();
      const prev = out.get(key) ?? { pda: m.pda, yes: 0, no: 0 };
      if (isYes) prev.yes = amount;
      else prev.no = amount;
      out.set(key, prev);
    });
  }
  return out;
}

// ---- formatting ----------------------------------------------------------

export function formatTimeLeft(secondsLeft: number): string {
  if (secondsLeft <= 0) return "ended";
  const h = Math.floor(secondsLeft / 3600);
  const m = Math.floor((secondsLeft % 3600) / 60);
  const s = secondsLeft % 60;
  // Seconds are always included, so the displayed timer visibly changes
  // every second — without them it only moved once a minute (or once an
  // hour for day-long markets) even though the clock was ticking.
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h ${m}m ${s}s left`;
  if (h > 0) return `${h}h ${m}m ${s}s left`;
  if (m > 0) return `${m}m ${s}s left`;
  return `${s}s left`;
}

/**
 * Live clock, 1 tick per second, for countdown display only. Pair with
 * liveTimeLeft: the countdown is derived from the absolute on-chain end
 * time (market.expiresAtMs), never from the per-load state.secondsLeft
 * snapshot, so every user sees the same live time left for the same
 * market. The 20s poll still refreshes prices/state.
 */
export function useNow(): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return nowMs;
}

/** Live countdown string for a market, from its absolute on-chain end time. */
export function liveTimeLeft(m: LiveMarket, nowMs: number): string {
  return formatTimeLeft(Math.max(0, Math.floor((m.expiresAtMs - nowMs) / 1000)));
}

/** Raw 6-dp units → human mUSDC (e.g. 5_000_000 → "5"). */
export function formatUsdcRaw(raw: number): string {
  const v = raw / 1_000_000;
  return v >= 1000
    ? v.toLocaleString("en-US", { maximumFractionDigits: 2 })
    : v.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

/** Human mUSDC → raw 6-dp units (e.g. 5 → 5_000_000). */
export function toRawUsdc(human: number): number {
  return Math.round(human * 1_000_000);
}
