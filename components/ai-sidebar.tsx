"use client";

import * as React from "react";
import {
  AiBrain01Icon,
  AiChat02Icon,
  ArrowLeft01Icon,
  ArrowUp02Icon,
  Cancel01Icon,
  Copy01Icon,
  Delete02Icon,
  HistoryIcon,
  PlusSignIcon,
  StopIcon,
  Tick01Icon,
} from "@hugeicons/core-free-icons";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai/conversation";
import { AiPredictionWarning, Message, MessageAction, MessageActions, MessageContent, MessageResponse } from "@/components/ai/message";
import { AI_AGENTS, getAgent, type AiAgentId } from "@/lib/ai-agents";
import { getSyncedValue, initSyncedState, setSyncedValue } from "@/lib/app-state";
import { useErrorToasts } from "@/components/error-toasts";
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
  const [agentId, setAgentId] = React.useState<AiAgentId>("analyst");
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
  const [effort, setEffort] = React.useState(efforts[1].id);
  // Default shadcn Textarea composer (replaces the AI-kit PromptInput):
  // plain controlled value, Enter sends, Shift+Enter newline.
  const [input, setInput] = React.useState("");
  const prefsInitRef = React.useRef(false);
  const historyLoadedRef = React.useRef(false);

  const { pushError } = useErrorToasts();

  const startNewChat = React.useCallback(() => {
    setActiveId(null);
    setHistoryOpen(false);
  }, []);

  const openChat = React.useCallback((chat: Chat) => {
    setAgentId(chat.agentId);
    setActiveId(chat.id);
    setHistoryOpen(false);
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
      // Attached news is the Market Researcher's job.
      switchAgent("researcher");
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

  const stop = React.useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const send = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || loading) return;
    const attachmentText = attachment
      ? `\n\n[Attached news]\nTitle: ${attachment.title}\nPublisher: ${attachment.publisher || "Unknown"}\nDate: ${attachment.publishedAt ? new Date(attachment.publishedAt).toISOString() : "Unknown"}\nLink: ${attachment.link}\nPreview: ${attachment.preview || ""}`
      : "";
    const userContent = trimmed + attachmentText;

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
    const apiMessages: Msg[] = nextMessages;
    const withAssistant: Msg[] = [...nextMessages, { role: "assistant", content: "" }];
    setChats((prev) =>
      prev.map((c) => (c.id === chatId ? { ...c, messages: withAssistant, updatedAt: Date.now() } : c)),
    );
    onClearAttachment?.();
    setLoading(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const res = await fetch("/api/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: apiMessages,
          effort,
          agent: agentId,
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
      // reply; {"t":"error"} reports a failed generation.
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
                        <p className="text-sm text-muted-foreground">{agent.description}</p>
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
                            {/* Warning label at the end of every AI reply
                                (never on the user's own messages, and not
                                on error / empty replies). It is UI only —
                                not part of the message text. */}
                            {m.content && !m.content.startsWith("Error:") && m.content !== "No response." && (
                              <AiPredictionWarning />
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
                      </Message>
                    )}
                  </ConversationContent>
                  <ConversationScrollButton />
                </Conversation>

                <div className="shrink-0 p-3">
                  <div className="relative w-full rounded-xl border border-input bg-background shadow-sm focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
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
                      name="message"
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          handleSubmit();
                        }
                      }}
                      placeholder={agent.placeholder}
                      className="max-h-40 min-h-[57.2px] resize-none border-0 bg-transparent px-4 py-3 text-sm shadow-none placeholder:text-muted-foreground focus-visible:ring-0"
                    />
                    <div className="flex items-center gap-1 px-2 pb-2">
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
