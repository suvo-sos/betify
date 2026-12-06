"use client";

import * as React from "react";
import {
  AiBrain01Icon,
  AiChat02Icon,
  ArrowLeft01Icon,
  ArrowUp02Icon,
  Cancel01Icon,
  ChevronDownIcon,
  Copy01Icon,
  Delete02Icon,
  HistoryIcon,
  PlusSignIcon,
  RefreshIcon,
  StopIcon,
  Tick01Icon,
} from "@hugeicons/core-free-icons";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai/conversation";
import { Message, MessageAction, MessageActions, MessageContent, MessageResponse } from "@/components/ai/message";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai/reasoning";
import { Shimmer } from "@/components/ai/shimmer";
import {
  ModelSelector,
  ModelSelectorContent,
  ModelSelectorEmpty,
  ModelSelectorGroup,
  ModelSelectorInput,
  ModelSelectorItem,
  ModelSelectorList,
  ModelSelectorName,
  ModelSelectorTrigger,
} from "@/components/ai/model-selector";
import { AI_AGENTS, getAgent, type AiAgentId } from "@/lib/ai-agents";
import { getAgentModel, loadAiProvider, loadApiKey, loadKiloApiKey, loadSearchProvider, useAgentModels } from "@/lib/ai-settings";
import { modelProvider } from "@/lib/ai-providers";
import { getSyncedValue, initSyncedState, setSyncedValue } from "@/lib/app-state";
import { useErrorToasts } from "@/components/error-toasts";
import { StockLogo } from "@/components/stock-logo";
import { useSavedStocks } from "@/lib/saved-stocks";
import { stockBySymbol, type Stock } from "@/lib/stocks";
import { HugeIcon } from "./huge-icon";

type Msg = { role: "user" | "assistant"; content: string };

// One NDJSON event line from /api/ai.
type AiStreamEvent = { t?: string; d?: string; id?: string; name?: string; query?: string };

type Chat = {
  id: string;
  agentId: AiAgentId;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: Msg[];
};

type ORModel = { id: string; name: string; contextLength?: number | null; isFree?: boolean };
type ModelGroup = { name: string; items: { id: string; name: string; contextLength?: number | null }[] };

// The agent's knowledge directory, as the /api/ai/knowledge route
// returns it — the same live workspace the agent reads from D1.
type KnowledgeData = {
  canvas: { symbol: string; name?: string }[];
  chart: { view: string; symbol: string; timeframe: string };
  saved: { symbol: string; name?: string }[];
  paper: {
    cashInr: number;
    depositedInr: number;
    holdings: { symbol: string; qty: number; avgPriceInr: number }[];
    trades: { side: string; symbol: string; qty: number; priceInr: number; at: string }[];
  };
};

function formatInr(n: number): string {
  return `₹${Math.round(n).toLocaleString("en-IN")}`;
}

const HISTORY_KEY = "ai-chat-history";
const MAX_CHATS = 20;
const MAX_MSGS = 30;
const MAX_MSG_CHARS = 4000;

const efforts = [
  { id: "low", name: "Low" },
  { id: "medium", name: "Medium" },
  { id: "high", name: "High" },
];

function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }
}

function groupModels(models: ORModel[]): ModelGroup[] {
  const free: ModelGroup["items"] = [];
  const map = new Map<string, ModelGroup["items"]>();

  for (const m of models) {
    const item = { id: m.id, name: m.name || m.id, contextLength: m.contextLength ?? undefined };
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

  // "openrouter/free" is the app's default model, but it is a router
  // pseudo-model that never appears in OpenRouter's /models list. Without
  // it here, the first load silently reset the model to the first listed
  // one — the picker then showed a model the user never chose.
  if (!free.some((m) => m.id === "openrouter/free")) {
    free.unshift({ id: "openrouter/free", name: "OpenRouter Free" });
  }

  const groups = Array.from(map.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, items]) => ({ name, items }));

  if (free.length > 0) {
    groups.unshift({ name: "Free", items: free.sort((a, b) => a.name.localeCompare(b.name)) });
  }
  return groups;
}

// "@SYMBOL" mentions in a message (e.g. "@TATAMOTORS"), upper-cased and
// de-duplicated, in order of appearance.
function parseMentions(text: string): string[] {
  const found: string[] = [];
  const re = /@([A-Za-z0-9][A-Za-z0-9.^=\-]{0,19})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const sym = m[1].toUpperCase();
    if (!found.includes(sym)) found.push(sym);
  }
  return found;
}

// The @word immediately before the cursor: "@" at the start or after a
// space, followed by symbol characters only (no whitespace). Returns the
// full word range (including symbol chars after the cursor) so applying a
// mention replaces the whole word.
function findAtWord(value: string, cursor: number): { start: number; end: number; query: string } | null {
  const before = value.slice(0, cursor);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  if (at > 0 && !/\s/.test(before[at - 1])) return null;
  const queryBefore = before.slice(at + 1);
  if (/\s/.test(queryBefore) || !/^[A-Za-z0-9.^=\-]*$/.test(queryBefore)) return null;
  let end = cursor;
  while (end < value.length && /[A-Za-z0-9.^=\-]/.test(value[end])) end++;
  return { start: at, end, query: value.slice(at + 1, end) };
}

