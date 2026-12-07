"use client";

import * as React from "react";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { AI_AGENTS } from "@/lib/ai-agents";
import {
  DEFAULT_MODEL,
  clearApiKey,
  clearKiloApiKey,
  getAgentModel,
  loadAiProvider,
  loadApiKey,
  loadKiloApiKey,
  loadSearchProvider,
  saveApiKey,
  saveKiloApiKey,
  saveSearchProvider,
  setAiProvider,
  useAgentModels,
  type AiProviderId,
  type SearchProviderChoice,
} from "@/lib/ai-settings";
import { modelProvider } from "@/lib/ai-providers";
import {
  deleteLayout,
  listLayouts,
  loadLayout,
  saveLayout,
  type SavedLayout,
} from "@/lib/layouts";
import { deleteSyncedValue } from "@/lib/app-state";
import { InstallAppButton } from "@/components/install-app-button";
import { HugeIcon } from "./huge-icon";

type ORModel = { id: string; name: string; contextLength?: number | null; isFree?: boolean };
type ModelGroup = { name: string; items: { id: string; name: string }[] };

function groupModels(models: ORModel[]): ModelGroup[] {
  const free: { id: string; name: string }[] = [];
  const map = new Map<string, { id: string; name: string }[]>();
  for (const m of models) {
    const item = { id: m.id, name: m.name || m.id };
    if (m.isFree) {
      free.push(item);
      continue;
    }
    const [providerRaw] = m.id.split("/");
    const provider = providerRaw
      ? providerRaw.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
      : "Other";
    const arr = map.get(provider) ?? [];
    arr.push(item);
    map.set(provider, arr);
  }
  const groups = Array.from(map.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, items]) => ({ name, items }));
  if (free.length > 0) {
    groups.unshift({ name: "Free", items: free.sort((a, b) => a.name.localeCompare(b.name)) });
  }
  return groups;
}

type SettingsTab = "model" | "api" | "general";
const TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: "model", label: "Model" },
  { id: "api", label: "API" },
  { id: "general", label: "General" },
];

// Every key the canvas/board persists locally; Reset canvas clears them all.
const CANVAS_STORAGE_KEYS = [
  "betify-board-placed",
  "stock-canvas-placed",
  "stock-canvas-stats",
  "stock-canvas-news",
  "stock-canvas-competitors",
  "stock-canvas-info",
  "stock-canvas-wiki",
  "stock-canvas-viewport",
];

