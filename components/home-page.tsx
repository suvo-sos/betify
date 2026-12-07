"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletPicker } from "@/components/wallet-picker";
import { AiChat02Icon, AntennaIcon, ArtificialIntelligence01Icon, BankIcon, BatteryCharging01Icon, Bitcoin01Icon, Car01Icon, ChipIcon, CloudIcon, CpuIcon, DiamondIcon, EnergyIcon, GlobalIcon, GridViewIcon, HealthIcon, LaptopIcon, LayoutAlignRightIcon, Logout01Icon, Moon02Icon, News01Icon, RefreshIcon, Settings01Icon, ShoppingBag01Icon, Sun01Icon, Target01Icon, Wallet01Icon } from "@hugeicons/core-free-icons";
import { ChevronDownIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { AiSidebar } from "@/components/ai-sidebar";
import { CommandBar, type CommandAction } from "@/components/command-bar";

import { SettingsPanel } from "@/components/settings-panel";
import { useBetifyPaper } from "@/lib/betify-paper";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import { StockSearch } from "@/components/stock-search";
import { PredictionMarkets } from "@/components/prediction-markets";
import { BeliefAgent } from "@/components/belief-agent";
import { PositionsView } from "@/components/positions-view";
import { ConvictionBoard } from "@/components/conviction-board";
import { NewsWirePanel, TIME_RANGES } from "@/components/news-wire-panel";
import { INDUSTRIES } from "@/app/api/news/wire/route";
import { PriceAlertsEngine } from "@/components/price-alerts-engine";
import { HugeIcon } from "@/components/huge-icon";
import { stockBySymbol, type Stock } from "@/lib/stocks";
import { cn } from "@/lib/utils";
import { getSyncedValue, initSyncedState, setSyncedValue } from "@/lib/app-state";
import { useRouter } from "next/navigation";
import { Space_Grotesk } from "next/font/google";

const spaceGrotesk = Space_Grotesk({ subsets: ["latin"], weight: ["700"] });

type View = "predictions" | "belief" | "positions" | "canvas" | "news";

const APP_STATE_KEY = "stock-app-state";

type PersistedAppState = {
  view?: View;
  aiAttachment?: { title: string; link: string; publisher?: string; publishedAt?: number | null; preview?: string } | null;
};

export default function Home() {
  const router = useRouter();
  const { connected, publicKey, wallet, disconnect } = useWallet();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [view, setView] = useState<View>("predictions");
  // Entry gate: if this device hasn't entered via /login yet, send
  // them there. /login sets betify-entered and sends them back.
  // enteredChecked gates the render below so the home UI never flashes
  // for a frame before the redirect fires.
  const [enteredChecked, setEnteredChecked] = useState(false);
  useEffect(() => {
    // Only open the gate when this device HAS entered. When it has
    // not, keep rendering null while the redirect to /login runs — the
    // old `finally { setEnteredChecked(true) }` opened the gate even
    // for a redirecting user, so Predictions flashed for a frame
    // before the navigation landed.
    let entered = false;
    try {
      entered = localStorage.getItem("betify-entered") === "1";
    } catch {
      entered = false;
    }
    if (!entered) {
      router.replace("/login");
      return;
    }
    setEnteredChecked(true);
  }, [router]);
  // News region (India / USA / Hong Kong / China) and a refresh signal
  // the header Refresh button bumps to reload the wire.
  const [newsRegion, setNewsRegion] = useState("india");
  const [newsRefresh, setNewsRefresh] = useState(0);
  // News filters: posting-time range, and one active stock or industry
  // (either overrides the region wire until cleared).
  const [newsTimeRange, setNewsTimeRange] = useState("all");
  const [newsSymbol, setNewsSymbol] = useState<Stock | null>(null);
  const [newsIndustry, setNewsIndustry] = useState<string | null>(null);
  const [aiAttachment, setAiAttachment] = useState<{ title: string; link: string; publisher?: string; publishedAt?: number | null; preview?: string } | null>(null);
  const appStateLoadedRef = useRef(false);
  const appStateJustLoadedRef = useRef(false);
  // True once the user has picked a view after mount. The post-sync
  // restore must not yank the view back to a stale D1 value after the
  // user already navigated (e.g. tapping Paper trading then having the
  // view snap back to Predictions when the sync lands).
  const viewTouchedRef = useRef(false);
  const [syncedReady, setSyncedReady] = useState(false);
  const themeRef = useRef<string | undefined>(undefined);
  // Market PDA the conviction board asked Predictions to open.
  const [focusPda, setFocusPda] = useState<string | null>(null);
  const { theme, resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [cmdOpen, setCmdOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // AI chat is one instance, opened from the header icon or the sidebar row.
  const [aiOpen, setAiOpen] = useState(false);
  const { paperUsdc } = useBetifyPaper();
  const paperTotalUsd = paperUsdc;
  const fmtUsdShort = (n: number) =>
    `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  // Board card tapped → open that market in Predictions (trade dialog).
  const openBoardMarket = useCallback((pda: string) => {
    setFocusPda(pda);
    setView("predictions");
  }, []);
  const consumeFocus = useCallback(() => setFocusPda(null), []);


  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

  // Read the persisted app/canvas state from the synced store
  // (localStorage cache; D1 wins once initSyncedState() resolves) and
  // apply it to state. `first` marks the initial mount read, which the
  // save effects must skip once so they don't re-post what was loaded.
  const applyStoredState = useCallback((first: boolean) => {
    if (first) {
      appStateJustLoadedRef.current = true;
    }
    try {
      const appRaw = getSyncedValue(APP_STATE_KEY);
      if (appRaw) {
        const parsed = JSON.parse(appRaw) as PersistedAppState;
        if (parsed && typeof parsed === "object") {
          // A persisted "terminal" view (from before the Terminal view was
          // removed) is not in the whitelist, so it falls back to the
          // default Predictions view. On the post-sync call (first=false)
          // skip the restore if the user already picked a view, or the
          // sync would yank it back to a stale D1 value.
          if (
            (first || !viewTouchedRef.current) &&
            (parsed.view === "predictions" || parsed.view === "belief" || parsed.view === "positions" || parsed.view === "canvas" || parsed.view === "news")
          ) setView(parsed.view);
          if (parsed.aiAttachment === null || typeof parsed.aiAttachment === "object") setAiAttachment(parsed.aiAttachment ?? null);
        }
      }
    } catch {
      // ignore corrupt storage
    } finally {
      appStateLoadedRef.current = true;
    }
  }, []);

  useEffect(() => {
    // Fast path: render from the local cache immediately, then re-apply
    // once D1 has loaded (D1 wins on a device whose cache is stale or
    // empty). initSyncedState() is idempotent; this is the one call that
    // starts the sync for the app.
    applyStoredState(true);
    let cancelled = false;
    void initSyncedState().then(() => {
      if (cancelled) return;
      applyStoredState(false);
      setSyncedReady(true);
      // Theme: next-themes only reads localStorage on mount, so a D1
      // theme that differs from this device's needs an explicit setTheme.
      const d1Theme = getSyncedValue("theme");
      if (d1Theme === "light" || d1Theme === "dark" || d1Theme === "terminal" || d1Theme === "system") {
        if (d1Theme !== themeRef.current) setTheme(d1Theme);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [applyStoredState, setTheme]);

  // Sync theme changes to D1. Gated on the synced store having loaded:
  // otherwise the mount-time write would race initSyncedState()'s GET
  // and could overwrite the D1 theme with this device's stale one.
  // next-themes still owns the localStorage write, so the theme keeps
  // working offline.
  useEffect(() => {
    if (!syncedReady || typeof theme !== "string") return;
    setSyncedValue("theme", theme);
  }, [theme, syncedReady]);

  useEffect(() => {
    if (!appStateLoadedRef.current) return;
    if (appStateJustLoadedRef.current) {
      appStateJustLoadedRef.current = false;
      return;
    }
    // Any view change after the initial restore is the user navigating.
    viewTouchedRef.current = true;
    try {
      const state: PersistedAppState = {
        view,
        aiAttachment,
      };
      setSyncedValue(APP_STATE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage errors
    }
  }, [view, aiAttachment]);

  // The Terminal view is gone; opening a stock now shows its news.
  // (Used by the command bar's "Open news".)
  const openStockNews = useCallback((stock: Stock) => {
    setNewsSymbol(stock);
    setNewsIndustry(null);
    setView("news");
  }, []);

  const handleCommandAction = useCallback((a: CommandAction) => {
    const stock: Stock =
      stockBySymbol(a.symbol) ??
      {
        symbol: a.symbol,
        name: a.name ?? a.symbol,
        exchange: "—",
        market: "Other" as const,
        currency: "USD",
        domain: "",
      };
    if (a.type === "news") openStockNews(stock);
  }, [openStockNews]);

  const VIEWS: Array<{ id: View; label: string; icon: React.ReactNode }> = [
    { id: "predictions", label: "Predictions", icon: <HugeIcon icon={Target01Icon} size={21} /> },
    { id: "belief", label: "Belief", icon: <HugeIcon icon={ArtificialIntelligence01Icon} size={21} /> },
    { id: "positions", label: "Positions", icon: <HugeIcon icon={Wallet01Icon} size={21} /> },
    { id: "canvas", label: "Canvas", icon: <HugeIcon icon={GridViewIcon} size={21} /> },
    { id: "news", label: "News", icon: <HugeIcon icon={News01Icon} size={21} /> },
  ];

  // Industry → HugeIcon, shown in the News industry dropdown.
  const INDUSTRY_ICONS: Record<string, typeof LaptopIcon> = {
    technology: LaptopIcon,
    banking: BankIcon,
    energy: EnergyIcon,
    healthcare: HealthIcon,
    auto: Car01Icon,
    fmcg: ShoppingBag01Icon,
    telecom: AntennaIcon,
    metals: DiamondIcon,
    ai: ArtificialIntelligence01Icon,
    aihardware: CpuIcon,
    semiconductors: ChipIcon,
    cloud: CloudIcon,
    ev: BatteryCharging01Icon,
    crypto: Bitcoin01Icon,
  };

  const NEWS_REGIONS = [
    ["india", "India"],
    ["usa", "USA"],
    ["hongkong", "Hong Kong"],
    ["china", "China"],
  ] as const;

  // News header controls: region dropdown + Refresh. The wire itself has
  // no header anymore, so these live here and the news gets the full page.
  const newsControl = (
    <div className="inline-flex items-center gap-1.5">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            className="h-8 rounded-md border border-border bg-card px-2 text-xs shadow-sm"
            aria-label="News region"
          >
            <HugeIcon icon={GlobalIcon} size={16} />
            {NEWS_REGIONS.find(([id]) => id === newsRegion)?.[1] ?? "India"}
            <ChevronDownIcon className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-40">
          <DropdownMenuGroup>
            {NEWS_REGIONS.map(([id, label]) => (
              <DropdownMenuItem key={id} onClick={() => setNewsRegion(id)}>
                {label}
                {newsRegion === id ? <span className="ml-auto text-xs text-muted-foreground">✓</span> : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <button
        type="button"
        aria-label="Refresh news"
        title="Refresh news"
        onClick={() => setNewsRefresh((n) => n + 1)}
        className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-sm transition-colors hover:bg-secondary"
      >
        <HugeIcon icon={RefreshIcon} size={18} />
      </button>
    </div>
  );


  const currentView = VIEWS.find((v) => v.id === view) ?? VIEWS[0];

  // Blank until the entry check above has run — rendering the home UI
  // first and redirecting after is the flash Suvo reported.
  if (!enteredChecked) return null;

  return (
    <main className="flex min-h-dvh flex-col bg-background text-foreground">
      <header className="flex h-[53px] shrink-0 items-center gap-1.5 border-b border-foreground/20 px-2 sm:gap-2 sm:px-3">
        <div className="hidden shrink-0 items-center gap-0.5 lg:flex">
          <button
            type="button"
            aria-label="Open menu"
            title="Menu"
            onClick={() => setMenuOpen(true)}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-foreground transition-colors hover:bg-secondary"
          >
            <HugeIcon icon={LayoutAlignRightIcon} size={18} />
          </button>
          <span aria-hidden="true" className="shrink-0 text-base font-light text-muted-foreground/70">/</span>
          <span className="shrink-0 text-base font-semibold">
            {currentView.label}
          </span>
        </div>
        <div className="ml-auto hidden shrink-0 items-center gap-1.5 sm:gap-2 lg:flex">
          {view === "news" && newsControl}
          <button
            type="button"
            aria-label={mounted && resolvedTheme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-foreground transition-colors hover:bg-secondary"
          >
            {mounted ? (
              <HugeIcon icon={resolvedTheme === "dark" ? Sun01Icon : Moon02Icon} size={18} />
            ) : (
              <span className="h-4 w-4" />
            )}
          </button>
          {!connected ? (
            <button
              type="button"
              aria-label="Open paper trading"
              title="Paper trading"
              onClick={() => setView("positions")}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-zinc-900 bg-zinc-900 px-2 text-xs font-medium text-white shadow-sm transition-colors hover:bg-zinc-800 dark:border-zinc-300 dark:bg-white dark:text-zinc-900 dark:hover:bg-zinc-100"
            >
              {fmtUsdShort(paperTotalUsd)}
            </button>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-1 items-center gap-2 lg:hidden">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold">
            {currentView.icon}
            <span className="truncate">{currentView.label}</span>
          </span>
          <div className="min-w-0 flex-1" />
          {view === "news" && newsControl}
          <button
            type="button"
            aria-label="Open menu"
            onClick={() => setMenuOpen(true)}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-sm transition-colors hover:bg-secondary"
          >
            <HugeIcon icon={LayoutAlignRightIcon} size={18} />
          </button>
        </div>
      </header>
      <PriceAlertsEngine />
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {view === "predictions" ? (
          <PredictionMarkets focusPda={focusPda} onFocusConsumed={consumeFocus} />
        ) : view === "belief" ? (
          <BeliefAgent onNavigate={(v) => setView(v)} />
        ) : view === "positions" ? (
          <PositionsView onNavigate={(v) => setView(v)} />
        ) : view === "canvas" ? (
          <ConvictionBoard
            onOpenMarket={openBoardMarket}
            onBrowseMarkets={() => setView("predictions")}
          />
        ) : view === "news" ? (
          <div className="h-full overflow-y-auto bg-background px-2 py-3 sm:px-4">
            <div className="mx-auto w-full max-w-5xl">
              <div className="mb-2 flex flex-wrap items-center gap-1.5 px-1">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="outline"
                      className="h-7 rounded-md border border-border bg-card px-2 text-xs shadow-sm"
                      aria-label="News time range"
                    >
                      {TIME_RANGES.find(([id]) => id === newsTimeRange)?.[1] ?? "Latest"}
                      <ChevronDownIcon className="size-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-44">
                    <DropdownMenuGroup>
                      {TIME_RANGES.map(([id, label]) => (
                        <DropdownMenuItem key={id} onClick={() => setNewsTimeRange(id)}>
                          {label}
                          {newsTimeRange === id ? <span className="ml-auto text-xs text-muted-foreground">✓</span> : null}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="outline"
                      className="h-7 rounded-md border border-border bg-card px-2 text-xs shadow-sm"
                      aria-label="News industry"
                    >
                      {newsIndustry && INDUSTRY_ICONS[newsIndustry] ? (
                        <HugeIcon icon={INDUSTRY_ICONS[newsIndustry]} size={14} />
                      ) : null}
                      {newsIndustry
                        ? INDUSTRIES.find(([id]) => id === newsIndustry)?.[1] ?? newsIndustry
                        : "Industry"}
                      <ChevronDownIcon className="size-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-44">
                    <DropdownMenuGroup>
                      {INDUSTRIES.map(([id, label]) => {
                        const Icon = INDUSTRY_ICONS[id];
                        return (
                          <DropdownMenuItem
                            key={id}
                            onClick={() => {
                              setNewsIndustry(id);
                              setNewsSymbol(null);
                            }}
                          >
                            {Icon ? <HugeIcon icon={Icon} size={14} className="text-muted-foreground" /> : null}
                            {label}
                            {newsIndustry === id ? <span className="ml-auto text-xs text-muted-foreground">✓</span> : null}
                          </DropdownMenuItem>
                        );
                      })}
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
                <StockSearch
                  onAdd={(stock) => {
                    setNewsSymbol(stock);
                    setNewsIndustry(null);
                  }}
                />
                {newsSymbol ? (
                  <span className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-card px-2 text-xs font-medium shadow-sm">
                    {newsSymbol.symbol}
                    <button
                      type="button"
                      aria-label="Clear stock filter"
                      onClick={() => setNewsSymbol(null)}
                      className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                    >
                      ×
                    </button>
                  </span>
                ) : null}
                {(newsSymbol || newsIndustry) && (
                  <button
                    type="button"
                    onClick={() => {
                      setNewsSymbol(null);
                      setNewsIndustry(null);
                    }}
                    className="inline-flex h-7 items-center rounded-md border border-border bg-card px-2 text-xs text-muted-foreground shadow-sm hover:text-foreground"
                  >
                    Clear
                  </button>
                )}
              </div>
              <NewsWirePanel
                region={newsRegion}
                refreshSignal={newsRefresh}
                timeRange={newsTimeRange}
                symbol={newsSymbol ? newsSymbol.symbol : null}
                symbolName={newsSymbol ? newsSymbol.name : ""}
                industry={newsIndustry}
              />
            </div>
          </div>
        ) : (
          <PredictionMarkets />
        )}
      </div>
      <SettingsPanel open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <CommandBar open={cmdOpen} onClose={() => setCmdOpen(false)} onAction={handleCommandAction} />

      <AiSidebar open={aiOpen} onOpenChange={setAiOpen} hideTrigger attachment={aiAttachment} onClearAttachment={() => setAiAttachment(null)} />
      <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetContent side="left" showCloseButton={false} className="w-64 max-w-[80vw] gap-0 p-0 sm:max-w-[80vw]">
          <SheetHeader className="flex h-[53px] shrink-0 items-center border-b px-4 py-0">
            <SheetTitle className={cn(spaceGrotesk.className, "flex w-full translate-y-1.5 items-center gap-2 text-[1.3rem] font-bold tracking-tight")}>
              <img src="/betify-mark-blue.svg" alt="" className="h-6 w-6" />
              Betify
              <button
                type="button"
                aria-label="Close menu"
                onClick={() => setMenuOpen(false)}
                className="-mr-2 ml-auto inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              >
                <HugeIcon icon={LayoutAlignRightIcon} size={18} />
              </button>
            </SheetTitle>
          </SheetHeader>
          <ScrollArea className="min-h-0 flex-1">
            <div className="p-2">
              {/* Views as a list with labels — full-width rows, even and easy to tap. */}
              <div className="grid gap-0.5">
                {VIEWS.map((v) => (
                  <Button
                    key={v.id}
                    type="button"
                    variant={view === v.id ? "secondary" : "ghost"}
                    className="h-[3.25rem] justify-start gap-3 rounded-xl px-3 text-[1.1375rem]"
                    onClick={() => {
                      setView(v.id);
                      setMenuOpen(false);
                    }}
                  >
                    {v.icon}
                    {v.label}
                  </Button>
                ))}
              </div>
              <Separator className="my-2" />
              {/* Options, close together. */}
              <div className="grid gap-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  className="h-[3.25rem] justify-start gap-3 rounded-xl px-3 text-[1.1375rem]"
                  onClick={() => {
                    setAiOpen(true);
                    setMenuOpen(false);
                  }}
                >
                  <HugeIcon icon={AiChat02Icon} size={27} />
                  AI assistant
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="h-[3.25rem] justify-start gap-3 rounded-xl px-3 text-[1.1375rem]"
                  onClick={() => {
                    setSettingsOpen(true);
                    setMenuOpen(false);
                  }}
                >
                  <HugeIcon icon={Settings01Icon} size={27} />
                  Settings
                </Button>
              </div>
              {!connected ? (
                <>
                  <Separator className="my-2" />
                  {/* Paper trading at the bottom. */}
                  <Button
                    type="button"
                    variant="outline"
                    className="h-[3.25rem] w-full justify-between rounded-xl px-3 text-[1.1375rem]"
                    onClick={() => {
                      setView("positions");
                      setMenuOpen(false);
                    }}
                  >
                    <span>Paper trading</span>
                    <Badge variant="secondary">{fmtUsdShort(paperTotalUsd)}</Badge>
                  </Button>
                </>
              ) : null}
            </div>
          </ScrollArea>
          {/* Account — pinned to the bottom of the drawer. Shows the
              connected wallet's name + address, or Connect Wallet. */}
          <div className="shrink-0 border-t px-3 py-3">
            {connected && publicKey ? (
              <div className="flex items-center gap-3">
                {wallet?.adapter.icon ? (
                  <img
                    src={wallet.adapter.icon}
                    alt={`${wallet.adapter.name} icon`}
                    className="h-9 w-9 shrink-0 rounded-lg"
                  />
                ) : null}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold">
                    {wallet?.adapter.name ?? "Wallet"}
                  </div>
                  <div className="truncate font-mono text-xs text-muted-foreground">
                    {publicKey.toBase58().slice(0, 4)}…
                    {publicKey.toBase58().slice(-4)}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="shrink-0"
                  aria-label="Disconnect wallet"
                  onClick={() => setDisconnectOpen(true)}
                >
                  <HugeIcon icon={Logout01Icon} size={20} />
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                className="h-10 w-full rounded-xl"
                onClick={() => {
                  setMenuOpen(false);
                  setPickerOpen(true);
                }}
              >
                Connect Wallet
              </Button>
            )}
          </div>
        </SheetContent>
      </Sheet>
      <WalletPicker
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onConnected={() => setPickerOpen(false)}
      />
      <Dialog open={disconnectOpen} onOpenChange={setDisconnectOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <HugeIcon icon={Logout01Icon} size={22} />
              Disconnect wallet?
            </DialogTitle>
            <DialogDescription>
              Disconnect {wallet?.adapter.name ?? "your wallet"}
              {publicKey
                ? ` (${publicKey.toBase58().slice(0, 4)}…${publicKey.toBase58().slice(-4)})`
                : ""}
              ? You&apos;ll need to reconnect to see your wallet.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDisconnectOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="default"
              onClick={() => {
                setDisconnectOpen(false);
                disconnect();
              }}
            >
              Disconnect
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  );
}
