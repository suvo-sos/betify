"use client";
/**
 * React hook: the wallet that signs trades — the connected wallet when
 * one is connected, the burner otherwise.
 *
 * Before this, the app always signed with the burner (a devnet keypair
 * in localStorage) even when the user had connected Phantom/Solflare,
 * because the wallet provider pointed at mainnet and the connected
 * wallet could never sign a devnet trade. The wallet connect was
 * decorative: it logged you in and showed your address, but every
 * trade still came from the burner. Now the provider points at
 * devnet, so a connected wallet signs for real — the burner is only
 * the fallback for Skip / paper mode, where no wallet is connected.
 *
 * Same shape as useBurnerWallet, so it drops in wherever the burner
 * was used: publicKey, client, connection, balances, status, error,
 * refresh. Plus `isConnectedWallet` (true when the connected wallet,
 * not the burner, is signing) and `burner` (the fallback, for the
 * export / reset UI).
 *
 * The connected wallet is never auto-funded: it is the user's own
 * wallet, and the pm-AMM faucet is for the burner. If it has no
 * devnet SOL/mUSDC, trades disable with "no SOL for fees" exactly as
 * the burner did — the user funds it from faucet.solana.com, or
 * disconnects and falls back to the burner.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import type { PmAmmClient } from "@pm-amm/sdk";
import {
  DEVNET,
  type Balances,
  createAdapterClient,
  getBalances,
} from "./burner";
import { useBurnerWallet } from "./useBurnerWallet";

export type ActiveWalletStatus = "loading" | "funding" | "ready" | "error";

export function useActiveWallet(opts: { storageKey?: string; rpc?: string } = {}) {
  const adapter = useWallet();
  const burner = useBurnerWallet(opts);
  const connection = burner.connection;

  const isConnectedWallet =
    adapter.connected &&
    !!adapter.publicKey &&
    typeof adapter.signTransaction === "function" &&
    typeof adapter.signAllTransactions === "function";

  // The signing client: the connected wallet when available, else the
  // burner. Rebuilt when the wallet connects/disconnects.
  const client: PmAmmClient | null = useMemo(() => {
    if (
      isConnectedWallet &&
      adapter.publicKey &&
      adapter.signTransaction &&
      adapter.signAllTransactions
    ) {
      return createAdapterClient(connection, {
        publicKey: adapter.publicKey,
        signTransaction: adapter.signTransaction,
        signAllTransactions: adapter.signAllTransactions,
      });
    }
    return burner.client;
  }, [
    isConnectedWallet,
    adapter.publicKey,
    adapter.signTransaction,
    adapter.signAllTransactions,
    connection,
    burner.client,
  ]);

  // The signing identity: connected wallet's address, else the burner's.
  const publicKey = isConnectedWallet ? adapter.publicKey : burner.publicKey;

  // Balances for the active wallet. The burner hook tracks its own;
  // for a connected wallet, read them (no auto-funding).
  const [adapterBalances, setAdapterBalances] = useState<Balances | null>(null);
  useEffect(() => {
    if (!isConnectedWallet || !adapter.publicKey) {
      setAdapterBalances(null);
      return;
    }
    let cancelled = false;
    getBalances(connection, adapter.publicKey).then((b) => {
      if (!cancelled) setAdapterBalances(b);
    });
    return () => {
      cancelled = true;
    };
  }, [isConnectedWallet, adapter.publicKey, connection]);

  const balances = isConnectedWallet ? adapterBalances : burner.balances;
  const status: ActiveWalletStatus = isConnectedWallet
    ? "ready"
    : burner.status;
  const error = isConnectedWallet ? null : burner.error;

  /** Re-read balances (call after a trade). */
  const refresh = useCallback(async () => {
    if (isConnectedWallet && adapter.publicKey) {
      setAdapterBalances(await getBalances(connection, adapter.publicKey));
    } else {
      await burner.refresh();
    }
  }, [isConnectedWallet, adapter.publicKey, connection, burner]);

  return {
    publicKey,
    client,
    connection,
    balances,
    status,
    error,
    refresh,
    /** True when the connected wallet (not the burner) is signing. */
    isConnectedWallet,
    /** The burner fallback, for the export / reset UI. */
    burner,
  };
}
