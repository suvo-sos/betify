// Client-side error reporting: catches JS errors and unhandled promise
// rejections and posts them to /api/errors (stored in D1) so they can be
// found and fixed. Same error within 5 minutes is sent once.

export type ErrorReport = {
  message: string;
  stack?: string;
  url?: string;
  userAgent?: string;
  source?: string;
};

const DEDUPE_MS = 5 * 60 * 1000;
const recent = new Map<string, number>();

function shouldSend(key: string): boolean {
  const now = Date.now();
  const last = recent.get(key);
  if (last && now - last < DEDUPE_MS) return false;
  recent.set(key, now);
  // Prune old entries so the map doesn't grow forever.
  for (const [k, t] of recent) {
    if (now - t > DEDUPE_MS) recent.delete(k);
  }
  return true;
}

export function reportError(input: ErrorReport): void {
  try {
    if (typeof window === "undefined") return;
    const message = (input.message || "Unknown error").slice(0, 2000);
    const source = input.source || "client";
    const key = `${source}|${message}`;
    if (!shouldSend(key)) return;
    const body = JSON.stringify({
      message,
      stack: input.stack,
      url: input.url || window.location.href,
      userAgent: input.userAgent || window.navigator.userAgent,
      source,
    });
    // Fire-and-forget; never block the app on reporting.
    void fetch("/api/errors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => {
      // ignore — reporting must never break the app
    });
  } catch {
    // ignore
  }
}

let installed = false;

export function installErrorHandlers(): void {
  if (typeof window === "undefined" || installed) return;
  installed = true;

  window.addEventListener("error", (event) => {
    const err = event.error as Error | undefined;
    reportError({
      message: event.message || (err?.message ?? "Script error"),
      stack: err?.stack,
      url: event.filename || window.location.href,
      source: "window.onerror",
    });
  });

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason as unknown;
    const err = reason instanceof Error ? reason : null;
    reportError({
      message: err?.message ?? (typeof reason === "string" ? reason : "Unhandled promise rejection"),
      stack: err?.stack,
      source: "unhandledrejection",
    });
  });
}
