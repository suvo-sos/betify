"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useWallet } from "@solana/wallet-adapter-react";
import { Button } from "@/components/ui/button";
import { WalletPicker } from "@/components/wallet-picker";

/**
 * /login — Tiger Trade hero screen. Clean bright-blue (#2391FF) page.
 * Logo small in the top-left corner; the centre is a hero: huge
 * headline "Bet on what you believe", subline, then Connect Wallet +
 * Skip as the hero CTAs. Connecting a wallet stores the login in D1
 * and enters the app; Skip enters without a wallet (paper trading).
 * Remembered per device so it only shows once.
 */
export default function Login() {
  const router = useRouter();
  const { connected, publicKey, wallet } = useWallet();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [recorded, setRecorded] = useState(false);

  const enter = useCallback(() => {
    try {
      localStorage.setItem("tiger-trade-entered", "1");
    } catch {
      // ignore
    }
    router.replace("/home");
  }, [router]);

  // Already entered on this device → go straight to the Home Page.
  useEffect(() => {
    try {
      if (localStorage.getItem("tiger-trade-entered") === "1") {
        router.replace("/home");
      }
    } catch {
      // ignore
    }
  }, [router]);

  // Once a wallet connects, store the login in D1, then enter.
  useEffect(() => {
    if (!connected || !publicKey || recorded) return;
    setRecorded(true);
    fetch("/api/auth/wallet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        walletAddress: publicKey.toBase58(),
        walletName: wallet?.adapter.name ?? "Unknown",
      }),
    }).catch(() => {
      // login still works even if the record fails
    });
    enter();
  }, [connected, publicKey, wallet, recorded, enter]);

  return (
    <div
      className="fixed inset-0 z-40 flex flex-col px-6"
      style={{ background: "#2391FF" }}
    >
      <div className="flex w-full items-center gap-2 pt-6">
        <img
          src="/tiger-trade-mark-white.svg"
          alt=""
          className="h-6 w-6"
        />
        <span className="text-base font-extrabold tracking-tight text-white">
          Tiger Trade
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-2 text-center">
        <h1 className="text-6xl font-extrabold leading-[1.05] tracking-tight text-white sm:text-7xl">
          Bet on what
          <br />
          you believe
        </h1>
        <p className="mt-5 max-w-sm text-lg font-medium text-white/85">
          Type a belief. Get a trade. Prediction markets on Solana.
        </p>

        <div className="mt-10 flex w-full max-w-sm flex-col items-center gap-3">
          <Button
            type="button"
            size="lg"
            onClick={() => setPickerOpen(true)}
            className="h-14 w-full rounded-full bg-white text-lg font-bold text-[#2391FF] shadow-lg hover:bg-white/90"
          >
            Connect Wallet
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="lg"
            onClick={enter}
            className="h-12 w-full rounded-full text-base font-semibold text-white/90 hover:bg-white/10 hover:text-white"
          >
            Skip
          </Button>
        </div>
      </div>

      <WalletPicker
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onConnected={enter}
      />
    </div>
  );
}
