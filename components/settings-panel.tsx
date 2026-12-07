"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  deleteLayout,
  listLayouts,
  loadLayout,
  saveLayout,
  type SavedLayout,
} from "@/lib/layouts";
import { InstallAppButton } from "@/components/install-app-button";

const THEMES = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
  { id: "terminal", label: "Terminal" },
  { id: "system", label: "System" },
] as const;

/**
 * Settings — a view inside the app shell (sidebar + header stay visible),
 * built only from the shadcn/ui primitives. One compact card, no per-row
 * explanatory copy.
 */
export function SettingsPanel({ onBack }: { onBack?: () => void }) {
  const { theme, setTheme } = useTheme();
  const [layouts, setLayouts] = React.useState<SavedLayout[]>([]);
  const [layoutName, setLayoutName] = React.useState("");

  React.useEffect(() => {
    setLayouts(listLayouts());
    setLayoutName("");
  }, []);

  React.useEffect(() => {
    if (!onBack) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  const handleSaveLayout = () => {
    saveLayout(layoutName);
    setLayouts(listLayouts());
    setLayoutName("");
  };

  const handleDeleteLayout = (id: string) => {
    deleteLayout(id);
    setLayouts(listLayouts());
  };

  return (
    <div className="h-full overflow-y-auto bg-background">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-3 px-4 py-4">
        <div className="flex items-center justify-between px-1">
          <h1 className="text-base font-semibold">Settings</h1>
        </div>

        <Card className="gap-0 py-0">
          <CardContent className="flex flex-col gap-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium">Theme</span>
              <ButtonGroup>
                {THEMES.map((t) => (
                  <Button
                    key={t.id}
                    type="button"
                    size="sm"
                    variant={theme === t.id ? "default" : "outline"}
                    aria-pressed={theme === t.id}
                    onClick={() => setTheme(t.id)}
                  >
                    {t.label}
                  </Button>
                ))}
              </ButtonGroup>
            </div>

            <Separator />

            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium">Saved layouts</span>
              <div className="flex gap-2">
                <Input
                  placeholder="Layout name"
                  aria-label="Layout name"
                  className="h-8"
                  value={layoutName}
                  onChange={(e) => setLayoutName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleSaveLayout();
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  className="shrink-0"
                  onClick={handleSaveLayout}
                >
                  Save
                </Button>
              </div>
              {layouts.length > 0 ? (
                <ul className="divide-border mt-1 flex flex-col divide-y">
                  {layouts.map((l) => (
                    <li key={l.id} className="flex items-center gap-2 py-2">
                      <span className="min-w-0 flex-1 truncate text-sm">
                        {l.name}
                      </span>
                      <span className="text-muted-foreground shrink-0 text-xs">
                        {new Date(l.createdAt).toLocaleDateString()}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => loadLayout(l.id)}
                      >
                        Load
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => handleDeleteLayout(l.id)}
                      >
                        Delete
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>

            <Separator />

            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">Install app</span>
              <InstallAppButton variant="button" />
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
