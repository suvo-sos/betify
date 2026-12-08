"use client";

import * as React from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type ToolUIPart, type UIMessage } from "ai";
import {
  AiBrain01Icon,
  AiChat02Icon,
  ArrowLeft01Icon,
  Cancel01Icon,
  Copy01Icon,
  Delete02Icon,
  HistoryIcon,
  PlusSignIcon,
  StopIcon,
  Tick01Icon,
} from "@hugeicons/core-free-icons";
import { ArrowUpIcon, ChevronDownIcon, FileTextIcon, XIcon } from "lucide-react";
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentMedia,
  AttachmentTitle,
} from "@/components/ui/attachment";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { AiPredictionWarning, Message, MessageAction, MessageActions, MessageContent, MessageResponse } from "@/components/ai/message";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai/reasoning";
import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput } from "@/components/ai/tool";
import { AI_AGENTS, getAgent, type AiAgentId } from "@/lib/ai-agents";
import { getSyncedValue, initSyncedState, setSyncedValue } from "@/lib/app-state";
import { useErrorToasts } from "@/components/error-toasts";
import { HugeIcon } from "./huge-icon";

type Msg = { role: "user" | "assistant"; content: string };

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

function textFromMessage(message: UIMessage): string {
  if (!Array.isArray(message.parts)) return "";
  return message.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text" && typeof (p as { text?: unknown }).text === "string")
    .map((p) => p.text)
    .join("");
}

function hasVisibleParts(message: UIMessage): boolean {
  if (!Array.isArray(message.parts)) return false;
  return message.parts.some((part) => {
    if (part.type === "text") return part.text.trim().length > 0;
    if (part.type === "reasoning") return part.text.trim().length > 0;
    return part.type.startsWith("tool-");
  });
}

type WebSearchOutputView = {
  query?: string;
  note?: string;
  results?: Array<{
    title?: string;
    url?: string;
    snippet?: string;
    source?: string;
    publishedAt?: string | null;
  }>;
};