export function SettingsPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [tab, setTab] = React.useState<SettingsTab>("model");
  const [, setAgentModel, resetAgentModels] = useAgentModels();
  const [provider, setProvider] = React.useState<AiProviderId>("openrouter");
  const [modelGroups, setModelGroups] = React.useState<ModelGroup[]>([]);
  const [modelsLoading, setModelsLoading] = React.useState(false);
  const [modelsError, setModelsError] = React.useState<string | null>(null);
  const { theme, setTheme } = useTheme();
  const [apiKeyInput, setApiKeyInput] = React.useState("");
  const [apiKeySaved, setApiKeySaved] = React.useState(false);
  const [apiKeyNote, setApiKeyNote] = React.useState<string | null>(null);
  const [kiloKeyInput, setKiloKeyInput] = React.useState("");
  const [kiloKeySaved, setKiloKeySaved] = React.useState(false);
  const [kiloKeyNote, setKiloKeyNote] = React.useState<string | null>(null);
  const [testStatus, setTestStatus] = React.useState<"idle" | "testing" | "ok" | "error">("idle");
  const [testError, setTestError] = React.useState<string | null>(null);
  // Web search provider (Firecrawl / Exa / context.dev): which one the
  // AI uses. The keys live on the server, so nothing to paste here.
  const [searchProvider, setSearchProvider] = React.useState<SearchProviderChoice>("all");
  const [layouts, setLayouts] = React.useState<SavedLayout[]>([]);
  const [layoutName, setLayoutName] = React.useState("");

  React.useEffect(() => {
    if (!open) return;
    setApiKeySaved(loadApiKey().length > 0);
    setApiKeyInput("");
    setApiKeyNote(null);
    setKiloKeySaved(loadKiloApiKey().length > 0);
    setKiloKeyInput("");
    setKiloKeyNote(null);
    setProvider(loadAiProvider());
    setTestStatus("idle");
    setTestError(null);
    setSearchProvider(loadSearchProvider());
    setLayouts(listLayouts());
    setLayoutName("");
  }, [open ]);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  React.useEffect(() => {
    if (!open || modelGroups.length > 0) return;
    let cancelled = false;
    setModelsLoading(true);
    setModelsError(null);
    fetch("/api/ai/models")
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as { models?: ORModel[]; error?: string } | null;
        if (!res.ok) throw new Error(data?.error || `Failed to load models (${res.status})`);
        if (cancelled) return;
        setModelGroups(groupModels(data?.models ?? []));
      })
      .catch((err) => {
        if (!cancelled) setModelsError(err instanceof Error ? err.message : "Failed to load models");
      })
      .finally(() => {
        if (!cancelled) setModelsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, modelGroups.length]);

  if (!open) return null;

  // Only the selected provider's models are offered — a pick for the
  // other provider would be ignored while this one is active.
  const visibleGroups = modelGroups
    .map((g) => ({ ...g, items: g.items.filter((m) => modelProvider(m.id) === provider) }))
    .filter((g) => g.items.length > 0);
  const flat = visibleGroups.flatMap((g) => g.items);

  const saveKey = () => {
    const key = apiKeyInput.trim();
    if (!key) {
      setApiKeyNote("Paste a key first.");
      return;
    }
    saveApiKey(key);
    setApiKeyInput("");
    setApiKeySaved(true);
    setApiKeyNote("Key saved on this device.");
  };

  const removeKey = () => {
    clearApiKey();
    setApiKeySaved(false);
    setApiKeyNote("Key removed. AI requests use the server key again.");
  };

  const saveKiloKey = () => {
    const key = kiloKeyInput.trim();
    if (!key) {
      setKiloKeyNote("Paste a key first.");
      return;
    }
    saveKiloApiKey(key);
    setKiloKeyInput("");
    setKiloKeySaved(true);
    setKiloKeyNote("Key saved on this device.");
  };

  const removeKiloKey = () => {
    clearKiloApiKey();
    setKiloKeySaved(false);
    setKiloKeyNote("Key removed. Kilo requests use the server key again.");
  };

  const testConnection = async () => {
    setTestStatus("testing");
    setTestError(null);
    try {
      const res = await fetch("/api/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent: "general",
          model: getAgentModel("general"),
          apiKey: loadApiKey() || undefined,
          kiloApiKey: loadKiloApiKey() || undefined,
          maxTokens: 10,
          messages: [{ role: "user", content: "Reply with just the word OK." }],
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error || `Request failed (${res.status})`);
      }
      await res.text();
      setTestStatus("ok");
    } catch (err) {
      setTestStatus("error");
      setTestError(err instanceof Error ? err.message : "Connection failed");
    }
  };

  const handleSaveLayout = () => {
    saveLayout(layoutName);
    setLayouts(listLayouts());
    setLayoutName("");
  };

  const handleDeleteLayout = (id: string) => {
    deleteLayout(id);
    setLayouts(listLayouts());
  };

  const resetCanvas = () => {
    if (
      !window.confirm(
        "Clear the saved canvas layout (all stock, stats, news, competitors and info cards) and start empty?",
      )
    ) {
      return;
    }
    try {
      for (const k of CANVAS_STORAGE_KEYS) deleteSyncedValue(k);
    } catch {
      // ignore
    }
    // The synced store debounces its D1 writes (~400ms), and a reload
    // would kill the timers before the deletes reach D1 — leaving the
    // old canvas in D1 to be restored on the next load. Wait for the
    // flush before reloading.
    window.setTimeout(() => window.location.reload(), 800);
  };

  return (
    <div className="fixed inset-0 z-[60] overflow-y-auto bg-background" role="dialog" aria-modal="true" aria-label="Settings">
      <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col px-4 py-6">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-bold">Settings</h1>
          <Button type="button" variant="ghost" size="icon" aria-label="Close settings" onClick={onClose}>
            <HugeIcon icon={Cancel01Icon} size={18} />
          </Button>
        </div>

        <div className="mt-4 flex rounded-lg bg-muted p-1" role="tablist" aria-label="Settings sections">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={
                tab === t.id
                  ? "flex-1 rounded-md bg-card px-3 py-1.5 text-sm font-medium shadow-sm"
                  : "flex-1 rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
              }
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === "model" && (
          <section className="mt-6">
            <h2 className="text-base font-semibold">AI provider</h2>
            <div className="mt-3 flex rounded-lg bg-muted p-1" role="tablist" aria-label="AI provider">
              {(
                [
                  { id: "openrouter", label: "OpenRouter" },
                  { id: "kilo", label: "Kilo Gateway" },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  aria-selected={provider === p.id}
                  onClick={() => {
                    setAiProvider(p.id);
                    setProvider(p.id);
                  }}
                  className={
                    provider === p.id
                      ? "flex-1 rounded-md bg-card px-3 py-1.5 text-sm font-medium shadow-sm"
                      : "flex-1 rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
                  }
                >
                  {p.label}
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {provider === "kilo"
                ? "Kilo Gateway models. Uses your Kilo key in Settings > API."
                : "OpenRouter models. Uses your OpenRouter key in Settings > API."}
            </p>

            <h2 className="mt-6 text-base font-semibold">AI models per task</h2>
            {modelsLoading && <p className="mt-4 text-sm text-muted-foreground">Loading models...</p>}
            {modelsError && <p className="mt-4 text-sm text-red-600">Could not load models: {modelsError}</p>}
            <div className="mt-4 space-y-3">
              {AI_AGENTS.map((a) => {
                const current = getAgentModel(a.id);
                const inList = flat.some((m) => m.id === current);
                return (
                  <div key={a.id} className="rounded-xl border border-border bg-card p-3">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold">{a.name}</div>
                    </div>
                    <select
                      aria-label={`Model for ${a.name}`}
                      value={current}
                      disabled={modelsLoading || modelGroups.length === 0}
                      onChange={(e) => setAgentModel(a.id, e.target.value)}
                      className="mt-2 w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm outline-none"
                    >
                      {!inList && <option value={current}>{current}</option>}
                      {visibleGroups.map((g) => (
                        <optgroup key={g.name} label={g.name}>
                          {g.items.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => resetAgentModels()}
              className="mt-4 rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              Reset all
            </button>
          </section>
        )}

        {tab === "api" && (
          <section className="mt-6">
            <h2 className="text-base font-semibold">OpenRouter API key</h2>
            <p className="mt-3 text-sm">
              {apiKeySaved ? "A key is saved on this device." : "No key saved yet."}
            </p>
            <input
              type="password"
              placeholder="sk-or-v1-..."
              value={apiKeyInput}
              autoComplete="off"
              onChange={(e) => setApiKeyInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") saveKey();
              }}
              className="mt-3 w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm outline-none"
            />
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={saveKey}
                className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground"
              >
                Save key
              </button>
              {apiKeySaved && (
                <button
                  type="button"
                  onClick={removeKey}
                  className="rounded-md border border-border bg-card px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
                >
                  Remove key
                </button>
              )}
            </div>
            {apiKeyNote && <p className="mt-2 text-xs text-muted-foreground">{apiKeyNote}</p>}

            <button
              type="button"
              onClick={testConnection}
              disabled={testStatus === "testing"}
              className="mt-4 rounded-md border border-border bg-card px-3 py-1.5 text-sm font-medium hover:text-foreground disabled:opacity-50"
            >
              {testStatus === "testing" ? "Testing..." : "Test connection"}
            </button>
            {testStatus === "ok" && <p className="mt-2 text-sm text-green-600">Connected, the key works.</p>}
            {testStatus === "error" && (
              <p className="mt-2 text-sm text-red-600">Failed: {testError}</p>
            )}

            <h2 className="mt-8 text-base font-semibold">Kilo Gateway API key</h2>
            <p className="mt-3 text-sm">
              {kiloKeySaved ? "A key is saved on this device." : "No key saved yet. Kilo models need a key — get one at kilo.ai."}
            </p>
            <input
              type="password"
              placeholder="Kilo API key"
              value={kiloKeyInput}
              autoComplete="off"
              onChange={(e) => setKiloKeyInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") saveKiloKey();
              }}
              className="mt-3 w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm outline-none"
            />
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={saveKiloKey}
                className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground"
              >
                Save key
              </button>
              {kiloKeySaved && (
                <button
                  type="button"
                  onClick={removeKiloKey}
                  className="rounded-md border border-border bg-card px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
                >
                  Remove key
                </button>
              )}
            </div>
            {kiloKeyNote && <p className="mt-2 text-xs text-muted-foreground">{kiloKeyNote}</p>}
          </section>
        )}

        {tab === "api" && (
          <section className="mt-8">
            <h2 className="text-base font-semibold">Web search</h2>
            <select
              aria-label="Web search provider"
              value={searchProvider}
              onChange={(e) => {
                const v = e.target.value as SearchProviderChoice;
                setSearchProvider(v);
                saveSearchProvider(v);
              }}
              className="mt-3 w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm outline-none"
            >
              <option value="all">All providers</option>
              <option value="firecrawl">Firecrawl</option>
              <option value="exa">Exa</option>
              <option value="context">context.dev</option>
            </select>
          </section>
        )}

        {tab === "general" && (
          <section className="mt-6">
            <h2 className="text-base font-semibold">Appearance</h2>
            <div className="mt-3 flex rounded-lg bg-muted p-1" role="group" aria-label="Theme">
              {(["light", "dark", "terminal", "system"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTheme(t)}
                  className={
                    theme === t
                      ? "flex-1 rounded-md bg-card px-3 py-1.5 text-sm font-medium capitalize shadow-sm"
                      : "flex-1 rounded-md px-3 py-1.5 text-sm font-medium capitalize text-muted-foreground hover:text-foreground"
                  }
                >
                  {t === "system" ? "System" : t}
                </button>
              ))}
            </div>

            <h2 className="mt-8 text-base font-semibold">Workspace</h2>
            <button
              type="button"
              onClick={resetCanvas}
              className="mt-3 rounded-md border border-border bg-card px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
            >
              Reset canvas layout
            </button>

            <h2 className="mt-8 text-base font-semibold">Saved layouts</h2>
            <div className="mt-3 flex gap-2">
              <input
                type="text"
                placeholder="Layout name"
                aria-label="Layout name"
                value={layoutName}
                onChange={(e) => setLayoutName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleSaveLayout();
                }}
                className="min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 py-2 text-sm outline-none"
              />
              <button
                type="button"
                onClick={handleSaveLayout}
                className="shrink-0 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground"
              >
                Save
              </button>
            </div>
            {layouts.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">No saved layouts yet.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {layouts.map((l) => (
                  <li
                    key={l.id}
                    className="flex items-center gap-2 rounded-xl border border-border bg-card p-3"
                  >
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{l.name}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {new Date(l.createdAt).toLocaleDateString()}
                    </span>
                    <button
                      type="button"
                      onClick={() => loadLayout(l.id)}
                      className="shrink-0 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground"
                    >
                      Load
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteLayout(l.id)}
                      className="shrink-0 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                    >
                      Delete
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <h2 className="mt-8 text-base font-semibold">Install app</h2>
            <InstallAppButton variant="button" />
          </section>
        )}
      </div>
    </div>
  );
}
