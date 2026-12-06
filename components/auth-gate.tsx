"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { LockIcon } from "@hugeicons/core-free-icons";
import { HugeIcon } from "@/components/huge-icon";
import { cn } from "@/lib/utils";

/**
 * One-time PIN gate. On load it asks /api/auth whether this device
 * already has the auth cookie. If not, it shows a 5-digit PIN popup
 * over a blurred background; the app behind it never renders (so no
 * data routes are called) until the PIN is accepted. Once accepted the
 * cookie lasts a year, so the PIN is entered once per device.
 */
export function AuthGate({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<"checking" | "locked" | "open">("checking");
  const [digits, setDigits] = useState<string[]>(["", "", "", "", ""]);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const inputs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth")
      .then((r) => r.json())
      .then((d: { authed?: boolean }) => {
        if (!cancelled) setState(d.authed ? "open" : "locked");
      })
      .catch(() => {
        if (!cancelled) setState("locked");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const submit = useCallback(
    async (pin: string) => {
      if (pin.length !== 5 || busy) return;
      setBusy(true);
      setError(false);
      try {
        const res = await fetch("/api/auth", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ pin }),
        });
        if (res.ok) {
          setState("open");
        } else {
          setError(true);
          setDigits(["", "", "", "", ""]);
          inputs.current[0]?.focus();
        }
      } catch {
        setError(true);
        setDigits(["", "", "", "", ""]);
        inputs.current[0]?.focus();
      } finally {
        setBusy(false);
      }
    },
    [busy],
  );

  const setDigit = useCallback(
    (index: number, value: string) => {
      const clean = value.replace(/\D/g, "").slice(-1);
      setDigits((prev) => {
        const next = [...prev];
        next[index] = clean;
        if (clean && index < 4) inputs.current[index + 1]?.focus();
        const pin = next.join("");
        if (pin.length === 5) void submit(pin);
        return next;
      });
    },
    [submit],
  );

  const onKeyDown = useCallback((index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace" && !digits[index] && index > 0) {
      inputs.current[index - 1]?.focus();
    }
  }, [digits]);

  const onPaste = useCallback(
    (e: React.ClipboardEvent<HTMLInputElement>) => {
      e.preventDefault();
      const text = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 5);
      if (!text) return;
      const next = ["", "", "", "", ""];
      for (let i = 0; i < text.length; i++) next[i] = text[i];
      setDigits(next);
      if (text.length === 5) void submit(text);
      else inputs.current[text.length]?.focus();
    },
    [submit],
  );

  if (state === "open") return <>{children}</>;
  if (state === "checking") return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-background/60 p-4 backdrop-blur-md">
      <div className="w-full max-w-xs rounded-xl border border-border bg-card p-6 text-center shadow-lg">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-muted">
          <HugeIcon icon={LockIcon} size={22} />
        </div>
        <h1 className="text-base font-semibold">Enter PIN</h1>
        <p className="mb-5 mt-1 text-xs text-muted-foreground">5-digit PIN to open Stock</p>
        <div className="flex justify-center gap-2" onPaste={onPaste}>
          {digits.map((d, i) => (
            <input
              key={i}
              ref={(el) => {
                inputs.current[i] = el;
              }}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={1}
              value={d}
              disabled={busy}
              autoFocus={i === 0}
              onChange={(e) => setDigit(i, e.target.value)}
              onKeyDown={(e) => onKeyDown(i, e)}
              aria-label={`PIN digit ${i + 1}`}
              className={cn(
                "h-12 w-11 rounded-lg border bg-background text-center font-mono text-xl font-semibold outline-none transition-colors focus:border-[#287AFF] focus:ring-2 focus:ring-[#287AFF]/30",
                error ? "border-red-500" : "border-border",
              )}
            />
          ))}
        </div>
        <p className={cn("mt-4 h-4 text-xs", error ? "text-red-500" : "text-transparent")}>
          Wrong PIN, try again
        </p>
      </div>
    </div>
  );
}
