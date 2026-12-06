"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

type ErrToast = { id: string; message: string; detail?: string; time: number };

type Ctx = { pushError: (message: string, detail?: string) => void };

const ErrorToastContext = React.createContext<Ctx | null>(null);

export function useErrorToasts() {
  const ctx = React.useContext(ErrorToastContext);
  if (!ctx) throw new Error("useErrorToasts must be used within ErrorToastProvider");
  return ctx;
}

export function ErrorToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<ErrToast[]>([]);

  const pushError = React.useCallback((message: string, detail?: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setItems((prev) => [...prev.slice(-4), { id, message, detail, time: Date.now() }]);
  }, []);

  const remove = React.useCallback((id: string) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const copy = React.useCallback(async (t: ErrToast) => {
    const text = [t.message, t.detail].filter(Boolean).join("\n");
    try { await navigator.clipboard.writeText(text); } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
  }, []);

  return (
    <ErrorToastContext.Provider value={{ pushError }}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-[min(92vw,420px)] flex-col gap-2">
        {items.map((t) => (
          <div key={t.id} className="pointer-events-auto rounded-lg border border-red-500/40 bg-zinc-950/95 p-3 text-white shadow-2xl backdrop-blur">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-red-300">Error</div>
                <div className="mt-1 whitespace-pre-wrap break-words text-xs text-zinc-100">{t.message}</div>
                {t.detail && <div className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words text-[14.3px] text-zinc-400">{t.detail}</div>}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button type="button" onClick={() => void copy(t)} className="rounded-md border border-zinc-700 px-2 py-1 text-[14.3px] hover:bg-zinc-800">Copy</button>
                <button type="button" onClick={() => remove(t.id)} className="rounded-md border border-zinc-700 px-2 py-1 text-[14.3px] hover:bg-zinc-800">×</button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </ErrorToastContext.Provider>
  );
}
