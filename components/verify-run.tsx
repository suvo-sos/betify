"use client";

import {
  BotIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ClockIcon,
  CoinsIcon,
  FileTextIcon,
  MinusIcon,
  SearchIcon,
  SparklesIcon,
  XCircleIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { Trace, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import type { ResolverStep } from "@/lib/resolver";
import { VERIFY_CHECKS } from "@/lib/verify-checks";
import { cn } from "@/lib/utils";

/**
 * VerifyRun — the Verify agent's run, as a shadcn card.
 *
 * Three stacked sections instead of one flat trace: the research the
 * agent did (searches, page reads, its own reasoning), the five checks
 * it must answer, and the verdict bar at the bottom. The checklist is
 * always visible — before the run it reads as the criteria, while the
 * agent works the rows stay pending, and afterwards each row carries
 * its pass/fail and the evidence that decided it.
 */
export function VerifyRun({
  steps,
  running,
}: {
  steps: ResolverStep[];
  running?: boolean;
}) {
  const reasoning = steps.filter((s) => s.kind === "agent");
  const tools = steps.filter((s) => s.kind === "tool");
  const results = steps.filter((s) => s.kind === "result");
  const reported = steps.filter((s) => s.kind === "check");
  const verdict = [...steps].reverse().find((s) => s.kind === "verdict");

  const researchCount = tools.length + results.length;
  const passedCount = reported.filter((s) => s.passed).length;
  const failedCount = reported.filter((s) => s.passed === false && !s.skipped).length;

  const negative = Boolean(
    verdict?.text.startsWith("Rejected") || verdict?.text.startsWith("Could not check"),
  );
  const positive = Boolean(verdict?.text.startsWith("Approved"));

  return (
    <Card className="w-full gap-0 overflow-hidden border-border/70 py-0 shadow-none">
      <div className="flex items-center gap-3 border-b border-border/60 bg-muted/40 px-3 py-2.5">
        <span
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-full",
            running
              ? "bg-primary/10 text-primary"
              : positive
                ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                : negative
                  ? "bg-destructive/10 text-destructive"
                  : "bg-muted text-muted-foreground",
          )}
        >
          <BotIcon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm leading-none font-semibold">Verify agent</div>
          <div className="mt-1 truncate text-xs text-muted-foreground">
            {running
              ? "Reading the web, then answering the five checks."
              : researchCount > 0
                ? `${researchCount} ${researchCount === 1 ? "lookup" : "lookups"} · ${passedCount}/${VERIFY_CHECKS.length} checks passed`
                : "Five checks before this market can be listed."}
          </div>
        </div>
        <StatusPill
          running={running}
          positive={positive}
          negative={negative}
          failedCount={failedCount}
        />
      </div>

      <div className="flex flex-col gap-4 px-3 py-3">
        {researchCount > 0 || reasoning.length > 0 ? (
          <section className="flex flex-col gap-1.5">
            <SectionLabel>Research</SectionLabel>
            <Trace className="gap-1 text-xs">
              {steps.map((step, i) => {
                if (step.kind === "agent") {
                  return <ReasoningRow key={i} text={step.text} />;
                }
                if (step.kind === "tool") {
                  return <ToolRow key={i} step={step} running={running} />;
                }
                if (step.kind === "result") {
                  return <ResultRow key={i} step={step} />;
                }
                return null;
              })}
            </Trace>
          </section>
        ) : null}

        <section className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <SectionLabel>Checks</SectionLabel>
            <span className="text-[10px] font-medium text-muted-foreground tabular-nums">
              {passedCount}/{VERIFY_CHECKS.length}
            </span>
          </div>
          <ItemGroup className="gap-1">
            {(reported.length > 0
              ? reported.map((s) => parseCheck(s))
              : VERIFY_CHECKS.map((c) => ({
                  name: c.name,
                  reason: c.meaning,
                  state: "pending" as const,
                }))
            ).map((row) => (
              <CheckRow key={row.name} {...row} />
            ))}
          </ItemGroup>
        </section>

        {!running && !verdict && researchCount === 0 && reported.length === 0 ? (
          <p className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
            <SparklesIcon className="size-3.5" />
            Tap Verify to run these checks against the web.
          </p>
        ) : null}
      </div>

      {verdict ? (
        <div
          className={cn(
            "flex items-start gap-2.5 border-t px-3 py-2.5 text-sm",
            positive
              ? "border-emerald-500/20 bg-emerald-500/5 text-emerald-700 dark:text-emerald-400"
              : negative
                ? "border-destructive/20 bg-destructive/5 text-destructive"
                : "border-border/60 bg-muted/30 text-foreground",
          )}
        >
          {positive ? (
            <CheckCircle2Icon className="mt-0.5 size-4 shrink-0" />
          ) : (
            <XCircleIcon className="mt-0.5 size-4 shrink-0" />
          )}
          <p className="min-w-0 font-medium leading-snug">{verdict.text}</p>
        </div>
      ) : null}
    </Card>
  );
}

type PillTone = "green" | "red" | "amber" | "blue" | "muted";

const PILL_TONES: Record<PillTone, string> = {
  green: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  red: "border-destructive/30 bg-destructive/10 text-destructive",
  amber: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  blue: "border-primary/20 bg-primary/10 text-primary",
  muted: "border-border bg-muted text-muted-foreground",
};

function Pill({ tone, children }: { tone: PillTone; children: ReactNode }) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium whitespace-nowrap",
        PILL_TONES[tone],
      )}
    >
      {children}
    </span>
  );
}

