"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useWallet } from "@solana/wallet-adapter-react";
import { Button } from "@/components/ui/button";
import { WalletPicker } from "@/components/wallet-picker";

/**
 * /login — Tiger Trade welcome screen. Clean bright-blue (#2391FF) page,
 * new ✲ logo on top, Connect Wallet at the bottom and Skip below it.
 * Connecting a wallet stores the login in D1 and enters the app; Skip
 * enters without a wallet (paper trading). Remembered per device so it
 * only shows once.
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
      className="fixed inset-0 z-40 flex flex-col items-center justify-between px-6 py-14"
      style={{ background: "#2391FF" }}
    >
      <div className="flex flex-col items-center pt-10 text-center">
        <img
          src="/tiger-trade-logo-blue.svg"
          alt="Tiger Trade"
          className="h-24 w-24 rounded-3xl shadow-lg"
          onError={(e) => {
            const t = e.currentTarget;
            if (!t.src.endsWith("tiger-trade-logo-placeholder.svg")) {
              t.src = "/tiger-trade-logo-placeholder.svg";
            }
          }}
        />
        <div className="mt-6 text-5xl font-extrabold tracking-tight text-white">
          Tiger Trade
        </div>
        <div className="mt-3 text-base font-medium text-white/85">
          Bet on what you believe
        </div>
      </div>

      <div className="flex w-full max-w-sm flex-col items-center gap-3">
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

      <WalletPicker
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onConnected={enter}
      />
    </div>
  );
}
