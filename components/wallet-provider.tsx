"use client";

import { useMemo } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletAdapterNetwork, type Adapter } from "@solana/wallet-adapter-base";
import {
  PhantomWalletAdapter,
  SolflareWalletAdapter,
  WalletConnectWalletAdapter,
} from "@solana/wallet-adapter-wallets";
import { clusterApiUrl } from "@solana/web3.js";

/**
 * Solana wallet setup for Betify. Phantom and Solflare on DEVNET —
 * the app trades on the devnet pm-AMM, so the wallet must connect on
 * the same network, or the connected wallet could never sign a trade
 * (the old mainnet endpoint left it decorative: connected, but the
 * burner signed everything). WalletConnect (mobile wallets —
 * Phantom/Solflare app, etc.) joins when a WalletConnect Cloud
 * project ID is set via NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID. The
 * /login page shows them in a custom shadcn Dialog picker
 * (components/wallet-picker.tsx) that detects which ones are
 * installed in the browser and shows that in the window.
 */
export function BetifyWalletProvider({ children }: { children: React.ReactNode }) {
  const endpoint = useMemo(() => clusterApiUrl("devnet"), []);
  const wallets = useMemo(() => {
    const list: Adapter[] = [
      new PhantomWalletAdapter(),
      new SolflareWalletAdapter(),
    ];
    const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;
    if (projectId) {
      list.push(
        new WalletConnectWalletAdapter({
          network: WalletAdapterNetwork.Devnet,
          options: {
            projectId,
            metadata: {
              name: "Betify",
              description: "Betify — Bet on what you believe",
              url: "https://betify.suvo-pad.workers.dev",
              icons: [
                "https://betify.suvo-pad.workers.dev/icons/icon-192.png",
              ],
            },
          },
        })
      );
    }
    return list;
  }, []);

  return (
    <ConnectionProvider endpoint={endpoint}>
      <WalletProvider wallets={wallets} autoConnect>
        {children}
      </WalletProvider>
    </ConnectionProvider>
  );
}
