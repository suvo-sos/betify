"use client";

import { useEffect } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";

/**
 * Tiger Trade welcome screen. Clean orange page, Tiger Trade on top,
 * Connect Wallet at the bottom and Skip below it. Skip enters the app
 * without a wallet (paper trading); connecting a wallet enters too.
 */
export function LoginPage({ onEnter }: { onEnter: () => void }) {
  const { connected, connecting } = useWallet();
  const { setVisible } = useWalletModal();

  // Once a wallet connects, enter the app.
  useEffect(() => {
    if (connected) onEnter();
  }, [connected, onEnter]);

  return (
    <div
      className="fixed inset-0 z-[100] flex flex-col items-center justify-between px-6 py-14"
      style={{ background: "#F97316" }}
    >
      <div className="flex flex-col items-center pt-10 text-center">
        <div
          className="text-5xl font-extrabold tracking-tight text-white"
          style={{ fontFamily: "var(--font-geist-sans), system-ui, sans-serif" }}
        >
          Tiger Trade
        </div>
        <div className="mt-3 text-base font-medium text-white/85">
          Bet on what you believe
        </div>
      </div>

      <div className="flex w-full max-w-sm flex-col items-center gap-3">
        <button
          type="button"
          onClick={() => setVisible(true)}
          disabled={connecting}
          className="h-14 w-full rounded-full bg-white text-lg font-bold text-[#F97316] shadow-lg transition active:scale-[0.98] disabled:opacity-70"
        >
          {connecting ? "Connecting…" : "Connect Wallet"}
        </button>
        <button
          type="button"
          onClick={onEnter}
          className="h-12 w-full rounded-full text-base font-semibold text-white/90 transition hover:text-white active:scale-[0.98]"
        >
          Skip
        </button>
      </div>
    </div>
  );
}