function parseChats(raw: string | null): Chat[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((c): c is Chat => {
        if (!c || typeof c !== "object") return false;
        const o = c as Record<string, unknown>;
        return (
          typeof o.id === "string" &&
          typeof o.agentId === "string" &&
          typeof o.title === "string" &&
          Array.isArray(o.messages)
        );
      })
      .map((c) => ({
        ...c,
        createdAt: typeof c.createdAt === "number" ? c.createdAt : Date.now(),
        updatedAt: typeof c.updatedAt === "number" ? c.updatedAt : Date.now(),
        messages: c.messages
          .filter((m): m is Msg => !!m && typeof m === "object" && (m as Msg).role !== undefined && typeof (m as Msg).content === "string")
          .slice(-MAX_MSGS)
          .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MSG_CHARS) })),
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_CHATS);
  } catch {
    return [];
  }
}

function persistChats(chats: Chat[]) {
  try {
    const trimmed = chats
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_CHATS)
      .map((c) => ({
        ...c,
        messages: c.messages.slice(-MAX_MSGS).map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MSG_CHARS) })),
      }));
    setSyncedValue(HISTORY_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore
  }
}

function formatChatDate(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export type AiAttachment = { title: string; link: string; publisher?: string; publishedAt?: number | null; preview?: string };

export function AiSidebar({
  attachment,
  onClearAttachment,
  open: controlledOpen,
  onOpenChange,
  hideTrigger,
}: {
  attachment?: AiAttachment | null;
  onClearAttachment?: () => void;
  // Controlled mode: when open/onOpenChange are given, the parent owns
  // the open state (so one chat instance can be opened from several
  // buttons). Otherwise the component manages its own state.
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  // Hide the built-in trigger button (the parent renders its own button).
  hideTrigger?: boolean;
} = {}) {
  const [internalOpen, setInternalOpen] = React.useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = React.useCallback(
    (value: boolean | ((prev: boolean) => boolean)) => {
      const next = typeof value === "function" ? value(open) : value;
      if (onOpenChange) onOpenChange(next);
      else setInternalOpen(next);
    },
    [onOpenChange, open],
  );
  const [agentId, setAgentId] = React.useState<AiAgentId>("general");
  // All saved chats, newest first. The active chat is the one being
  // viewed; a fresh chat is created on the first message sent.
  const [chats, setChats] = React.useState<Chat[]>([]);
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const activeChat = chats.find((c) => c.id === activeId) ?? null;
  const messages = activeChat?.messages ?? [];
  const agent = getAgent(agentId);
  const [loading, setLoading] = React.useState(false);
  const abortRef = React.useRef<AbortController | null>(null);
  const [copiedIdx, setCopiedIdx] = React.useState<number | null>(null);
  // The model is chosen per agent in Settings (and by the picker below),
  // for the provider selected in Settings — getAgentModel is
  // provider-aware, so a pick for the other provider is ignored.
  const [, setAgentModel] = useAgentModels();
  const model = getAgentModel(agentId);
  const setModel = React.useCallback((m: string) => setAgentModel(agentId, m), [agentId, setAgentModel]);
  const [effort, setEffort] = React.useState(efforts[1].id);
  const [modelGroups, setModelGroups] = React.useState<ModelGroup[]>([]);
  // Only the selected provider's models are shown in the picker — a
  // pick for the other provider would be ignored by getAgentModel.
  const visibleGroups = modelGroups
    .map((g) => ({ ...g, items: g.items.filter((m) => modelProvider(m.id) === loadAiProvider()) }))
    .filter((g) => g.items.length > 0);
  const [modelsLoading, setModelsLoading] = React.useState(false);
  const [modelsError, setModelsError] = React.useState<string | null>(null);
  const [modelPickerOpen, setModelPickerOpen] = React.useState(false);
  const [savedStocks] = useSavedStocks();
  // Live tool activity for the streaming assistant message. UI state
  // only — never part of the message text or the saved chat history.
  type ToolRun = { id: string; name: string; query: string; done: boolean };
  const [toolRuns, setToolRuns] = React.useState<ToolRun[]>([]);
  const [toolChatId, setToolChatId] = React.useState<string | null>(null);
  // "What the agent knows" — the live workspace snapshot from
  // /api/ai/knowledge, the same D1 data the agent reads. Fetched when
  // the sidebar opens; refresh from the panel.
  const [knowledge, setKnowledge] = React.useState<KnowledgeData | null>(null);
  const [knowledgeLoading, setKnowledgeLoading] = React.useState(false);
  const [knowledgeError, setKnowledgeError] = React.useState<string | null>(null);
  const [knowledgeOpen, setKnowledgeOpen] = React.useState(false);
  const loadKnowledge = React.useCallback(async () => {
    setKnowledgeLoading(true);
    setKnowledgeError(null);
    try {
      const res = await fetch("/api/ai/knowledge");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setKnowledge((await res.json()) as KnowledgeData);
    } catch {
      setKnowledgeError("Couldn't load workspace.");
    } finally {
      setKnowledgeLoading(false);
    }
  }, []);
  React.useEffect(() => {
    if (open) void loadKnowledge();
  }, [open, loadKnowledge]);
  // Inline @ autocomplete in the composer textarea.
  const [atOpen, setAtOpen] = React.useState(false);
  const [atQuery, setAtQuery] = React.useState("");
  const [atRange, setAtRange] = React.useState<{ start: number; end: number } | null>(null);
  const [atResults, setAtResults] = React.useState<Stock[]>([]);
  const [atSearching, setAtSearching] = React.useState(false);
  const [atActive, setAtActive] = React.useState(0);
  const composerRef = React.useRef<HTMLDivElement>(null);
  // Default shadcn Textarea composer (replaces the AI-kit PromptInput):
  // plain controlled value, Enter sends, Shift+Enter newline.
  const [input, setInput] = React.useState("");
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const prefsInitRef = React.useRef(false);
  const historyLoadedRef = React.useRef(false);

  // Inline @ search: debounced Yahoo search as the user types after @.
  // Empty query = saved stocks only.
  React.useEffect(() => {
    const q = atQuery.trim();
    if (!atOpen || !q) {
      setAtResults([]);
      setAtSearching(false);
      return;
    }
    setAtSearching(true);
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&limit=10`);
        const data = (await res.json().catch(() => null)) as { results?: Stock[] } | null;
        setAtResults(Array.isArray(data?.results) ? data.results : []);
      } catch {
        setAtResults([]);
      } finally {
        setAtSearching(false);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [atQuery, atOpen]);

  // Restart keyboard selection at the top when the query changes.
  React.useEffect(() => {
    setAtActive(0);
  }, [atQuery]);

  // Insert "@SYMBOL " — replacing the @word range when one is given (the
  // inline autocomplete), or at the cursor otherwise.
  const insertMention = React.useCallback((stock: { symbol: string }, range?: { start: number; end: number }) => {
    const mention = `@${stock.symbol} `;
    const ta = textareaRef.current;
    const cur = input;
    if (!ta) {
      setInput((prev) => (prev && !/\s$/.test(prev) ? `${prev} ${mention}` : `${prev}${mention}`));
      setAtOpen(false);
      return;
    }
    const start = range?.start ?? ta.selectionStart ?? cur.length;
    const end = range?.end ?? ta.selectionEnd ?? cur.length;
    const before = cur.slice(0, start);
    const after = cur.slice(end);
    const sep = range ? "" : (before.length > 0 && !/\s$/.test(before) ? " " : "");
    const next = `${before}${sep}${mention}${after}`;
    const pos = before.length + sep.length + mention.length;
    setInput(next);
    setAtOpen(false);
    requestAnimationFrame(() => {
      ta.focus();
      try {
        ta.setSelectionRange(pos, pos);
      } catch {
        // ignore
      }
    });
  }, [input]);

  // Track the @word before the cursor from the live textarea value.
  const updateAtState = React.useCallback((value: string, cursor: number) => {
    const found = findAtWord(value, cursor);
    setAtRange(found ? { start: found.start, end: found.end } : null);
    setAtQuery(found ? found.query : "");
    setAtOpen(!!found);
  }, []);

  // Saved stocks matching the @ query, then Yahoo search results below.
  const savedMatches = React.useMemo(() => {
    const q = atQuery.trim().toLowerCase();
    if (!q) return savedStocks;
    return savedStocks.filter(
      (s) => s.symbol.toLowerCase().includes(q) || s.name.toLowerCase().includes(q),
    );
  }, [savedStocks, atQuery]);

  const atItems = React.useMemo(() => {
    const seen = new Set(savedMatches.map((s) => s.symbol));
    return [...savedMatches, ...atResults.filter((s) => !seen.has(s.symbol))];
  }, [savedMatches, atResults]);

  // Apply the chosen stock to the @word under the cursor (recomputed
  // live so a moved cursor can't replace the wrong range).
  const applyAtMention = React.useCallback((stock: { symbol: string }) => {
    const ta = textareaRef.current;
    const live = ta ? findAtWord(ta.value, ta.selectionStart ?? ta.value.length) : null;
    const range = live ?? atRange;
    if (!range) return;
    insertMention(stock, range);
  }, [atRange, insertMention]);

  const { pushError } = useErrorToasts();

  const modelName = React.useMemo(() => {
    for (const g of modelGroups) {
      const found = g.items.find((m) => m.id === model);
      if (found) return found.name;
    }
    const parts = model.split("/");
    return parts[parts.length - 1] || model;
  }, [modelGroups, model]);

  const startNewChat = React.useCallback(() => {
    setActiveId(null);
    setHistoryOpen(false);
    setToolRuns([]);
    setToolChatId(null);
  }, []);

  const openChat = React.useCallback((chat: Chat) => {
    setAgentId(chat.agentId);
    setActiveId(chat.id);
    setHistoryOpen(false);
    setToolRuns([]);
    setToolChatId(null);
  }, []);

  const deleteChat = React.useCallback(
    (id: string) => {
      setChats((prev) => {
        const next = prev.filter((c) => c.id !== id);
        persistChats(next);
        return next;
      });
      if (activeId === id) setActiveId(null);
    },
    [activeId],
  );

  const switchAgent = React.useCallback(
    (id: AiAgentId) => {
      setAgentId(id);
      setToolRuns([]);
      setToolChatId(null);
      // Open that agent's most recent chat, or a fresh one.
      setChats((prev) => {
        const latest = prev.filter((c) => c.agentId === id).sort((a, b) => b.updatedAt - a.updatedAt)[0];
        setActiveId(latest ? latest.id : null);
        return prev;
      });
    },
    [],
  );

  React.useEffect(() => {
    if (attachment) {
      setOpen(true);
      // Attached news is the News Analyst's job.
      switchAgent("news");
    }
  }, [attachment]);

  React.useEffect(() => {
    if (!historyLoadedRef.current) {
      historyLoadedRef.current = true;
      setChats(parseChats(getSyncedValue(HISTORY_KEY)));
    }
  }, []);

  React.useEffect(() => {
    if (!prefsInitRef.current) {
      prefsInitRef.current = true;
      try {
        const savedEffort = getSyncedValue("ai-sidebar-effort");
        const savedAgent = getSyncedValue("ai-sidebar-agent");
        if (savedEffort && efforts.some((e) => e.id === savedEffort)) setEffort(savedEffort);
        if (savedAgent && AI_AGENTS.some((a) => a.id === savedAgent)) setAgentId(savedAgent as AiAgentId);
      } catch {
        // ignore
      }
      return;
    }
    try {
      setSyncedValue("ai-sidebar-effort", effort);
      setSyncedValue("ai-sidebar-agent", agentId);
    } catch {
      // ignore
    }
  }, [effort, agentId]);

  React.useEffect(() => {
    // D1 wins: re-apply the synced agent/effort and chat history once
    // the store loads, so choices made on another device replace this
    // device's cache.
    let cancelled = false;
    void initSyncedState().then(() => {
      if (cancelled) return;
      const savedEffort = getSyncedValue("ai-sidebar-effort");
      const savedAgent = getSyncedValue("ai-sidebar-agent");
      if (savedEffort && efforts.some((e) => e.id === savedEffort)) setEffort(savedEffort);
      if (savedAgent && AI_AGENTS.some((a) => a.id === savedAgent)) setAgentId(savedAgent as AiAgentId);
      setChats(parseChats(getSyncedValue(HISTORY_KEY)));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // When the agent changes via the header, open that agent's latest
  // chat (or a fresh one). The active chat's agent is kept in sync
  // with the header when a chat is opened from history.
  React.useEffect(() => {
    if (!activeChat) return;
    if (activeChat.agentId !== agentId) {
      setAgentId(activeChat.agentId);
    }
  }, [activeChat, agentId]);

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
        const groups = groupModels(data?.models ?? []);
        setModelGroups(groups);
        const visible = groups
          .flatMap((g) => g.items)
          .filter((m) => modelProvider(m.id) === loadAiProvider());
        if (visible.length > 0 && !visible.some((m) => m.id === model)) {
          setModel(visible[0].id);
        }
      })
      .catch((err) => {
        if (!cancelled) setModelsError(err instanceof Error ? err.message : "Failed to load models");
      })
      .finally(() => {
        if (!cancelled) setModelsLoading(false);
      });
    return () => { cancelled = true; };
  }, [open, modelGroups.length, model]);

  const stop = React.useCallback(() => {
    abortRef.current?.abort();
    // Clear the live tool activity immediately; the AbortError catch in
    // send() clears it again when the stream tears down.
    setToolRuns([]);
    setToolChatId(null);
  }, []);

  const send = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || loading) return;
    const attachmentText = attachment
      ? `\n\n[Attached news]\nTitle: ${attachment.title}\nPublisher: ${attachment.publisher || "Unknown"}\nDate: ${attachment.publishedAt ? new Date(attachment.publishedAt).toISOString() : "Unknown"}\nLink: ${attachment.link}\nPreview: ${attachment.preview || ""}`
      : "";
    const userContent = trimmed + attachmentText;
    // "@SYMBOL" mentions: tell the API exactly which stock the user
    // means, without changing the text shown in their own bubble.
    // Resolve the name from the bundled list, else from saved stocks.
    const mentioned = parseMentions(trimmed);
    const mentionCtx = mentioned
      .map((sym) => {
        const bundled = stockBySymbol(sym);
        const saved = !bundled ? savedStocks.find((s) => s.symbol.toUpperCase() === sym) : undefined;
        const name = bundled?.name ?? saved?.name;
        return name ? `Mentioned stock: ${name} (${sym}).` : `Mentioned stock: ${sym}.`;
      })
      .join("\n");
    const apiUserContent = mentionCtx ? `${mentionCtx}\n\n${userContent}` : userContent;

    // First message in a fresh chat creates the chat (title = the
    // first user message).
    let chatId = activeId;
    let baseMessages = messages;
    if (!chatId) {
      chatId = newId();
      const now = Date.now();
      const chat: Chat = {
        id: chatId,
        agentId,
        title: trimmed.slice(0, 60),
        createdAt: now,
        updatedAt: now,
        messages: [],
      };
      setChats((prev) => [chat, ...prev]);
      setActiveId(chatId);
      baseMessages = [];
    }

    const nextMessages: Msg[] = [...baseMessages, { role: "user", content: userContent }];
    // What the API receives: same history, but the new user message
    // carries the mention context. The stored bubble keeps userContent.
    const apiMessages: Msg[] = [...baseMessages, { role: "user", content: apiUserContent }];
    const withAssistant: Msg[] = [...nextMessages, { role: "assistant", content: "" }];
    setChats((prev) =>
      prev.map((c) => (c.id === chatId ? { ...c, messages: withAssistant, updatedAt: Date.now() } : c)),
    );
    onClearAttachment?.();
    setLoading(true);
    setToolRuns([]);
    setToolChatId(chatId);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const searchChoice = loadSearchProvider();
      const res = await fetch("/api/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: apiMessages,
          model,
          effort,
          agent: agentId,
          apiKey: loadApiKey() || undefined,
          kiloApiKey: loadKiloApiKey() || undefined,
          searchProviders: searchChoice === "all" ? undefined : [searchChoice],
        }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error || `Request failed (${res.status})`);
      }
      const setAssistant = (content: string) => {
        setChats((prev) =>
          prev.map((c) => {
            if (c.id !== chatId) return c;
            const copy = [...c.messages];
            const last = copy.length - 1;
            if (last >= 0 && copy[last].role === "assistant") copy[last] = { role: "assistant", content };
            else copy.push({ role: "assistant", content });
            return { ...c, messages: copy, updatedAt: Date.now() };
          }),
        );
      };

      // NDJSON event stream: {"t":"text","d":"..."} deltas append to the
      // reply; {"t":"tool"/"tool-done"} events drive the live tool
      // activity shown under the message (never part of the message text).
      let acc = "";
      const handleEventLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let ev: AiStreamEvent | null = null;
        try {
          ev = JSON.parse(trimmed) as AiStreamEvent;
        } catch {
          return;
        }
        if (!ev) return;
        if (ev.t === "text" && typeof ev.d === "string") {
          acc += ev.d;
          setAssistant(acc);
        } else if (ev.t === "tool" && typeof ev.name === "string") {
          const name = ev.name;
          const id = typeof ev.id === "string" ? ev.id : `${name}-${Date.now()}`;
          const query = typeof ev.query === "string" ? ev.query : "";
          setToolRuns((prev) => [...prev, { id, name, query, done: false }]);
        } else if (ev.t === "tool-done") {
          const id = typeof ev.id === "string" ? ev.id : undefined;
          const name = ev.name;
          setToolRuns((prev) => {
            const idx = id !== undefined
              ? prev.findIndex((r) => r.id === id)
              : prev.map((r) => r.name).lastIndexOf(name ?? "");
            if (idx < 0) return prev;
            const next = [...prev];
            next[idx] = { ...next[idx], done: true };
            return next;
          });
        } else if (ev.t === "error") {
          throw new Error(typeof ev.d === "string" && ev.d ? ev.d : "AI request failed.");
        }
      };

      if (!res.body) {
        const textResp = await res.text();
        for (const line of textResp.split("\n")) handleEventLine(line);
        if (!acc.trim()) setAssistant("No response.");
      } else {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            handleEventLine(buf.slice(0, nl));
            buf = buf.slice(nl + 1);
          }
        }
        if (buf.trim()) handleEventLine(buf);
        if (!acc.trim()) setAssistant("No response.");
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        // Stopped by the user — keep the partial reply, no error.
        setToolRuns([]);
        setToolChatId(null);
        setChats((prev) =>
          prev.map((c) => {
            if (c.id !== chatId) return c;
            const copy = [...c.messages];
            const last = copy.length - 1;
            if (last >= 0 && copy[last].role === "assistant" && !copy[last].content.trim()) {
              copy.pop();
            }
            return { ...c, messages: copy, updatedAt: Date.now() };
          }),
        );
      } else {
        const msg = err instanceof Error ? err.message : "AI request failed.";
        setChats((prev) =>
          prev.map((c) => {
            if (c.id !== chatId) return c;
            const copy = [...c.messages];
            const last = copy.length - 1;
            if (last >= 0 && copy[last].role === "assistant") copy[last] = { role: "assistant", content: `Error: ${msg}` };
            else copy.push({ role: "assistant", content: `Error: ${msg}` });
            return { ...c, messages: copy, updatedAt: Date.now() };
          }),
        );
      }
    } finally {
      setLoading(false);
      abortRef.current = null;
      // Persist the finished chat (history survives reloads and syncs).
      setChats((prev) => {
        persistChats(prev);
        return prev;
      });
    }
  };

  const handleSubmit = () => {
    if (!input.trim() || loading) return;
    setAtOpen(false);
    const text = input;
    setInput("");
    void send(text);
  };

  const copyMessage = React.useCallback(async (content: string, idx: number) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedIdx(idx);
      window.setTimeout(() => setCopiedIdx((cur) => (cur === idx ? null : cur)), 1500);
    } catch {
      pushError("Could not copy the message.");
    }
  }, [pushError]);

  // Live tool activity under the streaming assistant message, rendered
  // with the AI Elements Reasoning component: it auto-opens while a tool
  // runs and collapses to a done state after. Never part of the message.
  const runningTool = toolRuns.find((t) => !t.done);
  const toolStreaming = loading && !!runningTool;
  const showToolActivity = toolChatId === activeId && toolRuns.length > 0;
  const toolLabel = (name: string): string =>
    ({
      web_search: "web search",
      get_canvas: "your canvas",
      get_chart_state: "your chart",
      get_saved_stocks: "your saved stocks",
      get_paper_account: "your paper account",
      get_stock_quote: "live price",
      get_stock_news: "news",
      get_chart_analysis: "chart analysis",
      get_stock_financials: "financials",
      get_stock_valuation: "valuation",
      get_stock_earnings: "earnings",
      get_stock_peers: "peer comparison",
      get_sec_filings: "SEC filings",
      analyze_stock: "full analysis",
    })[name] ?? name;
  const toolActivity = showToolActivity ? (
    <Reasoning isStreaming={toolStreaming} className="mb-1">
      <ReasoningTrigger
        getThinkingMessage={() => {
          if (runningTool) {
            return (
              <Shimmer duration={1}>
                {runningTool.name === "web_search"
                  ? "Searching the web…"
                  : `Reading ${runningTool.query ? `${runningTool.query} ` : ""}${toolLabel(runningTool.name)}…`}
              </Shimmer>
            );
          }
          const names = [...new Set(toolRuns.map((t) => t.name))];
          return (
            <p>
              {names.length === 1 && names[0] === "web_search"
                ? "Searched the web"
                : `Read ${names.map(toolLabel).join(", ")}`}
            </p>
          );
        }}
      />
      <ReasoningContent>
        {toolRuns.map((t) => (t.query ? `"${t.query}"` : toolLabel(t.name))).join("\n")}
      </ReasoningContent>
    </Reasoning>
  ) : null;

  return (
    <>
      {!hideTrigger && (
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Open AI sidebar"
          onClick={() => setOpen(true)}
          className="h-7 w-7 bg-card"
        >
          <HugeIcon icon={AiChat02Icon} size={18} />
        </Button>
      )}

      {open && (
        <div className="fixed inset-0 z-[60]">
          <button
            aria-label="Close AI sidebar"
            className="absolute inset-0 bg-black/20"
            onClick={() => setOpen(false)}
          />
          <aside
            className="absolute right-0 top-0 flex h-full w-full max-w-md flex-col border-l border-border bg-background shadow-2xl"
            role="dialog"
            aria-modal="true"
            aria-label="AI assistant"
          >
            <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-2">
              {historyOpen ? (
                <>
                  <Button type="button" variant="ghost" size="icon" aria-label="Back to chat" onClick={() => setHistoryOpen(false)}>
                    <HugeIcon icon={ArrowLeft01Icon} size={18} />
                  </Button>
                  <span className="min-w-0 flex-1 px-2 text-sm font-medium">History</span>
                </>
              ) : (
                <>
                  <Select value={agentId} onValueChange={(v) => switchAgent(v as AiAgentId)}>
                    <SelectTrigger className="h-9 min-w-0 flex-1 border-0 bg-transparent px-2 text-sm font-medium shadow-none focus-visible:ring-0" aria-label="Agent">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {AI_AGENTS.map((a) => (
                        <SelectItem key={a.id} value={a.id}>
                          {a.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button type="button" variant="ghost" size="icon" aria-label="New chat" onClick={startNewChat}>
                    <HugeIcon icon={PlusSignIcon} size={18} />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" aria-label="Chat history" onClick={() => setHistoryOpen(true)}>
                    <HugeIcon icon={HistoryIcon} size={18} />
                  </Button>
                </>
              )}
              <Button type="button" variant="ghost" size="icon" aria-label="Close AI sidebar" onClick={() => setOpen(false)}>
                <HugeIcon icon={Cancel01Icon} size={18} />
              </Button>
            </div>

            {!historyOpen && (
              <div className="shrink-0 border-b border-border">
                <button
                  type="button"
                  onClick={() => setKnowledgeOpen((v) => !v)}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs"
                  aria-expanded={knowledgeOpen}
                >
                  <HugeIcon icon={AiBrain01Icon} size={14} className="shrink-0 text-muted-foreground" />
                  <span className="shrink-0 font-medium">What the agent knows</span>
                  {knowledgeLoading ? (
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">Loading…</span>
                  ) : knowledgeError ? (
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">{knowledgeError}</span>
                  ) : knowledge ? (
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">
                      Canvas {knowledge.canvas.length} · Saved {knowledge.saved.length} · Paper {formatInr(knowledge.paper.cashInr)}
                    </span>
                  ) : (
                    <span className="min-w-0 flex-1" />
                  )}
                  <HugeIcon
                    icon={ChevronDownIcon}
                    size={14}
                    className={cn("shrink-0 text-muted-foreground transition-transform", knowledgeOpen && "rotate-180")}
                  />
                </button>
                {knowledgeOpen && knowledge && (
                  <div className="max-h-64 space-y-3 overflow-y-auto px-3 pb-3 text-xs">
                    <div>
                      <div className="mb-1 flex items-center justify-between">
                        <span className="font-medium text-muted-foreground">Canvas</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="Refresh workspace"
                          className="h-6 w-6"
                          onClick={() => void loadKnowledge()}
                        >
                          <HugeIcon icon={RefreshIcon} size={14} />
                        </Button>
                      </div>
                      {knowledge.canvas.length === 0 ? (
                        <p className="text-muted-foreground">Canvas is empty — add a stock from search.</p>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {knowledge.canvas.map((s) => (
                            <span key={s.symbol} className="inline-flex items-center gap-1 rounded-md bg-accent px-1.5 py-0.5 font-mono">
                              {s.symbol}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <div>
                      <span className="font-medium text-muted-foreground">Chart — </span>
                      <span>
                        {knowledge.chart.symbol} · {knowledge.chart.timeframe} · {knowledge.chart.view} view
                      </span>
                    </div>
                    <div>
                      <span className="font-medium text-muted-foreground">Saved stocks — </span>
                      {knowledge.saved.length === 0 ? (
                        <span className="text-muted-foreground">none yet.</span>
                      ) : (
                        <span className="font-mono">{knowledge.saved.map((s) => s.symbol).join(", ")}</span>
                      )}
                    </div>
                    <div>
                      <span className="font-medium text-muted-foreground">Paper trading — </span>
                      <span>
                        Cash {formatInr(knowledge.paper.cashInr)} · Deposited {formatInr(knowledge.paper.depositedInr)}
                      </span>
                      {knowledge.paper.holdings.length === 0 ? (
                        <p className="mt-0.5 text-muted-foreground">No holdings — all cash.</p>
                      ) : (
                        <div className="mt-1 space-y-0.5">
                          {knowledge.paper.holdings.map((h) => (
                            <div key={h.symbol} className="flex justify-between gap-2">
                              <span className="font-mono">
                                {h.symbol} × {h.qty}
                              </span>
                              <span className="text-muted-foreground">@ {formatInr(h.avgPriceInr)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      {knowledge.paper.trades.length > 0 && (
                        <div className="mt-1 space-y-0.5 text-muted-foreground">
                          {knowledge.paper.trades.slice(0, 3).map((t, i) => (
                            <div key={i}>
                              {t.side} {t.qty} {t.symbol} @ {formatInr(t.priceInr)}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {historyOpen ? (
              <ScrollArea className="min-h-0 flex-1">
                <div className="space-y-1 px-3 py-3">
                  {chats.length === 0 ? (
                    <p className="px-2 py-6 text-center text-sm text-muted-foreground">No chats yet.</p>
                  ) : (
                    chats.map((chat) => (
                      <div
                        key={chat.id}
                        className="group flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-accent"
                      >
                        <button
                          type="button"
                          className="min-w-0 flex-1 text-left"
                          onClick={() => openChat(chat)}
                        >
                          <div className="truncate text-sm font-medium">{chat.title}</div>
                          <div className="truncate text-xs text-muted-foreground">
                            {getAgent(chat.agentId).name} · {formatChatDate(chat.updatedAt)}
                          </div>
                        </button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="Delete chat"
                          className="h-7 w-7 shrink-0 opacity-60 hover:opacity-100"
                          onClick={() => deleteChat(chat.id)}
                        >
                          <HugeIcon icon={Delete02Icon} size={16} />
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              </ScrollArea>
            ) : (
              <>
                <Conversation className="min-h-0 flex-1">
                  <ConversationContent className="px-4 py-4">
                    {messages.length === 0 && !loading ? (
                      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
                        <HugeIcon icon={AiChat02Icon} size={28} className="text-muted-foreground" />
                        <p className="text-sm font-medium">{agent.name}</p>
                        <p className="text-sm text-muted-foreground">{agent.placeholder}</p>
                      </div>
                    ) : (
                      messages.map((m, i) => {
                        if (loading && i === messages.length - 1 && m.role === "assistant" && !m.content) return null;
                        if (m.role === "user") {
                          return (
                            <Message key={i} from="user">
                              <MessageContent>{m.content}</MessageContent>
                            </Message>
                          );
                        }
                        return (
                          <Message key={i} from="assistant">
                            <MessageContent>
                              <MessageResponse>{m.content}</MessageResponse>
                            </MessageContent>
                            {i === messages.length - 1 && toolActivity}
                            {m.content && (
                              <MessageActions className="justify-end">
                                <MessageAction
                                  tooltip="Copy"
                                  label="Copy message"
                                  onClick={() => void copyMessage(m.content, i)}
                                >
                                  <HugeIcon icon={copiedIdx === i ? Tick01Icon : Copy01Icon} size={14} />
                                </MessageAction>
                              </MessageActions>
                            )}
                          </Message>
                        );
                      })
                    )}
                    {loading && messages[messages.length - 1]?.role === "assistant" && !messages[messages.length - 1]?.content && (
                      <Message from="assistant">
                        <MessageContent>
                          <p className="animate-pulse text-sm text-muted-foreground">Thinking...</p>
                        </MessageContent>
                        {toolActivity}
                      </Message>
                    )}
                  </ConversationContent>
                  <ConversationScrollButton />
                </Conversation>

                <div className="shrink-0 p-3" ref={composerRef}>
                  <div className="relative w-full rounded-xl border border-input bg-background shadow-sm focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
                    {/* Inline @ autocomplete, above the composer. Saved
                        stocks first, then keyword search results below. */}
                    {atOpen && (
                      <div className="absolute bottom-full left-0 right-0 z-20 mb-2 overflow-hidden rounded-xl border border-border bg-popover shadow-lg">
                        <div className="max-h-64 overflow-y-auto p-1">
                          {atItems.length === 0 ? (
                            <div className="px-2 py-3 text-center text-xs text-muted-foreground">
                              {atSearching ? "Searching…" : atQuery.trim() ? "No stocks found." : "No saved stocks yet — type to search."}
                            </div>
                          ) : (
                            atItems.map((s, idx) => (
                              <button
                                key={s.symbol}
                                type="button"
                                onMouseDown={(e) => {
                                  // Apply on mousedown so the textarea
                                  // never loses focus to the popup.
                                  e.preventDefault();
                                  applyAtMention(s);
                                }}
                                onMouseEnter={() => setAtActive(idx)}
                                className={cn(
                                  "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left",
                                  idx === atActive && "bg-accent",
                                )}
                              >
                                <StockLogo symbol={s.symbol} name={s.name} domain={s.domain} size={20} />
                                <span className="min-w-0 flex-1 truncate text-sm">{s.name}</span>
                                <span className="shrink-0 font-mono text-[14.3px] text-muted-foreground">{s.symbol}</span>
                              </button>
                            ))
                          )}
                        </div>
                        {atSearching && atItems.length > 0 && (
                          <div className="border-t border-border px-2 py-1.5 text-center text-[14.3px] text-muted-foreground">
                            Searching…
                          </div>
                        )}
                      </div>
                    )}
                    {attachment && (
                      <div className="flex items-start gap-2 border-b border-border px-3 py-2">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium text-foreground">{attachment.title}</div>
                          <div className="truncate text-[14.3px] text-muted-foreground">
                            {[attachment.publisher, attachment.publishedAt ? new Date(attachment.publishedAt).toLocaleDateString() : null].filter(Boolean).join(" · ")}
                          </div>
                        </div>
                        <button
                          type="button"
                          aria-label="Remove attached news"
                          className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                          onClick={() => onClearAttachment?.()}
                        >
                          <HugeIcon icon={Cancel01Icon} size={14} />
                        </button>
                      </div>
                    )}
                    <Textarea
                      ref={textareaRef}
                      name="message"
                      value={input}
                      onChange={(e) => {
                        setInput(e.target.value);
                        updateAtState(e.target.value, e.target.selectionStart ?? e.target.value.length);
                      }}
                      onSelect={(e) => {
                        const ta = e.currentTarget;
                        updateAtState(ta.value, ta.selectionStart ?? ta.value.length);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          if (atOpen && atItems.length > 0) {
                            e.preventDefault();
                            applyAtMention(atItems[Math.min(atActive, atItems.length - 1)]);
                            return;
                          }
                          e.preventDefault();
                          handleSubmit();
                        } else if (e.key === "ArrowDown" && atOpen && atItems.length > 0) {
                          e.preventDefault();
                          setAtActive((a) => Math.min(a + 1, atItems.length - 1));
                        } else if (e.key === "ArrowUp" && atOpen && atItems.length > 0) {
                          e.preventDefault();
                          setAtActive((a) => Math.max(a - 1, 0));
                        } else if (e.key === "Escape" && atOpen) {
                          e.preventDefault();
                          setAtOpen(false);
                        }
                      }}
                      onBlur={() => setAtOpen(false)}
                      placeholder={agent.placeholder}
                      className="max-h-40 min-h-[57.2px] resize-none border-0 bg-transparent px-4 py-3 text-sm shadow-none placeholder:text-muted-foreground focus-visible:ring-0"
                    />
                    <div className="flex items-center gap-1 px-2 pb-2">
                        <ModelSelector open={modelPickerOpen} onOpenChange={setModelPickerOpen}>
                          <ModelSelectorTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label="Choose model"
                              title={model}
                              className={cn("h-8 min-w-0 max-w-[182px] shrink px-2 text-xs font-normal sm:max-w-[260px]", modelPickerOpen && "bg-accent")}
                            >
                              <span className="min-w-0 overflow-hidden whitespace-nowrap [mask-image:linear-gradient(to_right,black_70%,transparent_100%)]">{modelName}</span>
                              <HugeIcon icon={ChevronDownIcon} size={14} className="shrink-0 text-muted-foreground" />
                            </Button>
                          </ModelSelectorTrigger>
                          <ModelSelectorContent>
                            <ModelSelectorInput placeholder="Search models..." />
                            <ModelSelectorList>
                              <ModelSelectorEmpty>
                                {modelsLoading ? "Loading models..." : modelsError ? "Failed to load models" : "No models found."}
                              </ModelSelectorEmpty>
                              {visibleGroups.map((g) => (
                                <ModelSelectorGroup key={g.name} heading={g.name}>
                                  {g.items.map((item) => (
                                    <ModelSelectorItem
                                      key={item.id}
                                      value={`${item.name} ${item.id}`}
                                      onSelect={() => {
                                        setModel(item.id);
                                        setModelPickerOpen(false);
                                      }}
                                    >
                                      {item.id === model ? (
                                        <HugeIcon icon={Tick01Icon} size={14} className="shrink-0 text-primary" />
                                      ) : (
                                        <span className="w-3.5 shrink-0" />
                                      )}
                                      <div className="flex min-w-0 flex-1 flex-col items-start">
                                        <ModelSelectorName>{item.name}</ModelSelectorName>
                                        <span className="truncate text-xs text-muted-foreground">
                                          {item.contextLength
                                            ? `${item.id} · ${Math.round(item.contextLength / 1000)}K context`
                                            : item.id}
                                        </span>
                                      </div>
                                    </ModelSelectorItem>
                                  ))}
                                </ModelSelectorGroup>
                              ))}
                            </ModelSelectorList>
                          </ModelSelectorContent>
                        </ModelSelector>
                        <Select value={effort} onValueChange={setEffort}>
                          <SelectTrigger className="h-8 w-auto gap-1 border-0 bg-transparent px-2 text-xs shadow-none focus-visible:ring-0" aria-label="Thinking effort">
                            <HugeIcon icon={AiBrain01Icon} size={14} className="shrink-0 text-muted-foreground" />
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {efforts.map((e) => (
                              <SelectItem key={e.id} value={e.id}>
                                {e.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      <div className="ml-auto">
                        {loading ? (
                          <Button
                            type="button"
                            size="icon"
                            aria-label="Stop"
                            onClick={stop}
                            className="h-8 w-8 rounded-full"
                          >
                            <HugeIcon icon={StopIcon} size={16} className="[&_path]:fill-current [&_path]:stroke-none" />
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="icon"
                            aria-label="Send"
                            onClick={handleSubmit}
                            disabled={!input.trim()}
                            className="h-8 w-8 rounded-full"
                          >
                            <HugeIcon icon={ArrowUp02Icon} size={16} />
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}
          </aside>
        </div>
      )}
    </>
  );
}
