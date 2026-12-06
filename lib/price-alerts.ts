/**
 * Price alerts store + checker.
 *
 * Alerts now live in Cloudflare D1 behind /api/db/alerts (GET on
 * load, POST to create, DELETE to remove, PATCH to mark triggered).
 * localStorage (`stock-price-alerts`) is only a fallback when the
 * database is unavailable (e.g. local `next dev` without the D1
 * binding) and a one-time import source: on first successful API
 * contact, existing local alerts are imported once if the DB is
 * empty, then the local key is cleared and the DB is the source of
 * truth from then on. The fallback never writes into the DB and
 * never overwrites DB data.
 *
 * The exported functions stay synchronous (the panel and the engine
 * call them synchronously), so mutations update an in-memory cache
 * immediately, dispatch "price-alerts-changed", and sync to the
 * server in the background. Alerts created before the first sync
 * finishes are tracked (preSyncAdded/Removed/Triggered) so the sync
 * neither drops them nor resurrects alerts the user just deleted.
 *
 * Alerts only fire while the app is open (the coordinator mounts the
 * interval checker). No trigger is ever faked: checkAlerts() only
 * reports alerts whose level was actually crossed by a live price
 * fetched from /api/stats.
 */

export interface Alert {
  id: string;
  symbol: string;
  target: number;
  direction: "above" | "below";
  createdAt: number;
  triggered: boolean;
}

const STORAGE_KEY = "stock-price-alerts";
export const PRICE_ALERTS_CHANGED_EVENT = "price-alerts-changed";
const IMPORT_MARKER_KEY = "stock-db-imported-v1";
const IMPORT_DOMAIN = "alerts";

function dispatchChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(PRICE_ALERTS_CHANGED_EVENT));
  }
}

function isValidAlert(v: unknown): v is Alert {
  if (!v || typeof v !== "object") return false;
  const a = v as Record<string, unknown>;
  return (
    typeof a.id === "string" &&
    typeof a.symbol === "string" &&
    typeof a.target === "number" &&
    Number.isFinite(a.target) &&
    (a.direction === "above" || a.direction === "below") &&
    typeof a.createdAt === "number" &&
    typeof a.triggered === "boolean"
  );
}

// ---------- one-time import marker ----------
// Shared marker key across the three D1-backed stores; each domain
// records its own flag inside the stored JSON object, so the import
// decision is made once per domain and never repeated.
function importDecided(): boolean {
  try {
    const raw = localStorage.getItem(IMPORT_MARKER_KEY);
    if (!raw) return false;
    return (JSON.parse(raw) as Record<string, unknown>)[IMPORT_DOMAIN] === true;
  } catch {
    return false;
  }
}

function markImportDecided(): void {
  try {
    let marker: Record<string, boolean> = {};
    try {
      marker = JSON.parse(localStorage.getItem(IMPORT_MARKER_KEY) ?? "{}") as Record<string, boolean>;
    } catch {
      marker = {};
    }
    marker[IMPORT_DOMAIN] = true;
    localStorage.setItem(IMPORT_MARKER_KEY, JSON.stringify(marker));
  } catch {
    // ignore storage errors
  }
}

// ---------- localStorage (fallback + import source) ----------

function readLocalAlerts(): Alert[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidAlert);
  } catch {
    return [];
  }
}

function writeLocalAlerts(alerts: Alert[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(alerts));
  } catch {
    // ignore storage errors
  }
}

// ---------- D1 mapping helpers ----------

function parseTime(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const t = Date.parse(value);
    if (Number.isFinite(t)) return t;
  }
  return Date.now();
}

