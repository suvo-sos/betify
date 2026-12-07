"use client";

import { useState } from "react";
import {
  BotIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ClockIcon,
  CoinsIcon,
  MinusIcon,
  SearchIcon,
  XCircleIcon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import type { ResolverStep } from "@/lib/resolver";
import { cn } from "@/lib/utils";

/**
 * ResolverRun — renders one resolver agent run as a chat thread, built
 * entirely from shadcn/ui primitives: a Card shell, Avatar for the
 * agent, Badge for tool names / check results / the verdict, a
 * Collapsible source list, an Alert for the final verdict, and a
 * Spinner while the agent is working. The user sees the whole run:
 * the chat text, the tools used, the tool responses, the sources.
 */
export function ResolverRun({
  steps,
  running,
  title = "Resolver agent run",
}: {
  steps: ResolverStep[];
  running: boolean;
  /** Header label — the Verifier agent reuses this thread with its own title. */
  title?: string;
}) {
  if (steps.length === 0 && !running) return null;
  return (
    <Card className="mt-3 gap-0 py-0">
      <CardHeader className="px-3 py-2.5">
        <CardTitle className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
          <Avatar className="size-6">
            <AvatarFallback className="bg-primary/10 text-primary">
              <BotIcon className="size-3.5" />
            </AvatarFallback>
          </Avatar>
          <span className="flex-1">{title}</span>
          {running ? (
            <Badge variant="secondary" className="gap-1.5">
              <Spinner className="size-3" />
              Working
            </Badge>
          ) : (
            <Badge variant="outline">Done</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <Separator />
      <CardContent className="flex flex-col gap-2 px-3 py-3">
        {steps.map((step, i) => {
          if (step.kind === "agent") {
            return (
              <div key={i} className="flex items-start gap-2">
                <Avatar className="mt-0.5 size-6 shrink-0">
                  <AvatarFallback className="bg-primary/10 text-primary">
                    <BotIcon className="size-3.5" />
                  </AvatarFallback>
                </Avatar>
                <p className="min-w-0 flex-1 rounded-lg rounded-tl-none bg-muted px-3 py-2 text-xs leading-relaxed">
                  {step.text}
                </p>
              </div>
            );
          }
          if (step.kind === "tool") {
            const toolName = step.tool ?? "web_search";
            const isTime = toolName === "current_time";
            const isPrice = toolName === "coin_price";
            return (
              <Card key={i} className="py-0">
                <CardContent className="flex items-center gap-2 px-3 py-2 text-xs">
                  {isTime ? (
                    <ClockIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  ) : isPrice ? (
                    <CoinsIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  ) : (
                    <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <Badge variant="secondary" className="shrink-0">
                    {toolName}
                  </Badge>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {step.query ?? step.text}
                  </span>
                </CardContent>
              </Card>
            );
          }
          // check — one item of the 10-step checklist, with a
          // pass/fail Badge. The text is "Name — one-line reason".
          // A skipped check (price check on a non-price market)
          // renders neutrally — it neither passed nor failed.
          if (step.kind === "check") {
            return (
              <Card key={i} className="py-0">
                <CardContent className="flex items-start gap-2 px-3 py-2 text-xs">
                  {step.skipped ? (
                    <MinusIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  ) : step.passed ? (
                    <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-emerald-600" />
                  ) : (
                    <XCircleIcon className="mt-0.5 size-4 shrink-0 text-red-600" />
                  )}
                  <p className="min-w-0 flex-1 leading-relaxed">
                    {step.text}
                  </p>
                  <Badge
                    variant={
                      step.skipped
                        ? "secondary"
                        : step.passed
                          ? "default"
                          : "destructive"
                    }
                    className={cn(
                      "shrink-0",
                      step.passed && "bg-emerald-600 hover:bg-emerald-600",
                    )}
                  >
                    {step.skipped ? "Skipped" : step.passed ? "Pass" : "Fail"}
                  </Badge>
                </CardContent>
              </Card>
            );
          }
          if (step.kind === "result") {
            return <ResultCard key={i} step={step} />;
          }
          // verdict — the final declaration as an Alert. The Resolver
          // declares YES won / NO won / Cancelled; the Verifier declares
          // Approved / Rejected. Rejected renders destructive (red),
          // Approved like a YES win (emerald Badge). "Could not check"
          // is a broken check, not a verdict — it renders destructive
          // like a rejection, never like a win.
          const isReject =
            step.text.startsWith("Cancelled") ||
            step.text.startsWith("Rejected") ||
            step.text.startsWith("Could not check");
          const isApprove =
            step.text.startsWith("Approved") ||
            step.text.startsWith("YES won");
          const isYes = step.text.startsWith("YES won");
          const label = isReject
            ? step.text.startsWith("Rejected")
              ? "Rejected"
              : step.text.startsWith("Could not check")
                ? "Could not check"
                : "Cancelled"
            : isApprove
              ? step.text.startsWith("Approved")
                ? "Approved"
                : "YES won"
              : "NO won";
          return (
            <Alert
              key={i}
              variant={isReject ? "destructive" : "default"}
              className={cn(!isReject && isYes && "border-emerald-500/40")}
            >
              {isReject ? (
                <XCircleIcon className="size-4" />
              ) : (
                <CheckCircle2Icon className="size-4 text-emerald-600" />
              )}
              <AlertTitle>
                <Badge
                  variant={isReject ? "destructive" : "default"}
                  className={cn(
                    !isReject && isYes && "bg-emerald-600 hover:bg-emerald-600",
                  )}
                >
                  {label}
                </Badge>
              </AlertTitle>
              <AlertDescription className="text-xs leading-relaxed">
                {step.text}
              </AlertDescription>
            </Alert>
          );
        })}
        {running ? (
          <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
            <Spinner className="size-3.5" />
            Agent is working…
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** A tool result as a Card with a collapsible source list. */
function ResultCard({ step }: { step: Extract<ResolverStep, { kind: "result" }> }) {
  const [open, setOpen] = useState(true);
  const sources = step.sources ?? [];
  return (
    <Card className="py-0">
      <CardContent className="px-3 py-2">
        <p className="mb-1.5 text-xs font-semibold">{step.text}</p>
        {sources.length === 0 ? (
          <p className="text-xs text-muted-foreground">No sources returned.</p>
        ) : (
          <Collapsible open={open} onOpenChange={setOpen}>
            <CollapsibleTrigger className="mb-1.5 flex items-center gap-1 text-xs font-medium text-muted-foreground">
              <ChevronDownIcon
                className={cn(
                  "size-3.5 transition-transform",
                  !open && "-rotate-90",
                )}
              />
              {sources.length} source{sources.length === 1 ? "" : "s"}
            </CollapsibleTrigger>
            <CollapsibleContent className="flex flex-col gap-1.5">
              {sources.map((s) => (
                <div key={s.url} className="min-w-0">
                  <a
                    href={s.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block truncate text-xs font-medium text-primary underline underline-offset-2"
                  >
                    {s.title || s.url}
                  </a>
                  <p className="line-clamp-2 text-xs text-muted-foreground">
                    {s.snippet}
                  </p>
                </div>
              ))}
            </CollapsibleContent>
          </Collapsible>
        )}
      </CardContent>
    </Card>
  );
}
