"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useWallet } from "@solana/wallet-adapter-react";
import { FastForwardIcon, Github01Icon, Wallet01Icon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/ui/button";
import { HugeIcon } from "@/components/huge-icon";
import { WalletPicker } from "@/components/wallet-picker";
import { HeroField, useReducedMotion } from "@/components/hero-field";

/**
 * /login — Betify hero screen. Ported from the Onward Summit
 * template's Hero: an interactive arrow glyph field (HeroField) over a
 * deep-blue → Betify blue → lighter-blue gradient, with a huge
 * letter-by-letter rise-in title. Logo stays small in the top-left
 * corner. Connecting a wallet stores the login in D1 and enters the
 * app; Skip enters without a wallet (paper trading). Remembered per
 * device so it only shows once.
 */

const TITLE_LINES = ["Verified markets.", "Clear winners."];
const TAG_LINES = [
  "An agent checks every market before it opens",
  "and settles every winner with evidence.",
];

export default function Login() {
  const router = useRouter();
  const { connected, publicKey, wallet } = useWallet();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [recorded, setRecorded] = useState(false);
  const reduced = useReducedMotion();

  const enter = useCallback(() => {
    try {
      localStorage.setItem("betify-entered", "1");
    } catch {
      // ignore
    }
    router.replace("/home");
  }, [router]);

  // Already entered on this device → go straight to the Home Page.
  useEffect(() => {
    try {
      if (localStorage.getItem("betify-entered") === "1") {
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

  // Global char index across title lines, for the rise-in stagger.
  let charIndex = 0;

  return (
    <div className="tt-hero fixed inset-0 z-40">
      <style>{`
        .tt-hero{display:flex;flex-direction:column;overflow:hidden;isolation:isolate;cursor:crosshair}
        .tt-hero-bg{position:absolute;inset:0;z-index:-2;background:radial-gradient(ellipse 34% 30% at 50% 47%,rgba(90,168,255,.55) 0%,transparent 100%),linear-gradient(180deg,#0A2A6B 0%,#123F8F 16%,#2391FF 40%,#3D9BFF 60%,#5AA8FF 100%)}
        .tt-hero-field{position:absolute;inset:0;z-index:-1;pointer-events:none;overflow:hidden}
        .tt-hero-canvas{display:block;max-width:none;position:absolute;left:0;top:0}
        .tt-hero-copy{position:relative;text-align:center;color:#fff;pointer-events:none}
        .tt-hero-title{display:flex;flex-direction:column;align-items:center;font-size:clamp(56px,10.5vw,140px);font-weight:800;letter-spacing:-.055em;line-height:.98;padding-bottom:.06em;text-shadow:0 10px 50px rgba(10,42,107,.45)}
        .tt-hero-title-line{display:flex;justify-content:center}
        .tt-hero-title-ch{display:inline-block;animation:tt-rise-in 1s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i) * 55ms + 120ms)}
        .tt-hero-tagline{margin-top:clamp(4px,1vw,10px);font-size:clamp(21px,2.4vw,30px);font-weight:500;letter-spacing:-.02em;line-height:1.22;color:#d9e4f5;text-shadow:0 2px 20px rgba(10,42,107,.35)}
        .tt-hero-tag-line{display:block;animation:tt-rise-in 1s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i) * 90ms + 520ms)}
        .tt-hero-ctas{pointer-events:auto}
        @keyframes tt-rise-in{from{opacity:0;transform:translateY(.35em);filter:blur(6px)}to{opacity:1;transform:none;filter:none}}
      `}</style>

      <div className="tt-hero-bg" aria-hidden="true" />
      <HeroField glyph="arrow" light="#DBE6FF" dark="#1A5FCC" reduced={reduced} />

      <div className="relative flex w-full items-center justify-between px-6 pt-6">
        <div className="flex items-center gap-2">
          <img
            src="/betify-mark-white.svg"
            alt=""
            className="h-9 w-9"
          />
          <span className="text-2xl font-extrabold leading-7 tracking-tight text-white">
            Betify
          </span>
        </div>
        <a
          href="https://github.com/suvo-sos/betify"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md bg-[#ACEF3E] px-3 text-sm font-bold text-[#0c0e13] shadow-sm transition-[background-color,transform,box-shadow] duration-150 ease-out hover:bg-[#9fe040] hover:shadow-md active:scale-[0.96] active:bg-[#8fd635] focus-visible:ring-2 focus-visible:ring-[#ACEF3E]/70 focus-visible:ring-offset-2 focus-visible:ring-offset-transparent focus-visible:outline-none"
        >
          <HugeIcon icon={Github01Icon} size={16} />
          GitHub
        </a>
      </div>

      <div className="tt-hero-copy flex min-h-0 flex-1 flex-col items-center justify-center px-5">
        <h1 className="tt-hero-title" aria-label="Verified markets. Clear winners.">
          {TITLE_LINES.map((line, li) => (
            <span key={li} className="tt-hero-title-line">
              {Array.from(line).map((ch) => {
                const i = charIndex++;
                return (
                  <span
                    key={i}
                    className="tt-hero-title-ch"
                    style={{ "--i": i } as React.CSSProperties}
                    aria-hidden="true"
                  >
                    {ch === " " ? "\u00a0" : ch}
                  </span>
                );
              })}
            </span>
          ))}
        </h1>
        <p className="tt-hero-tagline">
          {TAG_LINES.map((line, li) => (
            <span
              key={li}
              className="tt-hero-tag-line"
              style={{ "--i": li } as React.CSSProperties}
            >
              {line}
            </span>
          ))}
        </p>

        <div className="tt-hero-ctas mt-32 flex w-full max-w-md flex-col items-stretch gap-3 sm:flex-row sm:items-center">
          {/* From Uiverse.io by adamgiebl - https://uiverse.io/adamgiebl/rude-bear-14
              MIT License, Copyright (c) adamgiebl (Adam Giebl)
              Hover: the inset shadow sweeps up to fill the button (0.5s) with the
              Betify lime (#ACEF3E); the label is dark so it stays readable. */}
          <Button
            type="button"
            size="lg"
            onClick={() => setPickerOpen(true)}
            className="h-14 w-full gap-2 rounded-full border-0 bg-white text-lg font-bold text-[#0c0e13] shadow-[inset_0_0_0_0_#ACEF3E] transition-[color,box-shadow] duration-500 ease-out hover:bg-white hover:text-[#0c0e13] hover:shadow-[inset_0_-100px_0_0_#ACEF3E] active:scale-90 sm:w-auto sm:flex-1"
          >
            <HugeIcon icon={Wallet01Icon} size={20} />
            Connect Wallet
          </Button>
          <Button
            type="button"
            size="lg"
            onClick={enter}
            className="h-14 w-full shrink-0 gap-1.5 rounded-full border-0 bg-[#ACEF3E] px-6 text-base font-bold text-[#0c0e13] shadow-[inset_0_0_0_0_#ffffff] transition-[color,box-shadow] duration-500 ease-out hover:bg-[#ACEF3E] hover:text-[#0c0e13] hover:shadow-[inset_0_-100px_0_0_#ffffff] active:scale-90 sm:w-auto"
          >
            Skip
            <HugeIcon icon={FastForwardIcon} size={18} />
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
