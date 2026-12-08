"use client";

import * as React from "react";
import {
  BotIcon,
  CheckCircle2Icon,
  ClockIcon,
  CoinsIcon,
  FileTextIcon,
  GlobeIcon,
  LoaderCircleIcon,
  SearchIcon,
  SparklesIcon,
  XCircleIcon,
} from "lucide-react";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import type { ResolverStep } from "@/lib/resolver";
import { VERIFY_CHECKS } from "@/lib/verify-checks";
import { cn } from "@/lib/utils";

/**
 * VerifyRun — the Verify agent's run, built from the shadcn/ui AI
 * Elements patterns rather than a bespoke card.
 *
 *   Research  → Chain of Thought: one summary line ("Researched in 3
 *               steps") that expands into the searches, page reads and
 *               the agent's own reasoning, open while the run is live.
 *   Checks    → Plan: the five checks are known up front, so they read
 *               as done / failed once the agent answers them. Hidden
 *               until then, so a fresh dialog is not an empty 0/5 list.
 *   Verdict   → one tinted line under the checks.
 *
 * All of it is `Trace`, the primitive shadcn uses for every agent step,
 * so the run matches Chat, Tool and the rest of the app.
 */
export function VerifyRun({
  steps,
  running,
}: {
  steps: ResolverStep[];
  running?: boolean;
}) {
  const research = React.useMemo(() => pairResearch(steps), [steps]);
  const reported = steps.filter((s) => s.kind === "check");
  const verdict = [...steps].reverse().find((s) => s.kind === "verdict");

  const lookups = research.filter((r) => r.type === "tool").length;
  const passedCount = reported.filter((s) => s.passed).length;

  const positive = Boolean(verdict?.text.startsWith("Approved"));
  const negative = Boolean(
    verdict?.text.startsWith("Rejected") ||
      verdict?.text.startsWith("Could not check"),
  );

  return (
    <div className="flex w-full min-w-0 flex-col gap-3 text-sm">
      <div className="flex min-w-0 items-center gap-2">
        <TraceIcon className="text-muted-foreground">
          <BotIcon className="size-3.5" />
        </TraceIcon>
        <span className="text-[13px] font-medium text-foreground">
          Verify agent
        </span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {running
            ? "Researching, then answering the five checks."
            : lookups > 0
              ? `${lookups} ${lookups === 1 ? "lookup" : "lookups"} · ${passedCount}/${VERIFY_CHECKS.length} checks passed`
              : reported.length > 0
                ? `${passedCount}/${VERIFY_CHECKS.length} checks passed`
                : "Five checks before this market can be listed."}
        </span>
        {running ? (
          <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
        ) : null}
      </div>

      {research.length > 0 ? (
        <Research items={research} running={running} />
      ) : null}

      {reported.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Checks
            </span>
            <TraceDescription className="text-[11px]">
              {passedCount} of {VERIFY_CHECKS.length} passed
            </TraceDescription>
          </div>
          <Trace className="gap-2">
            {reported.map((step) => (
              <CheckRow key={step.text} step={step} />
            ))}
          </Trace>
        </section>
      ) : running && research.length === 0 ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <LoaderCircleIcon className="size-3.5 animate-spin" />
          Working through the five checks…
        </p>
      ) : null}

      {verdict ? (
        <div
          className={cn(
            "flex items-start gap-2 rounded-md border px-2.5 py-2 text-xs leading-snug font-medium",
            positive
              ? "border-emerald-500/25 bg-emerald-500/5 text-emerald-700 dark:text-emerald-400"
              : negative
                ? "border-destructive/25 bg-destructive/5 text-destructive"
                : "border-border bg-muted/40 text-foreground",
          )}
        >
          {positive ? (
            <CheckCircle2Icon className="mt-px size-3.5 shrink-0" />
          ) : (
            <XCircleIcon className="mt-px size-3.5 shrink-0" />
          )}
          <p className="min-w-0">{verdict.text}</p>
        </div>
      ) : !running && research.length === 0 ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <SparklesIcon className="size-3.5" />
          Tap Verify to run these checks against the web.
        </p>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Research — Chain of Thought
 * ------------------------------------------------------------------ */

type Source = { title: string; url: string; snippet: string };

type ResearchItem =
  | { type: "reasoning"; text: string }
  | {
      type: "tool";
      tool: string;
      /** Present tense, while the tool runs. */
      text: string;
      query?: string;
      summary?: string;
      sources: Source[];
    };

/**
 * A tool call and the result that answers it arrive as two steps; the
 * results belong to the call, so they are folded into it and render as
 * its expanded content. Consecutive reasoning text is merged so the
 * collapsed line is a single "Reasoned about the market".
 */
function pairResearch(steps: ResolverStep[]): ResearchItem[] {
  const items: ResearchItem[] = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];

    if (step.kind === "agent") {
      const last = items[items.length - 1];
      if (last?.type === "reasoning") {
        last.text = `${last.text}\n\n${step.text}`;
      } else {
        items.push({ type: "reasoning", text: step.text });
      }
      continue;
    }

    if (step.kind === "tool") {
      const next = steps[i + 1];
      const result = next?.kind === "result" ? next : undefined;
      if (result) i++;
      items.push({
        type: "tool",
        tool: step.tool ?? "web_search",
        text: step.text,
        query: step.query,
        summary: result?.text,
        sources: result?.sources ?? [],
      });
      continue;
    }

    if (step.kind === "result") {
      items.push({
        type: "tool",
        tool: step.tool ?? "web_search",
        text: step.text,
        query: step.query,
        summary: step.text,
        sources: step.sources ?? [],
      });
    }
  }
  return items;
}

