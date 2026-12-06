import { deleteSyncedValue, getSyncedValue, setSyncedValue } from "./app-state";

// Saved canvas layouts: snapshots of the canvas/app synced keys.
// The list of saved layouts now lives in Cloudflare D1 behind
// /api/db/layouts (GET on load, POST to save/upsert by name, DELETE
// to remove); the snapshots themselves capture the canvas synced
// keys (localStorage cache, D1 across devices). localStorage (`stock-layouts`)
// is only a fallback when the database is unavailable (e.g. local
// `next dev` without the D1 binding) and a one-time import source:
// on first successful API contact, existing local layouts are
// imported once if the DB is empty, then the local key is cleared
// and the DB is the source of truth from then on. The fallback never
// writes into the DB and never overwrites DB data.
//
// The exported functions stay synchronous (Settings calls them
// synchronously), so mutations update an in-memory cache immediately
// and sync to the server in the background. Layouts saved before the
// first sync finishes are tracked (preSyncAdded/Removed) so the sync
// neither drops them nor resurrects layouts the user just deleted.
// All storage access is defensive — corrupt entries are ignored and
// storage errors never throw to the caller.

export type SavedLayout = {
  id: string;
  name: string;
  createdAt: number;
  state: Record<string, string>;
};

const STORAGE_KEY = "stock-layouts";
const IMPORT_MARKER_KEY = "stock-db-imported-v1";
const IMPORT_DOMAIN = "layouts";

// Every key the canvas/app persists locally (see app/page.tsx and
// components/terminal-canvas.tsx). Only keys that currently exist are
// snapshotted, so a layout never restores a key that was never saved.
export const LAYOUT_STORAGE_KEYS = [
  "stock-canvas-placed",
  "stock-canvas-stats",
  "stock-canvas-news",
  "stock-canvas-competitors",
  "stock-canvas-info",
  "stock-canvas-wiki",
  "stock-canvas-viewport",
  "stock-app-state",
] as const;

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

function isValidLayout(value: unknown): value is SavedLayout {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || typeof v.name !== "string") return false;
  if (typeof v.createdAt !== "number" || !v.state || typeof v.state !== "object") return false;
  return Object.values(v.state).every((entry) => typeof entry === "string");
}

function readStored(): SavedLayout[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidLayout);
  } catch {
    return [];
  }
}

