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
import { marketState, type MarketState } from "./pm-amm-helpers";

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
 * Live (unresolved, unexpired) devnet markets, soonest-ending first.
 * One RPC call (getProgramAccounts via fetchAllMarkets). Devnet holds
 * thousands of test markets (10k+ accounts at last check, ~1.4k live),
 * so the list is capped — pass `limit` to take the soonest-ending N.
 */
export async function fetchLiveMarkets(
  client: PmAmmClient = getReadOnlyClient(),
  limit = 50,
): Promise<LiveMarket[]> {
  const all = await client.fetchAllMarkets(443);
  const now = Math.floor(Date.now() / 1000);
  return all
    .map(({ publicKey, account }) => ({
      pda: publicKey,
      account,
      name: decodeName(account.name),
      state: marketState(account, now),
      marketId: account.marketId.toString(),
      expiresAtMs: account.endTs.toNumber() * 1000,
    }))
    .filter((m) => !m.account.resolved && !m.state.expired && m.state.secondsLeft > 0)
    .sort((a, b) => a.state.secondsLeft - b.state.secondsLeft)
    .slice(0, limit);
}

/** Resolved markets (for the claim list), newest-resolved first. */
export async function fetchResolvedMarkets(
  client: PmAmmClient = getReadOnlyClient(),
): Promise<LiveMarket[]> {
  const all = await client.fetchAllMarkets(443);
  const now = Math.floor(Date.now() / 1000);
  return all
    .map(({ publicKey, account }) => ({
      pda: publicKey,
      account,
      name: decodeName(account.name),
      state: marketState(account, now),
      marketId: account.marketId.toString(),
      expiresAtMs: account.endTs.toNumber() * 1000,
    }))
    .filter((m) => m.account.resolved && (m.account.winningSide === 1 || m.account.winningSide === 2))
    .sort((a, b) => b.account.endTs.toNumber() - a.account.endTs.toNumber())
    .slice(0, 20);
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
  const res = await client.connection.getMultipleParsedAccounts(atas);
  res.value.forEach((info, i) => {
    const m = markets[Math.floor(i / 2)];
    const isYes = i % 2 === 0;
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
