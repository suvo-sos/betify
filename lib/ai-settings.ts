"use client";

import { useCallback, useEffect, useState } from "react";
import { deleteSyncedValue, getSyncedValue, initSyncedState, setSyncedValue } from "./app-state";
import { AI_AGENTS, DEFAULT_AGENT_ID, type AiAgentId } from "./ai-agents";
import { modelProvider, type AiProviderId } from "@/lib/ai-providers";

export type { AiProviderId } from "@/lib/ai-providers";

// Which model each AI agent uses, chosen in Settings. Stored in the
// synced store (localStorage cache, Cloudflare D1 across devices) so
// it survives reloads; the sidebar, the terminal panels and the
// Settings page all read and write the same store.

export const DEFAULT_MODEL = "openrouter/free";

const KEY = "ai-agent-models";
const CHANGED_EVENT = "ai-agent-models-changed";

export type AgentModels = Partial<Record<AiAgentId, string>>;

function readStored(): AgentModels {
  try {
    const raw = getSyncedValue(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: AgentModels = {};
    for (const a of AI_AGENTS) {
      if (typeof parsed[a.id] === "string" && (parsed[a.id] as string).trim()) {
        // The old default was a paid model; migrate it to the free router.
        const m = (parsed[a.id] as string).trim();
        out[a.id] = m === "openai/gpt-4o-mini" ? DEFAULT_MODEL : m;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function loadAgentModels(): AgentModels {
  if (typeof window === "undefined") return {};
  return readStored();
}

// Which AI provider the app uses (OpenRouter or Kilo Gateway), chosen
// in Settings. Stored in the synced store (D1 across devices) so it
// survives reloads. Per-agent model picks are kept per provider: a pick
// for the other provider is ignored while this one is active, and comes
// back when you switch back.
export const KILO_DEFAULT_MODEL = "kilo/kilo-auto/free";

const PROVIDER_KEY = "ai-provider";

export function loadAiProvider(): AiProviderId {
  if (typeof window === "undefined") return "openrouter";
  try {
    return getSyncedValue(PROVIDER_KEY) === "kilo" ? "kilo" : "openrouter";
  } catch {
    return "openrouter";
  }
}

export function setAiProvider(provider: AiProviderId) {
  try {
    setSyncedValue(PROVIDER_KEY, provider);
  } catch {
    // ignore
  }
  // Same event the model hook listens to, so every surface re-reads the
  // effective model for the new provider.
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: readStored() }));
}

export function getProviderDefaultModel(provider: AiProviderId): string {
  return provider === "kilo" ? KILO_DEFAULT_MODEL : DEFAULT_MODEL;
}

export function getAgentModel(agentId: string | null | undefined, fallback?: string): string {
  const provider = loadAiProvider();
  const models = loadAgentModels();
  const id = (agentId as AiAgentId) || DEFAULT_AGENT_ID;
  const stored = models[id];
  // Only a pick for the active provider counts; a pick for the other
  // provider stays stored and comes back when you switch back.
  if (stored && modelProvider(stored) === provider) return stored;
  if (fallback && modelProvider(fallback) === provider) return fallback;
  if (provider === "kilo") return KILO_DEFAULT_MODEL;
  try {
    const legacy = getSyncedValue("ai-sidebar-model");
    if (legacy && legacy !== "openai/gpt-4o-mini") return legacy;
  } catch {
    // ignore
  }
  return DEFAULT_MODEL;
}

export function setAgentModel(agentId: AiAgentId, model: string) {
  const next = { ...readStored(), [agentId]: model };
  try {
    setSyncedValue(KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: next }));
}

export function resetAgentModels() {
  try {
    deleteSyncedValue(KEY);
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: {} }));
}

// OpenRouter key saved on this device (Settings > API). Sent with AI
// requests so the user can use their own key instead of the server key.
const API_KEY_KEY = "openrouter-api-key";

export function loadApiKey(): string {
  if (typeof window === "undefined") return "";
  try {
    return localStorage.getItem(API_KEY_KEY) || "";
  } catch {
    return "";
  }
}

export function saveApiKey(key: string) {
  try {
    localStorage.setItem(API_KEY_KEY, key.trim());
  } catch {
    // ignore
  }
}