function writeStored(layouts: SavedLayout[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(layouts));
  } catch {
    // ignore storage errors (quota, private mode, ...)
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

// Server shape: { id, name, data, createdAt, updatedAt }, where
// `data` is the already-parsed snapshot (the canvas state object).
function mapServerLayout(value: unknown): SavedLayout | null {
  const l = value as Record<string, unknown> | null;
  if (
    !l ||
    typeof l !== "object" ||
    (typeof l.id !== "string" && typeof l.id !== "number") ||
    typeof l.name !== "string" ||
    !l.data ||
    typeof l.data !== "object"
  ) {
    return null;
  }
  const state: Record<string, string> = {};
  for (const [k, v] of Object.entries(l.data as Record<string, unknown>)) {
    if (typeof v === "string") state[k] = v;
  }
  return {
    id: String(l.id),
    name: l.name,
    createdAt: parseTime(l.createdAt),
    state,
  };
}

function mapServerLayouts(value: unknown): SavedLayout[] {
  if (!Array.isArray(value)) return [];
  const layouts: SavedLayout[] = [];
  for (const entry of value) {
    const l = mapServerLayout(entry);
    if (l) layouts.push(l);
  }
  return layouts;
}

// ---------- D1 sync ----------

// In-memory cache: the sync getters must stay synchronous for
// existing callers, so they read this cache once populated, and the
// localStorage snapshot before that.
let cache: SavedLayout[] | null = null;
// null = not yet probed, true = DB is the source of truth,
// false = DB unavailable, localStorage behaviour.
let dbMode: boolean | null = null;
let syncPromise: Promise<boolean> | null = null;
// Client (temporary) ids -> server ids, for layouts saved before the
// server answered. Lets load/delete resolve the right server row
// even when called with the id saveLayout() returned.
const idAliases = new Map<string, string>();
// Server ids of layouts saved while the first sync was still in
// flight; their save POST is awaited before a later delete.
const pendingSaves = new Map<string, Promise<string | null>>();
// Mutations made before the first sync finished, merged into the
// synced cache so the sync neither drops nor resurrects them.
const preSyncAdded = new Set<string>();
const preSyncRemoved = new Set<string>();

function resolveId(id: string): string {
  return idAliases.get(id) ?? id;
}

function serverIdParam(id: string): string | number {
  const resolved = resolveId(id);
  return /^\d+$/.test(resolved) ? Number(resolved) : resolved;
}

async function fetchLayoutsFromDb(): Promise<SavedLayout[]> {
  const res = await fetch("/api/db/layouts");
  if (!res.ok) throw new Error(`Layouts unavailable (${res.status})`);
  const data = (await res.json().catch(() => null)) as { layouts?: unknown } | null;
  return mapServerLayouts(data?.layouts);
}

// One-time import: if the DB has no layouts and localStorage holds
// some, POST them to /api/db/import. Returns true when the import
// endpoint answered OK (caller re-fetches so the cache holds the
// authoritative DB state, with server ids). The local key is cleared
// only when the server confirms it imported the layouts section; if
// the DB already has layouts, the DB wins and localStorage is
// ignored.
async function maybeImportLayouts(dbLayouts: SavedLayout[]): Promise<boolean> {
  if (typeof window === "undefined" || importDecided()) return false;
  if (dbLayouts.length > 0) {
    markImportDecided();
    return false;
  }
  let local: SavedLayout[];
  try {
    if (localStorage.getItem(STORAGE_KEY) == null) {
      markImportDecided();
      return false;
    }
    local = readStored();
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
        layouts: local.map((l) => ({ name: l.name, data: l.state })),
      }),
    });
    if (!res.ok) return false;
    const data = (await res.json().catch(() => null)) as { imported?: { layouts?: unknown } } | null;
    if (data?.imported?.layouts) {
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
// session. Callers do not need to await this: listLayouts() returns
// the local snapshot until the sync lands, and mutations below
// trigger the sync themselves.
function ensureDb(): Promise<boolean> {
  if (dbMode !== null) return Promise.resolve(dbMode);
  if (syncPromise) return syncPromise;
  syncPromise = (async () => {
    try {
      let layouts = await fetchLayoutsFromDb();
      const imported = await maybeImportLayouts(layouts);
      if (imported) layouts = await fetchLayoutsFromDb();
      const before = cache ?? [];
      const merged = layouts.filter((l) => !preSyncRemoved.has(l.id));
      for (const l of before) {
        if (preSyncAdded.has(l.id) && !merged.some((m) => m.id === l.id)) merged.push(l);
      }
      cache = merged;
      dbMode = true;
      return true;
    } catch {
      dbMode = false;
      cache = readStored();
      return false;
    }
  })();
  return syncPromise;
}

export function listLayouts(): SavedLayout[] {
  // Kick off the background sync on first read so the Settings list
  // refreshes to DB data without the caller changing.
  void ensureDb();
  return cache ?? readStored();
}

export function saveLayout(name: string): SavedLayout {
  const layouts = listLayouts();
  const layout: SavedLayout = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: name.trim() || `Layout ${layouts.length + 1}`,
    createdAt: Date.now(),
    state: {},
  };
  try {
    for (const key of LAYOUT_STORAGE_KEYS) {
      const value = getSyncedValue(key);
      if (value !== null) layout.state[key] = value;
    }
  } catch {
    // ignore storage errors; the layout still saves with what was captured
  }
  if (dbMode === null) preSyncAdded.add(layout.id);
  cache = [...layouts, layout];
  const savePromise = (async (): Promise<string | null> => {
    if (await ensureDb()) {
      try {
        // The server upserts by name, so re-saving a name returns
        // the existing row (with its server id).
        const res = await fetch("/api/db/layouts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: layout.name, data: layout.state }),
        });
        if (!res.ok) throw new Error(`Save layout failed (${res.status})`);
        const data = (await res.json().catch(() => null)) as { layout?: unknown } | null;
        const saved = mapServerLayout(data?.layout);
        if (saved) {
          idAliases.set(layout.id, saved.id);
          cache = (cache ?? []).map((l) =>
            l.id === layout.id ? { ...saved, state: layout.state } : l,
          );
          return saved.id;
        }
        return layout.id;
      } catch {
        // Server did not store it: drop the optimistic layout so
        // the UI does not show one that will vanish on next load.
        cache = (cache ?? []).filter((l) => l.id !== layout.id);
        return null;
      }
    }
    writeStored(cache ?? []);
    return layout.id;
  })();
  pendingSaves.set(layout.id, savePromise);
  void savePromise.finally(() => {
    if (pendingSaves.get(layout.id) === savePromise) pendingSaves.delete(layout.id);
  });
  return layout;
}

export function loadLayout(id: string): boolean {
  const resolved = resolveId(id);
  const layout = listLayouts().find((l) => l.id === id || l.id === resolved);
  if (!layout) return false;
  try {
    for (const key of LAYOUT_STORAGE_KEYS) {
      // Keys absent from the snapshot are removed, so loading a layout
      // never leaves stale cards from the previous layout behind. The
      // removal also deletes the key from D1, or the synced store would
      // restore it on the next load.
      if (key in layout.state) {
        setSyncedValue(key, layout.state[key]);
      } else {
        deleteSyncedValue(key);
      }
    }
  } catch {
    return false;
  }
  // The synced store debounces its D1 writes (~400ms), and a reload
  // would kill the timers before the snapshot reaches D1 — leaving the
  // old canvas in D1 to be restored on the next load. Wait for the
  // flush before reloading.
  window.setTimeout(() => window.location.reload(), 800);
  return true;
}

export function deleteLayout(id: string): void {
  if (dbMode === null) preSyncRemoved.add(resolveId(id));
  cache = listLayouts().filter((l) => l.id !== id);
  void (async () => {
    // If the layout was only just saved, wait for its POST so we
    // know the server id to delete (or learn the save failed and
    // there is nothing to delete).
    const pending = pendingSaves.get(id);
    const serverId = pending ? await pending : resolveId(id);
    if (await ensureDb()) {
      if (serverId == null) return;
      try {
        await fetch(`/api/db/layouts?id=${encodeURIComponent(String(serverIdParam(serverId)))}`, {
          method: "DELETE",
        });
      } catch {
        // ignore; next load re-syncs from the server
      }
    } else {
      writeStored(cache ?? []);
    }
  })();
}
