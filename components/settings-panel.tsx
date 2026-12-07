"use client";

import * as React from "react";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import {
  deleteLayout,
  listLayouts,
  loadLayout,
  saveLayout,
  type SavedLayout,
} from "@/lib/layouts";
import { deleteSyncedValue } from "@/lib/app-state";
import { InstallAppButton } from "@/components/install-app-button";
import { HugeIcon } from "./huge-icon";

// Every key the canvas/board persists locally; Reset canvas clears them all.
const CANVAS_STORAGE_KEYS = [
  "betify-board-placed",
  "stock-canvas-placed",
  "stock-canvas-stats",
  "stock-canvas-news",
  "stock-canvas-competitors",
  "stock-canvas-info",
  "stock-canvas-wiki",
  "stock-canvas-viewport",
];

export function SettingsPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { theme, setTheme } = useTheme();
  const [layouts, setLayouts] = React.useState<SavedLayout[]>([]);
  const [layoutName, setLayoutName] = React.useState("");

  React.useEffect(() => {
    if (!open) return;
    setLayouts(listLayouts());
    setLayoutName("");
  }, [open ]);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSaveLayout = () => {
    saveLayout(layoutName);
    setLayouts(listLayouts());
    setLayoutName("");
  };

  const handleDeleteLayout = (id: string) => {
    deleteLayout(id);
    setLayouts(listLayouts());
  };

  const resetCanvas = () => {
    if (
      !window.confirm(
        "Clear the saved canvas layout (all stock, stats, news, competitors and info cards) and start empty?",
      )
    ) {
      return;
    }
    try {
      for (const k of CANVAS_STORAGE_KEYS) deleteSyncedValue(k);
    } catch {
      // ignore
    }
    // The synced store debounces its D1 writes (~400ms), and a reload
    // would kill the timers before the deletes reach D1 — leaving the
    // old canvas in D1 to be restored on the next load. Wait for the
    // flush before reloading.
    window.setTimeout(() => window.location.reload(), 800);
  };

  return (
    <div className="fixed inset-0 z-[60] overflow-y-auto bg-background" role="dialog" aria-modal="true" aria-label="Settings">
      <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col px-4 py-6">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-bold">Settings</h1>
          <Button type="button" variant="ghost" size="icon" aria-label="Close settings" onClick={onClose}>
            <HugeIcon icon={Cancel01Icon} size={18} />
          </Button>
        </div>

        <section className="mt-6">
          <h2 className="text-base font-semibold">Appearance</h2>
          <div className="mt-3 flex rounded-lg bg-muted p-1" role="group" aria-label="Theme">
            {(["light", "dark", "terminal", "system"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTheme(t)}
                className={
                  theme === t
                    ? "flex-1 rounded-md bg-card px-3 py-1.5 text-sm font-medium capitalize shadow-sm"
                    : "flex-1 rounded-md px-3 py-1.5 text-sm font-medium capitalize text-muted-foreground hover:text-foreground"
                }
              >
                {t === "system" ? "System" : t}
              </button>
            ))}
          </div>

          <h2 className="mt-8 text-base font-semibold">Workspace</h2>
          <button
            type="button"
            onClick={resetCanvas}
            className="mt-3 rounded-md border border-border bg-card px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
          >
            Reset canvas layout
          </button>

          <h2 className="mt-8 text-base font-semibold">Saved layouts</h2>
          <div className="mt-3 flex gap-2">
            <input
              type="text"
              placeholder="Layout name"
              aria-label="Layout name"
              value={layoutName}
              onChange={(e) => setLayoutName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSaveLayout();
              }}
              className="min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 py-2 text-sm outline-none"
            />
            <button
              type="button"
              onClick={handleSaveLayout}
              className="shrink-0 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground"
            >
              Save
            </button>
          </div>
          {layouts.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">No saved layouts yet.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {layouts.map((l) => (
                <li
                  key={l.id}
                  className="flex items-center gap-2 rounded-xl border border-border bg-card p-3"
                >
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{l.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {new Date(l.createdAt).toLocaleDateString()}
                  </span>
                  <button
                    type="button"
                    onClick={() => loadLayout(l.id)}
                    className="shrink-0 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground"
                  >
                    Load
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteLayout(l.id)}
                    className="shrink-0 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          )}

          <h2 className="mt-8 text-base font-semibold">Install app</h2>
          <InstallAppButton variant="button" />
        </section>
      </div>
    </div>
  );
}
