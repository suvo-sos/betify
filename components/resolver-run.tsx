"use client";

import { BotIcon, CheckCircle2Icon, Loader2Icon, SearchIcon, XCircleIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import type { ResolverStep } from "@/lib/resolver";
import { cn } from "@/lib/utils";

/**
 * ResolverRun — renders one resolver agent run as a chat thread, the
 * way the Gift Guide agent shows its work: agent messages as bubbles,
 * tool calls as distinct tool cards, tool responses as source cards,
 * and the final verdict as a highlighted card. The user sees the whole
 * run: the chat text, the tools used, the tool responses, the sources.
 */
export function ResolverRun({
  steps,
  running,
}: {
  steps: ResolverStep[];
  running: boolean;
}) {
  if (steps.length === 0 && !running) return null;
  return (
    <div className="mt-3 flex flex-col gap-2 rounded-lg border bg-muted/40 p-3">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
        <BotIcon className="size-3.5" />
        Resolver agent run
      </div>
      {steps.map((step, i) => {
        if (step.kind === "agent") {
          return (
            <div key={i} className="flex items-start gap-2">
              <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                <BotIcon className="size-3.5" />
              </span>
              <p className="min-w-0 flex-1 rounded-lg rounded-tl-none bg-background px-3 py-2 text-xs leading-relaxed">
                {step.text}
              </p>
            </div>
          );
        }
        if (step.kind === "tool") {
          return (
            <div
              key={i}
              className="flex items-center gap-2 rounded-md border bg-background px-3 py-2 text-xs"
            >
              <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="shrink-0 font-semibold">web_search</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {step.query ?? step.text}
              </span>
            </div>
          );
        }
        if (step.kind === "result") {
          const sources = step.sources ?? [];
          return (
            <Card key={i} className="py-0">
              <CardContent className="px-3 py-2">
                <p className="mb-1.5 text-xs font-semibold">{step.text}</p>
                {sources.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No sources returned.
                  </p>
                ) : (
                  <div className="flex flex-col gap-1.5">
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
                  </div>
                )}
              </CardContent>
            </Card>
          );
        }
        // verdict — the final declaration, highlighted.
        const isCancel = step.text.startsWith("Cancelled");
        const isYes = step.text.startsWith("YES won");
        return (
          <div
            key={i}
            className={cn(
              "flex items-start gap-2 rounded-md border px-3 py-2",
              isCancel
                ? "border-amber-500/40 bg-amber-500/10"
                : "border-emerald-500/40 bg-emerald-500/10",
            )}
          >
            {isCancel ? (
              <XCircleIcon className="mt-0.5 size-4 shrink-0 text-amber-600" />
            ) : (
              <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-emerald-600" />
            )}
            <div className="min-w-0 flex-1">
              <div className="mb-0.5">
                <Badge
                  variant={isCancel ? "secondary" : "default"}
                  className={cn(!isCancel && isYes && "bg-emerald-600 hover:bg-emerald-600")}
                >
                  {isCancel ? "Cancelled" : isYes ? "YES won" : "NO won"}
                </Badge>
              </div>
              <p className="text-xs leading-relaxed">{step.text}</p>
            </div>
          </div>
        );
      })}
      {running ? (
        <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
          <Loader2Icon className="size-3.5 animate-spin" />
          Agent is working…
        </div>
      ) : null}
    </div>
  );
}
