"use client";

import { useCallback, useEffect, useState } from "react";

// Central synced state: localStorage is the offline cache and the
// synchronous source of truth; Cloudflare D1 (via /api/db/state) is
// the cross-device store. When D1 is unreachable everything keeps
// working off localStorage and sync failures are swallowed.

export const SYNCED_KEYS: readonly string[] = [
  "betify-board-placed",
  "stock-app-state",
  "stock-canvas-placed",
  "stock-canvas-stats",
  "stock-canvas-news",
  "stock-canvas-competitors",
  "stock-canvas-info",
  "stock-canvas-wiki",
  "stock-canvas-viewport",
  "stock-rafta-cache",
  "stock-chart-prefs",
  "ai-agent-models",
  "ai-sidebar-agent",
  "ai-sidebar-effort",
  "ai-sidebar-model",
  "ai-chat-history",
  "saved-stocks",
  "terminal-watchlist",
  "theme",
  "stock-logo-cache-v1",
];

const LOADED_EVENT = "app-state-loaded";
const CHANGED_EVENT = "app-state-changed";
const SYNC_DELAY_MS = 400;

let initPromise: Promise<void> | null = null;
let readyFlag = false;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

export function initSyncedState(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const res = await fetch("/api/db/state");
      if (!res.ok) return;
      const data = (await res.json()) as {
        state?: Record<string, unknown>;
        key?: string;
        value?: unknown;
      };
      // D1 wins: every value from the server overwrites localStorage.
      const d1Values: Record<string, string> = {};
      const state =
        data.state ?? (typeof data.key === "string" ? { [data.key]: data.value } : {});
      for (const [k, v] of Object.entries(state)) {
        if (typeof v !== "string") continue;
        try {
          localStorage.setItem(k, v);
        } catch {
          // ignore
        }
        d1Values[k] = v;
      }
      // One-time migration: push local-only keys up to D1 so no
      // existing state is lost.
      const uploads = SYNCED_KEYS.filter((k) => !(k in d1Values)).flatMap((k) => {
        let local: string | null = null;
        try {
          local = localStorage.getItem(k);
        } catch {
          // ignore
        }
        return local === null ? [] : [{ key: k, value: local }];
      });
      await Promise.all(
        uploads.map((u) =>
          fetch("/api/db/state", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(u),
          }).catch(() => undefined),
        ),
      );
      window.dispatchEvent(new CustomEvent(LOADED_EVENT, { detail: d1Values }));
    } catch {
      // No DB / network error: localStorage stays the source of truth.
    } finally {
      readyFlag = true;
    }
  })();
  return initPromise;
}

export function getSyncedValue(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function setSyncedValue(key: string, value: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: { key, value } }));
  const prev = timers.get(key);
  if (prev) clearTimeout(prev);
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      const req =
        value === null
          ? fetch(`/api/db/state?key=${encodeURIComponent(key)}`, { method: "DELETE" })
          : fetch("/api/db/state", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ key, value }),
            });
      req.catch(() => undefined);
    }, SYNC_DELAY_MS),
  );
}

export function deleteSyncedValue(key: string): void {
  setSyncedValue(key, null);
}

export function useSyncedValue(
  key: string,
): [string | null, (v: string | null) => void, boolean] {
  const [value, setValue] = useState<string | null>(() => getSyncedValue(key));
  const [ready, setReady] = useState(() => readyFlag);

  useEffect(() => {
    let mounted = true;
    initSyncedState().then(() => {
      if (!mounted) return;
      setReady(true);
      setValue(getSyncedValue(key));
    });
    const onLoaded = (e: Event) => {
      const d1 = (e as CustomEvent).detail as Record<string, string> | undefined;
      if (d1 && typeof d1[key] === "string") setValue(d1[key]);
      setReady(true);
    };
    const onChanged = (e: Event) => {
      const detail = (e as CustomEvent).detail as { key?: string; value?: string | null };
      if (detail?.key === key) setValue(detail.value ?? null);
    };
    window.addEventListener(LOADED_EVENT, onLoaded);
    window.addEventListener(CHANGED_EVENT, onChanged);
    return () => {
      mounted = false;
      window.removeEventListener(LOADED_EVENT, onLoaded);
      window.removeEventListener(CHANGED_EVENT, onChanged);
    };
  }, [key]);

  const setter = useCallback((v: string | null) => setSyncedValue(key, v), [key]);
  return [value, setter, ready];
}