export function clearApiKey() {
  try {
    localStorage.removeItem(API_KEY_KEY);
  } catch {
    // ignore
  }
}

// Kilo Gateway key saved on this device (Settings > API). Same pattern
// as the OpenRouter key: sent with AI requests so the user can use
// their own key instead of the server key.
const KILO_API_KEY_KEY = "kilo-api-key";

export function loadKiloApiKey(): string {
  if (typeof window === "undefined") return "";
  try {
    return localStorage.getItem(KILO_API_KEY_KEY) || "";
  } catch {
    return "";
  }
}

export function saveKiloApiKey(key: string) {
  try {
    localStorage.setItem(KILO_API_KEY_KEY, key.trim());
  } catch {
    // ignore
  }
}

export function clearKiloApiKey() {
  try {
    localStorage.removeItem(KILO_API_KEY_KEY);
  } catch {
    // ignore
  }
}

// Web search keys saved on this device (Settings > API), one per
// provider. Sent with AI requests so the user can use their own keys
// instead of (or as well as) the server keys.
export type SearchProviderId = "firecrawl" | "exa" | "context";
const SEARCH_KEY_PREFIX = "search-key-";

export function loadSearchKey(provider: SearchProviderId): string {
  if (typeof window === "undefined") return "";
  try {
    return localStorage.getItem(SEARCH_KEY_PREFIX + provider) || "";
  } catch {
    return "";
  }
}

export function loadSearchKeys(): Record<SearchProviderId, string> {
  return {
    firecrawl: loadSearchKey("firecrawl"),
    exa: loadSearchKey("exa"),
    context: loadSearchKey("context"),
  };
}

export function saveSearchKey(provider: SearchProviderId, key: string) {
  try {
    localStorage.setItem(SEARCH_KEY_PREFIX + provider, key.trim());
  } catch {
    // ignore
  }
}

export function clearSearchKey(provider: SearchProviderId) {
  try {
    localStorage.removeItem(SEARCH_KEY_PREFIX + provider);
  } catch {
    // ignore
  }
}

// Which web search provider the AI uses: "all" or one provider id.
// Saved on this device, like the keys.
const SEARCH_PROVIDER_KEY = "ai-search-provider";
export type SearchProviderChoice = "all" | SearchProviderId;

export function loadSearchProvider(): SearchProviderChoice {
  if (typeof window === "undefined") return "all";
  try {
    const v = localStorage.getItem(SEARCH_PROVIDER_KEY) || "all";
    return v === "firecrawl" || v === "exa" || v === "context" ? v : "all";
  } catch {
    return "all";
  }
}

export function saveSearchProvider(choice: SearchProviderChoice) {
  try {
    localStorage.setItem(SEARCH_PROVIDER_KEY, choice);
  } catch {
    // ignore
  }
}

export function useAgentModels(): [AgentModels, (agentId: AiAgentId, model: string) => void, () => void] {
  const [models, setModels] = useState<AgentModels>({});
  useEffect(() => {
    let stored = readStored();
    if (Object.keys(stored).length === 0) {
      // First run: keep the model the user already picked in the sidebar.
      try {
        const legacy = getSyncedValue("ai-sidebar-model");
        if (legacy) {
          stored = Object.fromEntries(AI_AGENTS.map((a) => [a.id, legacy])) as AgentModels;
          setSyncedValue(KEY, JSON.stringify(stored));
        }
      } catch {
        // ignore
      }
    }
    setModels(stored);
    // D1 wins: re-read once the synced store has loaded, so a model
    // picked on another device replaces this device's cache.
    let cancelled = false;
    void initSyncedState().then(() => {
      if (!cancelled) setModels(readStored());
    });
    const onChange = (e: Event) => {
      setModels(((e as CustomEvent).detail ?? readStored()) as AgentModels);
    };
    window.addEventListener(CHANGED_EVENT, onChange);
    return () => {
      cancelled = true;
      window.removeEventListener(CHANGED_EVENT, onChange);
    };
  }, []);
  const setOne = useCallback((agentId: AiAgentId, model: string) => setAgentModel(agentId, model), []);
  const reset = useCallback(() => resetAgentModels(), []);
  return [models, setOne, reset];
}