function StatusPill({
  running,
  positive,
  negative,
  failedCount,
}: {
  running?: boolean;
  positive: boolean;
  negative: boolean;
  failedCount: number;
}) {
  if (running) {
    return (
      <Pill tone="blue">
        <Spinner className="size-3" />
        Working
      </Pill>
    );
  }
  if (positive) {
    return (
      <Pill tone="green">
        <CheckCircle2Icon className="size-3" />
        Approved
      </Pill>
    );
  }
  if (negative) {
    return failedCount > 0 ? (
      <Pill tone="red">
        <XCircleIcon className="size-3" />
        {failedCount} failed
      </Pill>
    ) : (
      <Pill tone="amber">
        <XCircleIcon className="size-3" />
        Couldn&apos;t check
      </Pill>
    );
  }
  return <Pill tone="muted">Ready</Pill>;
}

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
      {children}
    </span>
  );
}

function ReasoningRow({ text }: { text: string }) {
  return (
    <Collapsible className="group/reasoning">
      <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-xs text-muted-foreground transition-colors hover:text-foreground">
        <BotIcon className="size-3.5 shrink-0" />
        <span className="truncate">Reasoning</span>
        <ChevronDownIcon className="ml-auto size-3.5 shrink-0 transition-transform group-data-[state=open]/reasoning:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="pb-1 pl-6 text-xs leading-relaxed text-muted-foreground">
        <p className="px-1">{text}</p>
      </CollapsibleContent>
    </Collapsible>
  );
}

function ToolRow({ step, running }: { step: ResolverStep; running?: boolean }) {
  const tool = step.tool ?? "web_search";
  const isTime = tool === "current_time" || tool === "get_time";
  const isPrice = tool === "coin_price" || tool === "get_price";
  const isRead = tool === "read_page";
  const Icon = isTime ? ClockIcon : isPrice ? CoinsIcon : isRead ? FileTextIcon : SearchIcon;
  const label = isTime
    ? "Read the clock"
    : isPrice
      ? "Read the coin price"
      : isRead
        ? "Read"
        : "Searched";

  return (
    <TraceLine status={running ? "running" : undefined} className="px-1 py-1">
      <TraceIcon className="mr-2">
        <Icon className="size-3.5" />
      </TraceIcon>
      <TraceTitle>
        {label}
        <span className="text-muted-foreground/70"> {step.query ?? step.text}</span>
      </TraceTitle>
    </TraceLine>
  );
}

function ResultRow({ step }: { step: ResolverStep }) {
  const sources = step.sources ?? [];

  if (sources.length === 0) {
    return (
      <TraceLine status="pending" className="px-1 py-1">
        <TraceIcon className="mr-2">
          <SearchIcon className="size-3.5" />
        </TraceIcon>
        <TraceTitle>{step.text}</TraceTitle>
      </TraceLine>
    );
  }

  return (
    <Collapsible className="group/result">
      <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-xs text-muted-foreground transition-colors hover:text-foreground">
        <SearchIcon className="size-3.5 shrink-0" />
        <span className="truncate">{step.text}</span>
        <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px] font-normal">
          {sources.length}
        </Badge>
        <ChevronDownIcon className="ml-auto size-3.5 shrink-0 transition-transform group-data-[state=open]/result:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="pl-6">
        <div className="mt-1 mb-1 flex flex-col gap-2 rounded-md border border-border/60 bg-muted/30 p-2">
          {sources.map((s) => (
            <div key={s.url} className="min-w-0">
              <a
                href={s.url}
                target="_blank"
                rel="noopener noreferrer"
                className="block truncate text-xs font-medium text-primary underline-offset-2 hover:underline"
              >
                {s.title || s.url}
              </a>
              {s.snippet ? (
                <p className="line-clamp-2 text-[11px] text-muted-foreground">{s.snippet}</p>
              ) : null}
            </div>
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

type CheckState = "pass" | "fail" | "skip" | "pending";

type CheckRowProps = {
  name: string;
  reason: string;
  state: CheckState;
};

function parseCheck(step: ResolverStep): CheckRowProps {
  const text = step.text ?? "";
  const split = text.indexOf(" — ");
  const name = split >= 0 ? text.slice(0, split) : text;
  const reason = split >= 0 ? text.slice(split + 3) : "";
  return {
    name,
    reason,
    state: step.skipped ? "skip" : step.passed ? "pass" : "fail",
  };
}

function CheckRow({ name, reason, state }: CheckRowProps) {
  return (
    <Item
      variant={state === "pending" ? "default" : "muted"}
      size="sm"
      className="gap-2.5 rounded-md px-2.5 py-1.5"
    >
      <ItemMedia>
        {state === "pass" ? (
          <CheckCircle2Icon className="size-4 text-emerald-600 dark:text-emerald-400" />
        ) : state === "fail" ? (
          <XCircleIcon className="size-4 text-destructive" />
        ) : state === "skip" ? (
          <MinusIcon className="size-4 text-muted-foreground" />
        ) : (
          <span className="flex size-4 items-center justify-center">
            <span className="size-1.5 rounded-full bg-muted-foreground/40" />
          </span>
        )}
      </ItemMedia>
      <ItemContent className="gap-0.5">
        <ItemTitle
          className={cn(
            "text-[13px] leading-tight",
            state === "pending" && "font-normal text-muted-foreground",
          )}
        >
          {name}
        </ItemTitle>
        {reason ? (
          <ItemDescription className="text-[11px] leading-snug">{reason}</ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions>
        <Pill
          tone={
            state === "pass"
              ? "green"
              : state === "fail"
                ? "red"
                : state === "skip"
                  ? "muted"
                  : "muted"
          }
        >
          {state === "pass" ? "Pass" : state === "fail" ? "Fail" : state === "skip" ? "N/A" : "—"}
        </Pill>
      </ItemActions>
    </Item>
  );
}