// Server shape: { id, symbol, direction, targetPrice, active,
// createdAt, triggeredAt }. The local Alert has no `active` field
// (no UI toggles it); an alert counts as triggered iff it has a
// triggeredAt timestamp.
function mapServerAlert(value: unknown): Alert | null {
  const a = value as Record<string, unknown> | null;
  if (
    !a ||
    typeof a !== "object" ||
    (typeof a.id !== "string" && typeof a.id !== "number") ||
    typeof a.symbol !== "string" ||
    (a.direction !== "above" && a.direction !== "below") ||
    typeof a.targetPrice !== "number" ||
    !Number.isFinite(a.targetPrice)
  ) {
    return null;
  }
  return {
    id: String(a.id),
    symbol: a.symbol,
    target: a.targetPrice,
    direction: a.direction,
    createdAt: parseTime(a.createdAt),
    triggered: a.triggeredAt != null,
  };
}

function mapServerAlerts(value: unknown): Alert[] {
  if (!Array.isArray(value)) return [];
  const alerts: Alert[] = [];
  for (const entry of value) {
    const a = mapServerAlert(entry);
    if (a) alerts.push(a);
  }
  return alerts;
}

// ---------- D1 sync ----------

// In-memory cache: the sync getters must stay synchronous for
// existing callers, so they read this cache once populated, and the
// localStorage snapshot before that.
let cache: Alert[] | null = null;
// null = not yet probed, true = DB is the source of truth,
// false = DB unavailable, localStorage behaviour.
let dbMode: boolean | null = null;
let syncPromise: Promise<boolean> | null = null;
// Client (temporary) ids -> server ids, for alerts created before
// the server answered. Lets remove/markTriggered resolve the right
// server row even when called with the id addAlert() returned.
const idAliases = new Map<string, string>();
// Server ids of alerts created while the first sync was still in
// flight; their create POST is awaited before a later remove/patch.
const pendingCreates = new Map<string, Promise<string | null>>();
// Mutations made before the first sync finished, replayed into the
// merged cache so the sync neither drops nor resurrects them.
const preSyncAdded = new Set<string>();
const preSyncRemoved = new Set<string>();
const preSyncTriggered = new Set<string>();

function resolveId(id: string): string {
  return idAliases.get(id) ?? id;
}

function serverIdParam(id: string): string | number {
  const resolved = resolveId(id);
  return /^\d+$/.test(resolved) ? Number(resolved) : resolved;
}

async function fetchAlertsFromDb(): Promise<Alert[]> {
  const res = await fetch("/api/db/alerts");
  if (!res.ok) throw new Error(`Alerts unavailable (${res.status})`);
  const data = (await res.json().catch(() => null)) as { alerts?: unknown } | null;
  return mapServerAlerts(data?.alerts);
}

// One-time import: if the DB has no alerts and localStorage holds
// some, POST them to /api/db/import. Returns true when the import
// endpoint answered OK (caller re-fetches so the cache holds the
// authoritative DB state). The local key is cleared only when the
// server confirms it imported the alerts section; if the DB already
// has alerts, the DB wins and localStorage is ignored.
async function maybeImportAlerts(dbAlerts: Alert[]): Promise<boolean> {
  if (typeof window === "undefined" || importDecided()) return false;
  if (dbAlerts.length > 0) {
    markImportDecided();
    return false;
  }
  let local: Alert[];
  try {
    if (localStorage.getItem(STORAGE_KEY) == null) {
      markImportDecided();
      return false;
    }
    local = readLocalAlerts();
  } catch {
    markImportDecided();
    return false;
  }
  if (local.length === 0) {
    markImportDecided();
    return false;
  }
  try {
    const res = await fetch("/api/db/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        alerts: local.map((a) => ({
          symbol: a.symbol,
          direction: a.direction,
          targetPrice: a.target,
          active: !a.triggered,
          createdAt: new Date(a.createdAt).toISOString(),
          triggeredAt: a.triggered ? new Date(a.createdAt).toISOString() : null,
        })),
      }),
    });
    if (!res.ok) return false;
    const data = (await res.json().catch(() => null)) as { imported?: { alerts?: unknown } } | null;
    if (data?.imported?.alerts) {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        // ignore
      }
    }
    markImportDecided();
    return true;
  } catch {
    // Import not attempted/confirmed: no marker, so a later load
    // retries. Local data is untouched.
    return false;
  }
}

