"use client";

import {
  BotIcon,
  CheckCircle2Icon,
  ClockIcon,
  CoinsIcon,
  MinusIcon,
  SearchIcon,
  XCircleIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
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
import { cn } from "@/lib/utils";

/**
 * ResolverRun — one resolver / verifier agent run as a compact trace,
 * built from the shadcn `trace` primitive (Trace, TraceLine, TraceIcon,
 * TraceTitle, TraceCollapsible). Each step is a single line with an
 * icon and a one-line title; steps that carry evidence (the tool
 * response and its sources, the agent's reasoning) expand in place.
 *
 * The user sees the whole run: what the agent said, the tools it
 * called, the responses, the 10 checks and the final verdict — in the
 * order they happened, without a chat thread's vertical cost.
 */
export function ResolverRun({
  steps,
  running,
  title = "Agent run",
}: {
  steps: ResolverStep[];
  running?: boolean;
  title?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-2 text-xs">
        <TraceLine status={running ? "running" : undefined}>
          <TraceIcon>
            {running ? (
              <Spinner className="size-3.5" />
            ) : (
              <BotIcon className="size-3.5" />
            )}
          </TraceIcon>
          <TraceTitle className="font-medium text-foreground">
            {title}
          </TraceTitle>
        </TraceLine>
        {running ? (
          <Badge variant="secondary" className="ml-auto text-[10px]">
            Working
          </Badge>
        ) : steps.length > 0 ? (
          <Badge variant="outline" className="ml-auto text-[10px]">
            Done
          </Badge>
        ) : null}
      </div>
      {steps.length > 0 ? (
        <Trace className="gap-1.5 text-xs">
          {steps.map((step, i) => (
            <Step key={i} step={step} running={running} />
          ))}
        </Trace>
      ) : null}
    </div>
  );
}

function Step({ step, running }: { step: ResolverStep; running?: boolean }) {
  if (step.kind === "agent") {
    return (
      <TraceCollapsible defaultOpen>
        <TraceCollapsibleTrigger>
          <TraceIcon className="mr-1.5">
            <BotIcon className="size-3.5" />
          </TraceIcon>
          <TraceTitle>Reasoning</TraceTitle>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="mt-1 pl-6 leading-relaxed">
          {step.text}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    );
  }

  if (step.kind === "tool") {
    const toolName = step.tool ?? "web_search";
    const isTime = toolName === "current_time" || toolName === "get_time";
    const isPrice = toolName === "coin_price" || toolName === "get_price";
    const isRead = toolName === "read_page";
    const query = step.query ?? step.text;
    return (
      <TraceLine status={running ? "running" : undefined}>
        <TraceIcon className="mr-1.5">
          {isTime ? (
            <ClockIcon className="size-3.5" />
          ) : isPrice ? (
            <CoinsIcon className="size-3.5" />
          ) : (
            <SearchIcon className="size-3.5" />
          )}
        </TraceIcon>
        <TraceTitle>
          {isTime
            ? "Read the clock"
            : isPrice
              ? "Read the coin price"
              : isRead
                ? "Read"
                : "Searched"}
          <span className="text-muted-foreground/70"> {query}</span>
        </TraceTitle>
        <TraceDescription className="ml-2 text-[10px]">{toolName}</TraceDescription>
      </TraceLine>
    );
  }

  if (step.kind === "check") {
    return (
      <TraceLine
        status={step.skipped ? "pending" : step.passed ? undefined : "error"}
      >
        <TraceIcon className="mr-1.5">
          {step.skipped ? (
            <MinusIcon className="size-3.5" />
          ) : step.passed ? (
            <CheckCircle2Icon className="size-3.5 text-emerald-600" />
          ) : (
            <XCircleIcon className="size-3.5 text-destructive" />
          )}
        </TraceIcon>
        <TraceTitle className="text-foreground">{step.text}</TraceTitle>
        <TraceDescription className="ml-2 text-[10px]">
          {step.skipped ? "Skipped" : step.passed ? "Pass" : "Fail"}
        </TraceDescription>
      </TraceLine>
    );
  }

  if (step.kind === "result") {
    const sources = step.sources ?? [];
    if (sources.length === 0) {
      return (
        <TraceLine status="pending">
          <TraceIcon className="mr-1.5">
            <SearchIcon className="size-3.5" />
          </TraceIcon>
          <TraceTitle>{step.text}</TraceTitle>
          <TraceDescription className="ml-2 text-[10px]">No sources</TraceDescription>
        </TraceLine>
      );
    }
    return (
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceIcon className="mr-1.5">
            <SearchIcon className="size-3.5" />
          </TraceIcon>
          <TraceTitle>{step.text}</TraceTitle>
          <TraceDescription className="ml-2 text-[10px]">
            {sources.length} source{sources.length === 1 ? "" : "s"}
          </TraceDescription>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="mt-1 flex flex-col gap-1.5 pl-6">
          {sources.map((s) => (
            <div key={s.url} className="min-w-0">
              <a
                href={s.url}
                target="_blank"
                rel="noopener noreferrer"
                className="block truncate font-medium text-primary underline underline-offset-2"
              >
                {s.title || s.url}
              </a>
              {s.snippet ? (
                <p className="line-clamp-2 text-muted-foreground/80">
                  {s.snippet}
                </p>
              ) : null}
            </div>
          ))}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    );
  }

  // verdict — the final declaration. Rejected / cancelled / "could not
  // check" read destructive; Approved and "YES won" read emerald.
  const isNegative =
    step.text.startsWith("Cancelled") ||
    step.text.startsWith("Rejected") ||
    step.text.startsWith("Could not check");
  const isPositive =
    step.text.startsWith("Approved") || step.text.startsWith("YES won");
  return (
    <TraceLine
      status={isNegative ? "error" : undefined}
      className={cn(
        "mt-0.5 font-medium",
        isPositive && "text-emerald-600 dark:text-emerald-400",
        isNegative && "text-destructive",
      )}
    >
      <TraceIcon className="mr-1.5">
        {isPositive ? (
          <CheckCircle2Icon className="size-3.5" />
        ) : (
          <XCircleIcon className="size-3.5" />
        )}
      </TraceIcon>
      <span className="min-w-0">{step.text}</span>
    </TraceLine>
  );
}