function Research({
  items,
  running,
}: {
  items: ResearchItem[];
  running?: boolean;
}) {
  // Open while the run is live, closed once it ends — the verdict is the
  // point of a finished run, the searches are the footnote.
  const [open, setOpen] = React.useState<boolean>();
  const lookups = items.filter((item) => item.type === "tool").length;

  return (
    <Trace>
      <TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>
          <TraceLine status={running ? "running" : undefined}>
            <TraceIcon>
              {running ? (
                <LoaderCircleIcon className="size-3.5 animate-spin" />
              ) : (
                <CheckCircle2Icon className="size-3.5" />
              )}
            </TraceIcon>
            <TraceTitle>
              {running
                ? "Researching"
                : lookups > 0
                  ? `Researched in ${lookups} ${lookups === 1 ? "step" : "steps"}`
                  : "Reviewed the question"}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent forceMount>
          <Trace className="gap-1.5 pl-5 text-xs">
            {items.map((item, index) =>
              item.type === "reasoning" ? (
                <ReasoningRow key={`r-${index}`} text={item.text} />
              ) : (
                <ToolRow
                  key={`t-${index}`}
                  item={item}
                  running={running && index === items.length - 1}
                />
              ),
            )}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

function ReasoningRow({ text }: { text: string }) {
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>
        <TraceLine>
          <TraceIcon>
            <BotIcon className="size-3.5" />
          </TraceIcon>
          <TraceTitle>Reasoned about the market</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <p className="mt-1 mb-1 px-5 whitespace-pre-wrap text-xs leading-relaxed">
          {text}
        </p>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

function ToolRow({
  item,
  running,
}: {
  item: Extract<ResearchItem, { type: "tool" }>;
  running?: boolean;
}) {
  const tool = item.tool;
  const isTime = tool === "current_time" || tool === "get_time";
  const isPrice = tool === "coin_price" || tool === "get_price";
  const isRead = tool === "read_page";
  const Icon = isTime
    ? ClockIcon
    : isPrice
      ? CoinsIcon
      : isRead
        ? FileTextIcon
        : SearchIcon;

  const line = (
    <TraceLine status={running ? "running" : undefined}>
      <TraceIcon>
        <Icon className="size-3.5" />
      </TraceIcon>
      <TraceTitle>{running ? item.text : doneTitle(item)}</TraceTitle>
      {!running && item.sources.length > 0 ? (
        <TraceDescription>{item.sources.length}</TraceDescription>
      ) : null}
    </TraceLine>
  );

  if (item.sources.length === 0) return line;

  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <Trace className="gap-1 pl-5">
          {item.sources.map((source) => (
            <a
              key={source.url}
              href={source.url}
              target="_blank"
              rel="noreferrer"
            >
              <TraceLine>
                <TraceIcon>
                  <GlobeIcon className="size-3.5" />
                </TraceIcon>
                <TraceTitle>{source.title || source.url}</TraceTitle>
                <TraceDescription>{hostname(source.url)}</TraceDescription>
              </TraceLine>
            </a>
          ))}
        </Trace>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

/** Past tense, once the step is done — the docs' Chain of Thought tense. */
function doneTitle(item: Extract<ResearchItem, { type: "tool" }>) {
  const query = item.query?.trim();
  if (item.tool === "current_time" || item.tool === "get_time") {
    return "Read the clock";
  }
  if (item.tool === "coin_price" || item.tool === "get_price") {
    return query ? `Read the ${query} price` : "Read the coin price";
  }
  if (item.tool === "read_page") {
    return query ? `Read ${hostname(query)}` : "Read a page";
  }
  return query ? `Searched the web for ${query}` : "Searched the web";
}

function hostname(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/* ------------------------------------------------------------------ *
 * Checks — Plan
 * ------------------------------------------------------------------ */

function CheckRow({ step }: { step: ResolverStep }) {
  const split = step.text.indexOf(" — ");
  const name = split >= 0 ? step.text.slice(0, split) : step.text;
  const reason = split >= 0 ? step.text.slice(split + 3) : "";
  const skipped = Boolean(step.skipped);
  const passed = Boolean(step.passed);

  return (
    <div className="flex min-w-0 items-start gap-2">
      <TraceIcon
        className={cn(
          "mt-0.5",
          skipped
            ? "text-muted-foreground"
            : passed
              ? "text-emerald-600 dark:text-emerald-400"
              : "text-destructive",
        )}
      >
        {skipped ? (
          <ClockIcon className="size-3.5" />
        ) : passed ? (
          <CheckCircle2Icon className="size-3.5" />
        ) : (
          <XCircleIcon className="size-3.5" />
        )}
      </TraceIcon>
      <div className="min-w-0">
        <div className="text-xs leading-tight font-medium text-foreground">
          {name}
        </div>
        {reason ? (
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            {reason}
          </p>
        ) : null}
      </div>
    </div>
  );
}
