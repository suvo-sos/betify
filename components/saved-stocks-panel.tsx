"use client";

import * as React from "react";
import {
  Bookmark01Icon,
  Cancel01Icon,
  ChartLineData01Icon,
  Delete02Icon,
  News01Icon,
  PlusSignIcon,
} from "@hugeicons/core-free-icons";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { StockLogo } from "@/components/stock-logo";
import { toStock, useSavedStocks, type SavedStock } from "@/lib/saved-stocks";
import type { Stock } from "@/lib/stocks";
import { HugeIcon } from "./huge-icon";

export function SavedStocksPanel({
  open,
  onClose,
  onAddToCanvas,
  onOpenNews,
  onOpenChart,
}: {
  open: boolean;
  onClose: () => void;
  onAddToCanvas: (stock: Stock) => void;
  onOpenNews: (stock: Stock) => void;
  onOpenChart: (stock: Stock) => void;
}) {
  const [saved, , unsave] = useSavedStocks();

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const openCanvas = (s: SavedStock) => {
    onAddToCanvas(toStock(s));
    onClose();
  };

  const openNews = (s: SavedStock) => {
    onOpenNews(toStock(s));
    onClose();
  };

  const openChart = (s: SavedStock) => {
    onOpenChart(toStock(s));
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label="Saved stocks">
      <button aria-label="Close saved stocks" className="absolute inset-0 bg-black/20" onClick={onClose} />
      <aside className="absolute right-0 top-0 flex h-full w-full max-w-md flex-col border-l border-border bg-background shadow-xl">
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
          <HugeIcon icon={Bookmark01Icon} size={18} className="text-muted-foreground" />
          <span className="min-w-0 flex-1 px-1 text-sm font-medium">
            Saved Stocks{saved.length > 0 ? ` (${saved.length})` : ""}
          </span>
          <Button type="button" variant="ghost" size="icon" aria-label="Close saved stocks" onClick={onClose}>
            <HugeIcon icon={Cancel01Icon} size={18} />
          </Button>
        </div>

        <ScrollArea className="min-h-0 flex-1">
          {saved.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
              <HugeIcon icon={Bookmark01Icon} size={28} className="text-muted-foreground" />
              <p className="text-sm font-medium">No saved stocks yet.</p>
              <p className="text-sm text-muted-foreground">
                Save any stock from search or the canvas menu, and it will show up here.
              </p>
            </div>
          ) : (
            <ul className="space-y-1 px-3 py-3">
              {saved.map((s) => (
                <li
                  key={s.symbol}
                  className="flex items-center gap-3 rounded-lg border border-border bg-card px-3 py-2"
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    onClick={() => openChart(s)}
                  >
                    <StockLogo symbol={s.symbol} name={s.name} domain={s.domain} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{s.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {s.symbol}
                        {s.exchange ? ` · ${s.exchange}` : ""}
                      </span>
                    </span>
                  </button>
                  <span className="flex shrink-0 items-center gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Add ${s.symbol} to canvas`}
                      title="Add to canvas"
                      className="h-8 w-8"
                      onClick={() => openCanvas(s)}
                    >
                      <HugeIcon icon={PlusSignIcon} size={16} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`News for ${s.symbol}`}
                      title="News"
                      className="h-8 w-8"
                      onClick={() => openNews(s)}
                    >
                      <HugeIcon icon={News01Icon} size={16} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Open chart for ${s.symbol}`}
                      title="Chart"
                      className="h-8 w-8"
                      onClick={() => openChart(s)}
                    >
                      <HugeIcon icon={ChartLineData01Icon} size={16} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove ${s.symbol} from saved`}
                      title="Remove"
                      className="h-8 w-8 text-muted-foreground hover:text-red-600"
                      onClick={() => unsave(s.symbol)}
                    >
                      <HugeIcon icon={Delete02Icon} size={16} />
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </ScrollArea>
      </aside>
    </div>
  );
}