// Probe the DB once per session. On success the cache holds DB data
// (after any one-time import, merged with pre-sync mutations); on
// any failure (503 "database unavailable", network error, ...) the
// app falls back to localStorage behaviour for the rest of the
// session.
function ensureDb(): Promise<boolean> {
  if (dbMode !== null) return Promise.resolve(dbMode);
  if (syncPromise) return syncPromise;
  syncPromise = (async () => {
    try {
      let alerts = await fetchAlertsFromDb();
      const imported = await maybeImportAlerts(alerts);
      if (imported) alerts = await fetchAlertsFromDb();
      const before = cache ?? [];
      const merged = alerts.filter((a) => !preSyncRemoved.has(a.id));
      for (const a of before) {
        if (preSyncAdded.has(a.id) && !merged.some((m) => m.id === a.id)) merged.push(a);
      }
      for (const id of preSyncTriggered) {
        const hit = merged.find((m) => m.id === id);
        if (hit) hit.triggered = true;
      }
      cache = merged;
      dbMode = true;
      dispatchChanged();
      return true;
    } catch {
      dbMode = false;
      cache = readLocalAlerts();
      return false;
    }
  })();
  return syncPromise;
}

export function loadAlerts(): Alert[] {
  return cache ?? readLocalAlerts();
}

function setCache(alerts: Alert[]): void {
  cache = [...alerts];
  dispatchChanged();
}

// Full-array setter (exported for compatibility). In DB mode there
// is no bulk endpoint, so it reconciles against the server: new
// alerts are POSTed, missing ones DELETEd, changed triggered flags
// PATCHed. In fallback mode it writes localStorage, as before.
export function saveAlerts(alerts: Alert[]): void {
  setCache(alerts);
  void (async () => {
    if (await ensureDb()) {
      try {
        const server = await fetchAlertsFromDb();
        const serverById = new Map(server.map((a) => [a.id, a]));
        for (const a of cache ?? []) {
          const match = serverById.get(resolveId(a.id));
          if (!match) {
            const res = await fetch("/api/db/alerts", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ symbol: a.symbol, direction: a.direction, targetPrice: a.target }),
            });
            if (res.ok) {
              const data = (await res.json().catch(() => null)) as { alert?: unknown } | null;
              const created = mapServerAlert(data?.alert);
              if (created) {
                idAliases.set(a.id, created.id);
                cache = (cache ?? []).map((x) => (x.id === a.id ? created : x));
              }
            }
          } else if (match.triggered !== a.triggered) {
            await fetch("/api/db/alerts", {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ id: serverIdParam(a.id), triggered: a.triggered }),
            });
          }
        }
        for (const s of server) {
          const stillThere = (cache ?? []).some((a) => resolveId(a.id) === s.id);
          if (!stillThere) {
            await fetch(`/api/db/alerts?id=${encodeURIComponent(String(serverIdParam(s.id)))}`, {
              method: "DELETE",
            });
          }
        }
        dispatchChanged();
      } catch {
        // ignore; next load re-syncs from the server
      }
    } else {
      writeLocalAlerts(cache ?? []);
    }
  })();
}

function makeId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

