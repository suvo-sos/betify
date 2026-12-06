"use client";

import { useCallback, useEffect, useRef, useState } from "react";

// Minimal shape of the beforeinstallprompt event. Chrome fires it when the
// app meets the install criteria; Safari never fires it (see isIos below).
interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

// The deferred prompt lives on window (not in a hook ref) so it is shared
// by the two hook instances (header drawer + Settings) and survives the
// event firing before React mounts. An inline script in the root layout
// captures it as early as possible.
declare global {
  interface Window {
    __deferredInstallPrompt?: BeforeInstallPromptEvent | null;
  }
}

export type InstallPromptOutcome = "accepted" | "dismissed";

export type PwaInstall = {
  /** The browser has fired beforeinstallprompt and the prompt can be shown. */
  canInstall: boolean;
  /** The app is already installed (running standalone, or was just installed). */
  installed: boolean;
  /** iOS: beforeinstallprompt never fires, so only a manual hint applies. */
  isIos: boolean;
  /** Android (phone/tablet). */
  isAndroid: boolean;
  /**
   * In-app browser / WebView (e.g. opened from inside another app). These
   * never fire beforeinstallprompt and have no install menu, so the only
   * path is to open the site in a real browser.
   */
  isInAppBrowser: boolean;
  /**
   * Shows the browser install prompt. Returns the user's choice, or null
   * when there is no prompt to show (or showing it failed).
   */
  promptInstall: () => Promise<InstallPromptOutcome | null>;
};

// Captures the beforeinstallprompt event so the app can offer installation
// from its own UI instead of waiting for the browser's own prompt. All
// window access happens inside effects, so this is safe during SSR.
export function usePwaInstall(): PwaInstall {
  const deferredRef = useRef<BeforeInstallPromptEvent | null>(null);
  const [canInstall, setCanInstall] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [isIos, setIsIos] = useState(false);
  const [isAndroid, setIsAndroid] = useState(false);
  const [isInAppBrowser, setIsInAppBrowser] = useState(false);

  useEffect(() => {
    const nav = window.navigator;
    const ua = nav.userAgent || "";
    // iPads on iPadOS 13+ report as MacIntel, so check touch points too.
    setIsIos(
      /iPad|iPhone|iPod/.test(ua) ||
        (nav.platform === "MacIntel" && nav.maxTouchPoints > 1),
    );
    setIsAndroid(/Android/.test(ua));
    // Android WebView (opened from inside another app) marks its UA with a
    // standalone "wv" token and has no install prompt or install menu.
    setIsInAppBrowser(/\bwv\b/.test(ua));

    const checkInstalled = () =>
      window.matchMedia("(display-mode: standalone)").matches ||
      (nav as Navigator & { standalone?: boolean }).standalone === true;
    setInstalled(checkInstalled());

    // The event may already have fired (captured by the early inline
    // script) before this hook mounted — pick it up now instead of
    // waiting for an event that will never fire again.
    const early = window.__deferredInstallPrompt;
    if (early) {
      deferredRef.current = early;
      setCanInstall(true);
    }

    const onBeforeInstall = (e: Event) => {
      // Stop the browser's automatic prompt; we show our own button instead.
      e.preventDefault();
      const evt = e as BeforeInstallPromptEvent;
      window.__deferredInstallPrompt = evt;
      deferredRef.current = evt;
      setCanInstall(true);
    };
    const onInstalled = () => {
      window.__deferredInstallPrompt = null;
      deferredRef.current = null;
      setCanInstall(false);
      setInstalled(true);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<InstallPromptOutcome | null> => {
    const evt = deferredRef.current ?? window.__deferredInstallPrompt ?? null;
    if (!evt) return null;
    // The stored event can only be used once; clear it up front so a
    // second tap (or a second hook instance) never shows a dead button.
    window.__deferredInstallPrompt = null;
    deferredRef.current = null;
    setCanInstall(false);
    try {
      await evt.prompt();
      const choice = await evt.userChoice;
      if (choice.outcome === "accepted") setInstalled(true);
      return choice.outcome;
    } catch {
      return null;
    }
  }, []);

  return { canInstall, installed, isIos, isAndroid, isInAppBrowser, promptInstall };
}