// One tool card per web_search call, rendered with the AI Elements Tool
// family. The model decides when to search; the card shows the query and
// the sources it found while the answer streams below.
function WebSearchTool({ part }: { part: ToolUIPart }) {
  const input = (part.input ?? {}) as { query?: string };
  const output =
    part.state === "output-available"
      ? ((part.output ?? null) as WebSearchOutputView | null)
      : null;
  const errorText = part.state === "output-error" ? part.errorText : undefined;
  const results = Array.isArray(output?.results) ? output.results : [];

  return (
    <Tool defaultOpen={part.state === "output-available"}>
      <ToolHeader
        type={part.type}
        state={part.state}
        title={input.query ? `Web search: ${input.query}` : "Web search"}
      />
      <ToolContent>
        <ToolInput input={part.input} />
        {part.state === "output-available" ? (
          <ToolOutput
            errorText={errorText}
            output={
              results.length > 0 ? (
                <ul className="flex flex-col gap-2.5 p-3">
                  {results.map((r, i) => (
                    <li key={`${r.url ?? "source"}-${i}`} className="flex flex-col gap-0.5">
                      <a
                        href={r.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-sm font-medium text-foreground underline underline-offset-2 hover:text-primary"
                      >
                        {r.title || r.url}
                      </a>
                      {r.snippet ? (
                        <span className="line-clamp-2 text-xs text-muted-foreground">
                          {r.snippet}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="p-3 text-xs text-muted-foreground">
                  {output?.note ?? "No results found."}
                </p>
              )
            }
          />
        ) : null}
      </ToolContent>
    </Tool>
  );
}

function toUiMessages(messages: Msg[]): UIMessage[] {
  return messages.map((m, i) => ({
    id: `m-${i}-${m.role}`,
    role: m.role,
    parts: [{ type: "text" as const, text: m.content }],
  }));
}

function toStoredMessages(messages: UIMessage[]): Msg[] {
  return messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({ role: m.role as "user" | "assistant", content: textFromMessage(m) }))
    .filter((m) => m.content.length > 0);
}

export type AiAttachment = { title: string; link: string; publisher?: string; publishedAt?: number | null; preview?: string };

export function AiSidebar({
  attachment,
  onClearAttachment,
  open: controlledOpen,
  onOpenChange,
  hideTrigger,
  inline,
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
  // Render the chat as normal page content (a view inside the app shell)
  // instead of the fixed slide-over panel.
  inline?: boolean;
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
  const agent = getAgent(agentId);
  const [copiedIdx, setCopiedIdx] = React.useState<number | null>(null);
  const [effort, setEffort] = React.useState(efforts[1].id);
  const currentEffort = efforts.find((e) => e.id === effort) ?? efforts[1];
  // shadcn InputGroup composer with an Attachment for the news chip,
  // an Effort dropdown and a round send/stop button. Enter sends,
  // Shift+Enter inserts a newline.
  const [input, setInput] = React.useState("");
  const prefsInitRef = React.useRef(false);
  const historyLoadedRef = React.useRef(false);
  const bottomRef = React.useRef<HTMLDivElement | null>(null);
  const activeIdRef = React.useRef<string | null>(null);

  const { pushError } = useErrorToasts();

  const agentRef = React.useRef(agentId);
  const effortRef = React.useRef(effort);
  React.useEffect(() => { agentRef.current = agentId; }, [agentId]);
  React.useEffect(() => { effortRef.current = effort; }, [effort]);
  React.useEffect(() => { activeIdRef.current = activeId; }, [activeId]);

  const transport = React.useMemo(
    () => new DefaultChatTransport({ api: "/api/ai" }),
    [],
  );

  const { messages, setMessages, sendMessage, stop, status } = useChat({
    transport,
    onError: (err) => {
      pushError(err.message || "AI request failed.");
    },
  });

  const loading = status === "submitted" || status === "streaming";

  // Follow the growing reply: run on every message update (each token),
  // not just when a message is added/removed, so streamed text stays in
  // view while it arrives.
  React.useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages, loading]);

  // Persist the active chat whenever messages change.
  React.useEffect(() => {
    const chatId = activeIdRef.current;
    if (!chatId) return;
    const stored = toStoredMessages(messages);
    setChats((prev) => {
      const next = prev.map((c) =>
        c.id === chatId ? { ...c, messages: stored, updatedAt: Date.now() } : c,
      );
      persistChats(next);
      return next;
    });
  }, [messages]);

  const startNewChat = React.useCallback(() => {
    setActiveId(null);
    activeIdRef.current = null;
    setMessages([]);
    setHistoryOpen(false);
  }, [setMessages]);

  const openChat = React.useCallback((chat: Chat) => {
    setAgentId(chat.agentId);
    setActiveId(chat.id);
    activeIdRef.current = chat.id;
    setMessages(toUiMessages(chat.messages));
    setHistoryOpen(false);
  }, [setMessages]);

  const deleteChat = React.useCallback(
    (id: string) => {
      setChats((prev) => {
        const next = prev.filter((c) => c.id !== id);
        persistChats(next);
        return next;
      });
      if (activeId === id) {
        setActiveId(null);
        activeIdRef.current = null;
        setMessages([]);
      }
    },
    [activeId, setMessages],
  );

  const switchAgent = React.useCallback(
    (id: AiAgentId) => {
      setAgentId(id);
      setChats((prev) => {
        const latest = prev.filter((c) => c.agentId === id).sort((a, b) => b.updatedAt - a.updatedAt)[0];
        if (latest) {
          setActiveId(latest.id);
          activeIdRef.current = latest.id;
          setMessages(toUiMessages(latest.messages));
        } else {
          setActiveId(null);
          activeIdRef.current = null;
          setMessages([]);
        }
        return prev;
      });
    },
    [setMessages],
  );

  React.useEffect(() => {
    if (attachment) {
      setOpen(true);
      // Attached news is the Market Researcher's job.
      switchAgent("researcher");
    }
  }, [attachment, setOpen, switchAgent]);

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
      const loaded = parseChats(getSyncedValue(HISTORY_KEY));
      setChats(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSubmit = () => {
    const trimmed = input.trim();
    if (!trimmed || loading) return;
    const attachmentText = attachment
      ? `\n\n[Attached news]\nTitle: ${attachment.title}\nPublisher: ${attachment.publisher || "Unknown"}\nDate: ${attachment.publishedAt ? new Date(attachment.publishedAt).toISOString() : "Unknown"}\nLink: ${attachment.link}\nPreview: ${attachment.preview || ""}`
      : "";
    const userContent = trimmed + attachmentText;

    let chatId = activeIdRef.current;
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
      activeIdRef.current = chatId;
    }

    setInput("");
    onClearAttachment?.();
    void sendMessage({ text: userContent }, { body: { agent: agentRef.current, effort: effortRef.current } });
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

  const panel = (
    <div className="flex h-full min-h-0 flex-col gap-2 p-2 sm:gap-3 sm:p-3">
      {/* Header — agent picker, new chat, history */}
      <Card className="shrink-0 gap-0 border-0 bg-transparent py-0 shadow-none">
        <CardContent className="flex items-center gap-2 p-2">
          {historyOpen ? (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Back to chat"
                onClick={() => setHistoryOpen(false)}
              >
                <HugeIcon icon={ArrowLeft01Icon} size={16} />
              </Button>
              <span className="min-w-0 flex-1 px-1 text-sm font-semibold">
                Chat history
              </span>
              <Badge variant="secondary" className="shrink-0 tabular-nums">
                {chats.length}
              </Badge>
            </>
          ) : (
            <>
              <div className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg">
                <img src="/betify-mark-blue.svg" alt="Betify" className="size-7" />
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <Select
                  value={agentId}
                  onValueChange={(v) => switchAgent(v as AiAgentId)}
                >
                  <SelectTrigger
                    size="sm"
                    className="data-[size=sm]:h-6 w-full min-w-0 gap-1 border-0 bg-transparent px-0 py-0 text-sm font-semibold shadow-none focus-visible:ring-0 [&>svg]:size-3.5"
                    aria-label="Agent"
                  >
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
                <p className="text-muted-foreground truncate text-xs">
                  {agent.description}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label="New chat"
                title="New chat"
                onClick={startNewChat}
              >
                <HugeIcon icon={PlusSignIcon} size={15} />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label="Chat history"
                title="Chat history"
                onClick={() => setHistoryOpen(true)}
              >
                <HugeIcon icon={HistoryIcon} size={15} />
              </Button>
            </>
          )}
          {!inline ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Close AI sidebar"
              onClick={() => setOpen(false)}
            >
              <HugeIcon icon={Cancel01Icon} size={16} />
            </Button>
          ) : null}
        </CardContent>
      </Card>

      {historyOpen ? (
        <Card className="min-h-0 flex-1 gap-0 overflow-hidden border-0 bg-transparent py-0 shadow-none">
          {chats.length === 0 ? (
            <div className="text-muted-foreground flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm">
              <HugeIcon icon={HistoryIcon} size={22} />
              No chats yet.
            </div>
          ) : (
            <ScrollArea className="h-full">
              <ul className="divide-border flex flex-col divide-y">
                {chats.map((chat) => (
                  <li
                    key={chat.id}
                    className="flex items-center gap-1 pr-1.5 pl-3"
                  >
                    <button
                      type="button"
                      className="min-w-0 flex-1 py-2.5 text-left"
                      onClick={() => openChat(chat)}
                    >
                      <p className="truncate text-sm font-medium">
                        {chat.title}
                      </p>
                      <p className="text-muted-foreground truncate text-xs">
                        {getAgent(chat.agentId).name} ·{" "}
                        {formatChatDate(chat.updatedAt)}
                      </p>
                    </button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Delete chat"
                      onClick={() => deleteChat(chat.id)}
                    >
                      <HugeIcon icon={Delete02Icon} size={15} />
                    </Button>
                  </li>
                ))}
              </ul>
            </ScrollArea>
          )}
        </Card>
      ) : (
        <>
          <Card className="min-h-0 flex-1 gap-0 overflow-hidden border-0 bg-transparent py-0 shadow-none">
            <ScrollArea className="h-full min-h-0 flex-1">
              <div className="flex flex-col gap-5 px-4 py-4">
                {messages.map((m, i) => {
                  const content = textFromMessage(m);
                  if (m.role === "user") {
                    return (
                      <Message key={m.id} from="user">
                        <MessageContent>{content}</MessageContent>
                      </Message>
                    );
                  }
                  return (
                    <Message key={m.id} from="assistant">
                      <MessageContent>
                        {m.parts.map((part, pi) => {
                          if (part.type === "text") {
                            if (!part.text.trim()) return null;
                            return (
                              <MessageResponse key={`${m.id}-text-${pi}`}>
                                {part.text}
                              </MessageResponse>
                            );
                          }
                          if (part.type === "reasoning") {
                            if (!part.text.trim()) return null;
                            return (
                              <Reasoning
                                key={`${m.id}-reasoning-${pi}`}
                                isStreaming={part.state === "streaming"}
                              >
                                <ReasoningTrigger />
                                <ReasoningContent>{part.text}</ReasoningContent>
                              </Reasoning>
                            );
                          }
                          if (part.type === "tool-web_search") {
                            return (
                              <WebSearchTool
                                key={part.toolCallId}
                                part={part}
                              />
                            );
                          }
                          return null;
                        })}
                      </MessageContent>
                      {content && (
                        <MessageActions className="justify-between">
                          {content.startsWith("Error:") || content === "No response." ? (
                            <span />
                          ) : (
                            <AiPredictionWarning />
                          )}
                          <MessageAction
                            tooltip="Copy"
                            label="Copy message"
                            onClick={() => void copyMessage(content, i)}
                          >
                            <HugeIcon
                              icon={copiedIdx === i ? Tick01Icon : Copy01Icon}
                              size={14}
                            />
                          </MessageAction>
                        </MessageActions>
                      )}
                    </Message>
                  );
                })}
                {loading &&
                  (!messages[messages.length - 1] ||
                    messages[messages.length - 1].role !== "assistant" ||
                    !hasVisibleParts(messages[messages.length - 1])) && (
                    <Message from="assistant">
                      <MessageContent>
                        <p className="text-muted-foreground flex items-center gap-2 text-sm">
                          <Spinner />
                          Thinking…
                        </p>
                      </MessageContent>
                    </Message>
                  )}
                <div ref={bottomRef} />
              </div>
            </ScrollArea>
          </Card>

          {/* Composer */}
          <form
            className="shrink-0"
            onSubmit={(e) => {
              e.preventDefault();
              handleSubmit();
            }}
          >
            <InputGroup className="rounded-2xl bg-sidebar-accent has-[[data-slot=input-group-control]:focus-visible]:border-input has-[[data-slot=input-group-control]:focus-visible]:ring-0">
              {attachment && (
                <InputGroupAddon align="block-start">
                  <Attachment size="sm" className="max-w-full">
                    <AttachmentMedia>
                      <FileTextIcon />
                    </AttachmentMedia>
                    <AttachmentContent>
                      <AttachmentTitle>{attachment.title}</AttachmentTitle>
                      <AttachmentDescription>
                        {[
                          attachment.publisher,
                          attachment.publishedAt
                            ? new Date(attachment.publishedAt).toLocaleDateString()
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </AttachmentDescription>
                    </AttachmentContent>
                    <AttachmentActions>
                      <AttachmentAction
                        aria-label="Remove attached news"
                        onClick={() => onClearAttachment?.()}
                      >
                        <XIcon />
                      </AttachmentAction>
                    </AttachmentActions>
                  </Attachment>
                </InputGroupAddon>
              )}

              <InputGroupTextarea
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
                className="max-h-40 min-h-[57.2px] p-3 text-sm"
              />

              <InputGroupAddon align="block-end">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <InputGroupButton
                      size="sm"
                      variant="outline"
                      className="rounded-full"
                      aria-label={`Effort: ${currentEffort.name}`}
                    >
                      <HugeIcon
                        icon={AiBrain01Icon}
                        size={13}
                        className="text-muted-foreground"
                      />
                      <span className="text-muted-foreground">Effort</span>
                      {currentEffort.name}
                      <ChevronDownIcon />
                    </InputGroupButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-36">
                    <DropdownMenuGroup>
                      <DropdownMenuLabel>Effort</DropdownMenuLabel>
                      <DropdownMenuRadioGroup
                        value={effort}
                        onValueChange={setEffort}
                      >
                        {efforts.map((e) => (
                          <DropdownMenuRadioItem key={e.id} value={e.id}>
                            {e.name}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>

                <div className="ml-auto">
                  {loading ? (
                    <InputGroupButton
                      type="button"
                      size="icon-sm"
                      variant="default"
                      className="rounded-full"
                      aria-label="Stop"
                      onClick={stop}
                    >
                      <HugeIcon
                        icon={StopIcon}
                        size={14}
                        className="[&_path]:fill-current [&_path]:stroke-none"
                      />
                    </InputGroupButton>
                  ) : (
                    <InputGroupButton
                      type="submit"
                      size="icon-sm"
                      variant="default"
                      className="rounded-full"
                      aria-label="Send"
                      disabled={!input.trim()}
                    >
                      <ArrowUpIcon />
                    </InputGroupButton>
                  )}
                </div>
              </InputGroupAddon>
            </InputGroup>
          </form>
        </>
      )}
    </div>
  );

  if (inline) {
    return (
      <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
        <div className="mx-auto flex h-full w-full max-w-3xl flex-col">
          {panel}
        </div>
      </div>
    );
  }

  return (
    <>
      {!hideTrigger && (
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Open Betify Predict God"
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
            aria-label="Betify Predict God"
          >
            {panel}
          </aside>
        </div>
      )}
    </>
  );
}
