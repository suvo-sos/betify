"use client";

import * as React from "react";
import { checkAlerts, markTriggered, type Alert } from "@/lib/price-alerts";

// Checks stored price alerts every 30s while the app is open. When a
// level crosses, the alert is marked triggered (so it fires once) and
// the user gets an in-app toast plus a browser Notification when
// permission was granted.
export function PriceAlertsEngine() {
  const [toasts, setToasts] = React.useState<Array<{ id: string; text: string }>>([]);
  const askedPermissionRef = React.useRef(false);

  React.useEffect(() => {
    let cancelled = false;
    const check = async () => {
      let fired: Alert[] = [];
      try {
        fired = await checkAlerts();
      } catch {
        return;
      }
      if (cancelled || fired.length === 0) return;
      for (const a of fired) {
        markTriggered(a.id);
        const text = `${a.symbol} ${a.direction === "above" ? "rose above" : "fell below"} ${a.target}`;
        setToasts((prev) => [...prev.slice(-3), { id: a.id, text }]);
        window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== a.id)), 9000);
        try {
          if (typeof Notification !== "undefined") {
            if (Notification.permission === "granted") {
              new Notification("Price alert", { body: text });
            } else if (Notification.permission === "default" && !askedPermissionRef.current) {
              askedPermissionRef.current = true;
              void Notification.requestPermission();
            }
          }
        } catch {
          // ignore notification errors
        }
      }
    };
    void check();
    const id = window.setInterval(() => void check(), 30000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed bottom-4 left-4 z-[100] flex w-[min(92vw,380px)] flex-col gap-2">
      {toasts.map((t) => (
        <div key={t.id} className="pointer-events-auto rounded-lg border border-green-500/40 bg-zinc-950/95 p-3 text-white shadow-2xl">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-green-300">Price alert</div>
              <div className="mt-1 text-xs text-zinc-100">{t.text}</div>
            </div>
            <button
              type="button"
              onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
              className="rounded-md border border-zinc-700 px-2 py-1 text-[14.3px] hover:bg-zinc-800"
            >
              ×
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