export function addAlert(
  symbol: string,
  target: number,
  direction: "above" | "below",
): Alert {
  const alert: Alert = {
    id: makeId(),
    symbol: symbol.trim().toUpperCase(),
    target,
    direction,
    createdAt: Date.now(),
    triggered: false,
  };
  if (dbMode === null) preSyncAdded.add(alert.id);
  setCache([...loadAlerts(), alert]);
  const createPromise = (async (): Promise<string | null> => {
    if (await ensureDb()) {
      try {
        const res = await fetch("/api/db/alerts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ symbol: alert.symbol, direction: alert.direction, targetPrice: alert.target }),
        });
        if (!res.ok) throw new Error(`Create alert failed (${res.status})`);
        const data = (await res.json().catch(() => null)) as { alert?: unknown } | null;
        const created = mapServerAlert(data?.alert);
        if (created) {
          idAliases.set(alert.id, created.id);
          cache = (cache ?? []).map((a) => (a.id === alert.id ? created : a));
          dispatchChanged();
          return created.id;
        }
        return alert.id;
      } catch {
        // Server did not store it: drop the optimistic alert so the
        // UI does not show an alert that will vanish on next load.
        cache = (cache ?? []).filter((a) => a.id !== alert.id);
        dispatchChanged();
        return null;
      }
    }
    writeLocalAlerts(cache ?? []);
    return alert.id;
  })();
  pendingCreates.set(alert.id, createPromise);
  void createPromise.finally(() => {
    if (pendingCreates.get(alert.id) === createPromise) pendingCreates.delete(alert.id);
  });
  return alert;
}

export function removeAlert(id: string): void {
  const removed = loadAlerts().find((a) => a.id === id);
  if (dbMode === null) preSyncRemoved.add(resolveId(id));
  setCache(loadAlerts().filter((a) => a.id !== id));
  void (async () => {
    // If the alert was only just created, wait for its POST so we
    // know the server id to delete (or learn the create failed and
    // there is nothing to delete).
    const pending = pendingCreates.get(id);
    const serverId = pending ? await pending : resolveId(id);
    if (await ensureDb()) {
      if (serverId == null) return;
      try {
        await fetch(`/api/db/alerts?id=${encodeURIComponent(String(serverIdParam(serverId)))}`, {
          method: "DELETE",
        });
      } catch {
        // Server still holds it; next load re-syncs. Re-show it so
        // the UI does not claim a delete that did not happen.
        if (removed) setCache([...loadAlerts(), removed]);
      }
    } else {
      writeLocalAlerts(cache ?? []);
    }
  })();
}

export function markTriggered(id: string): void {
  if (dbMode === null) preSyncTriggered.add(resolveId(id));
  setCache(loadAlerts().map((a) => (a.id === id ? { ...a, triggered: true } : a)));
  void (async () => {
    const pending = pendingCreates.get(id);
    const serverId = pending ? await pending : resolveId(id);
    if (await ensureDb()) {
      if (serverId == null) return;
      try {
        await fetch("/api/db/alerts", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: serverIdParam(serverId), triggered: true }),
        });
      } catch {
        // ignore; the alert fires again on next load if still crossed
      }
    } else {
      writeLocalAlerts(cache ?? []);
    }
  })();
}

/**
 * Fetch the live price for each symbol with an untriggered alert
 * (symbols deduped) and return the alerts whose level just crossed:
 * price >= target for "above", price <= target for "below".
 * Symbols whose price cannot be fetched are skipped, never reported.
 */
export async function checkAlerts(): Promise<Alert[]> {
  await ensureDb();
  const pending = loadAlerts().filter((a) => !a.triggered);
  if (pending.length === 0) return [];
  const symbols = [...new Set(pending.map((a) => a.symbol))];
  const prices = new Map<string, number>();
  await Promise.all(
    symbols.map(async (sym) => {
      try {
        const res = await fetch(`/api/stats?symbol=${encodeURIComponent(sym)}`);
        if (!res.ok) return;
        const data = (await res.json()) as { price?: unknown };
        if (typeof data?.price === "number" && Number.isFinite(data.price)) {
          prices.set(sym, data.price);
        }
      } catch {
        // skip symbols whose price cannot be fetched
      }
    }),
  );
  return pending.filter((a) => {
    const price = prices.get(a.symbol);
    if (price == null) return false;
    return a.direction === "above" ? price >= a.target : price <= a.target;
  });
}
