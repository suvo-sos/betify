"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletPicker } from "@/components/wallet-picker";
import { useErrorToasts } from "@/components/error-toasts";
import { AiChat02Icon, AntennaIcon, ArtificialIntelligence01Icon, BankIcon, BatteryCharging01Icon, Bitcoin01Icon, Bookmark01Icon, Car01Icon, ChartLineData01Icon, ChipIcon, CleanIcon, CloudIcon, CommandLineIcon, CpuIcon, DiamondIcon, EnergyIcon, GlobalIcon, GridViewIcon, HealthIcon, LaptopIcon, LayoutAlignRightIcon, Moon02Icon, News01Icon, RefreshIcon, Search01Icon, Settings01Icon, ShoppingBag01Icon, Sun01Icon, Target01Icon, Wallet01Icon } from "@hugeicons/core-free-icons";
import { ChevronDownIcon, Loader2Icon } from "lucide-react";
import { useTheme } from "next-themes";
import { AiSidebar } from "@/components/ai-sidebar";
import { SavedStocksPanel } from "@/components/saved-stocks-panel";
import { CommandBar, type CommandAction } from "@/components/command-bar";
import { PaperTradingPanel } from "@/components/paper-trading-panel";
import { SettingsPanel } from "@/components/settings-panel";
import { formatInrCompact, usePaperAccount } from "@/lib/paper-trading";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import { StockSearch } from "@/components/stock-search";
import { CoinSearch } from "@/components/coin-search";
import { CoinsHome } from "@/components/coins-home";
import { PredictionMarkets } from "@/components/prediction-markets";
import { BeliefAgent } from "@/components/belief-agent";
import { PerpsTrading } from "@/components/perps-trading";
import { PositionsView } from "@/components/positions-view";
import { TerminalCanvas, type PlacedCard } from "@/components/terminal-canvas";
import { TerminalChart, type TF } from "@/components/terminal-chart";
import { TerminalView } from "@/components/terminal-view";
import { MarketsView } from "@/components/markets-view";
import { NewsWirePanel, TIME_RANGES } from "@/components/news-wire-panel";
import { INDUSTRIES } from "@/app/api/news/wire/route";
import { PriceAlertsEngine } from "@/components/price-alerts-engine";
import { HugeIcon } from "@/components/huge-icon";
import { InstallAppButton } from "@/components/install-app-button";
import { stockBySymbol, type Stock } from "@/lib/stocks";
import { loadAddedCoins, saveAddedCoins, type AddedCoin } from "@/lib/coins";
import { useSavedStocks } from "@/lib/saved-stocks";
import { cn } from "@/lib/utils";
import { getSyncedValue, initSyncedState, setSyncedValue } from "@/lib/app-state";
import { useTouchLayout } from "@/lib/use-touch-layout";
import { useRouter } from "next/navigation";
import { Space_Grotesk } from "next/font/google";

const spaceGrotesk = Space_Grotesk({ subsets: ["latin"], weight: ["700"] });

type View = "home" | "predictions" | "belief" | "perps" | "positions" | "canvas" | "chart" | "terminal" | "markets" | "news";

const APP_STATE_KEY = "stock-app-state";
const RAFTA_CACHE_KEY = "stock-rafta-cache";

type PersistedAppState = {
  view?: View;
  chartSymbol?: string;
  chartTf?: TF;
  raftaRange?: TF;
  terminalSymbol?: string;
  chartNews?: Array<{ title: string; link: string; publisher: string; publishedAt: number | null; preview: string }>;
  chartFinancials?: Array<{ period: string; endDate: number | null; totalRevenue: number | null; grossProfit: number | null; netIncome: number | null; operatingIncome: number | null }>;
  aiAttachment?: { title: string; link: string; publisher?: string; publishedAt?: number | null; preview?: string } | null;
};

export default function Home() {
  const { pushError } = useErrorToasts();
  const router = useRouter();
  const { connected, publicKey, wallet, disconnect } = useWallet();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [view, setView] = useState<View>("home");
  // Coins the user added to the Home list from the header search bar.
  // Persisted in localStorage; CoinsHome prices them via /api/coins?extra=.
  const [addedCoins, setAddedCoins] = useState<AddedCoin[]>(() => loadAddedCoins());
  useEffect(() => {
    saveAddedCoins(addedCoins);
  }, [addedCoins]);
  // Entry gate: if this device hasn't entered via /login yet, send
  // them there. /login sets tiger-trade-entered and sends them back.
  useEffect(() => {
    try {
      if (localStorage.getItem("tiger-trade-entered") !== "1") {
        router.replace("/login");
      }
    } catch {
      router.replace("/login");
    }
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
  const [chartSymbol, setChartSymbol] = useState("AAPL");
  // The full stock for the chart (name/exchange/domain), so the chart
  // header and Save use the real details even for searched stocks that
  // aren't in the bundled list. Falls back to stockBySymbol(symbol).
  const [chartStock, setChartStock] = useState<Stock | null>(null);
  const [chartTf, setChartTf] = useState<TF>("1Y");
  const [raftaRange, setRaftaRange] = useState<TF>("1D");
  const [raftaLoading, setRaftaLoading] = useState(false);
  const [chartNews, setChartNews] = useState<Array<{ title: string; link: string; publisher: string; publishedAt: number | null; preview: string }>>([]);
  const [chartFinancials, setChartFinancials] = useState<Array<{ period: string; endDate: number | null; totalRevenue: number | null; grossProfit: number | null; netIncome: number | null; operatingIncome: number | null }>>([]);
  const [aiAttachment, setAiAttachment] = useState<{ title: string; link: string; publisher?: string; publishedAt?: number | null; preview?: string } | null>(null);
  const [terminalSymbol, setTerminalSymbol] = useState("AAPL");
  const [placed, setPlaced] = useState<PlacedCard[]>([]);
  const [clearSignal, setClearSignal] = useState(0);
  const zRef = useRef(10);
  const countRef = useRef(0);
  const loadedRef = useRef(false);
  const justLoadedRef = useRef(false);
  const appStateLoadedRef = useRef(false);
  const appStateJustLoadedRef = useRef(false);
  const [syncedReady, setSyncedReady] = useState(false);
  const themeRef = useRef<string | undefined>(undefined);
  const restoredRaftaKeyRef = useRef<string | null>(null);
  const domainResolveRef = useRef<Set<string>>(new Set());
  const { theme, resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paperOpen, setPaperOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // AI chat is one instance, opened from the header icon or the sidebar row.
  const [aiOpen, setAiOpen] = useState(false);
  const [savedOpen, setSavedOpen] = useState(false);
  const { account, totalInr, refreshPrices } = usePaperAccount();
  const [savedStocks] = useSavedStocks();
  const isTouchLayout = useTouchLayout();

  // The menu is mobile-only: close it if the viewport grows to desktop.
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = () => {
      if (mq.matches) setMenuOpen(false);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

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
      justLoadedRef.current = true;
      appStateJustLoadedRef.current = true;
    }
    try {
      const raw = getSyncedValue("stock-canvas-placed");
      if (raw) {
        const parsed = JSON.parse(raw) as PlacedCard[];
        if (Array.isArray(parsed)) {
          setPlaced(parsed);
          countRef.current = parsed.length;
          zRef.current = parsed.reduce((max, c) => Math.max(max, c.z ?? 10), 10);
        }
      }
      const appRaw = getSyncedValue(APP_STATE_KEY);
      if (appRaw) {
        const parsed = JSON.parse(appRaw) as PersistedAppState;
        if (parsed && typeof parsed === "object") {
          const nextSymbol = typeof parsed.chartSymbol === "string" && parsed.chartSymbol ? parsed.chartSymbol : "AAPL";
          const nextRange = typeof parsed.raftaRange === "string" ? (parsed.raftaRange as TF) : "1D";
          if (parsed.view === "home" || parsed.view === "predictions" || parsed.view === "belief" || parsed.view === "perps" || parsed.view === "positions" || parsed.view === "canvas" || parsed.view === "chart" || parsed.view === "terminal" || parsed.view === "markets" || parsed.view === "news") setView(parsed.view);
          if (typeof parsed.chartSymbol === "string" && parsed.chartSymbol) setChartSymbol(parsed.chartSymbol);
          if (typeof parsed.chartTf === "string") setChartTf(parsed.chartTf as TF);
          if (typeof parsed.raftaRange === "string") setRaftaRange(parsed.raftaRange as TF);
          if (typeof parsed.terminalSymbol === "string" && parsed.terminalSymbol) setTerminalSymbol(parsed.terminalSymbol);
          if (Array.isArray(parsed.chartNews)) setChartNews(parsed.chartNews);
          if (Array.isArray(parsed.chartFinancials)) setChartFinancials(parsed.chartFinancials);
          if (parsed.aiAttachment === null || typeof parsed.aiAttachment === "object") setAiAttachment(parsed.aiAttachment ?? null);
          if (Array.isArray(parsed.chartNews) || Array.isArray(parsed.chartFinancials)) {
            restoredRaftaKeyRef.current = `${nextSymbol}::${nextRange}`;
          }
        }
      }
    } catch {
      // ignore corrupt storage
    } finally {
      loadedRef.current = true;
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
    const key = `${chartSymbol}::${raftaRange}`;
    if (restoredRaftaKeyRef.current === key) {
      restoredRaftaKeyRef.current = null;
      return;
    }
    try {
      const raw = getSyncedValue(RAFTA_CACHE_KEY);
      const cache = raw ? (JSON.parse(raw) as Record<string, { news: Array<{ title: string; link: string; publisher: string; publishedAt: number | null; preview: string }>; financials: Array<{ period: string; endDate: number | null; totalRevenue: number | null; grossProfit: number | null; netIncome: number | null; operatingIncome: number | null }> }>) : {};
      const hit = cache[key];
      if (hit && Array.isArray(hit.news) && Array.isArray(hit.financials)) {
        setChartNews(hit.news);
        setChartFinancials(hit.financials);
        return;
      }
    } catch {
      // ignore cache errors
    }
    setChartNews([]);
    setChartFinancials([]);
  }, [chartSymbol, raftaRange]);

  useEffect(() => {
    if (!loadedRef.current) return;
    if (justLoadedRef.current) {
      justLoadedRef.current = false;
      return;
    }
    try {
      setSyncedValue("stock-canvas-placed", JSON.stringify(placed));
    } catch {
      // ignore storage errors
    }
  }, [placed]);

  useEffect(() => {
    if (!appStateLoadedRef.current) return;
    if (appStateJustLoadedRef.current) {
      appStateJustLoadedRef.current = false;
      return;
    }
    try {
      const state: PersistedAppState = {
        view,
        chartSymbol,
        chartTf,
        raftaRange,
        terminalSymbol,
        chartNews,
        chartFinancials,
        aiAttachment,
      };
      setSyncedValue(APP_STATE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage errors
    }
  }, [view, chartSymbol, chartTf, raftaRange, terminalSymbol, chartNews, chartFinancials, aiAttachment]);

  useEffect(() => {
    const missing = placed.filter((c) => !c.stock.domain && !domainResolveRef.current.has(c.stock.symbol));
    if (missing.length === 0) return;
    for (const c of missing) {
      domainResolveRef.current.add(c.stock.symbol);
      void fetch(`/api/stock-domain?symbol=${encodeURIComponent(c.stock.symbol)}&name=${encodeURIComponent(c.stock.name)}`)
        .then((r) => r.json().catch(() => null))
        .then((data) => {
          const domain = typeof (data as { domain?: string } | null)?.domain === "string" ? ((data as { domain: string }).domain || "").trim() : "";
          if (!domain) return;
          setPlaced((prev) => prev.map((p) => (p.stock.symbol === c.stock.symbol && !p.stock.domain ? { ...p, stock: { ...p.stock, domain } } : p)));
        })
        .catch(() => {});
    }
  }, [placed]);

  const addStock = useCallback((stock: Stock) => {
    setPlaced((prev) => {
      if (prev.some((c) => c.stock.symbol === stock.symbol)) return prev;
      countRef.current += 1;
      zRef.current += 1;
      const n = countRef.current;
      // Phones and tablets stack new stocks in one column: the 4-column
      // grid puts cards 2-4 off-screen on a narrow screen.
      const x = isTouchLayout ? 48 : 48 + ((n - 1) % 4) * 240;
      const y = isTouchLayout ? 64 + (n - 1) * 88 : 64 + Math.floor((n - 1) / 4) * 88;
      return [...prev, { id: `${stock.symbol}-${Date.now()}`, stock, x, y, z: zRef.current }];
    });
  }, [isTouchLayout]);

  // Add a coin to the Home list from the header search bar (deduped).
  const addCoin = useCallback((coin: AddedCoin) => {
    setAddedCoins((prev) =>
      prev.some((c) => c.yahooSymbol === coin.yahooSymbol) ? prev : [...prev, coin],
    );
  }, []);

  // Home header search bar (pill trigger for the CoinSearch dialog).
  const homeSearchBar = (widthClass: string) => (
    <span
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-full border border-border bg-card px-2.5 text-xs text-muted-foreground shadow-sm",
        widthClass,
      )}
    >
      <HugeIcon icon={Search01Icon} size={14} className="shrink-0" />
      <span className="truncate">Search coins…</span>
    </span>
  );

  const clearCanvas = useCallback(() => {
    setPlaced([]);
    countRef.current = 0;
    setClearSignal((n) => n + 1);
  }, []);

  const openChart = useCallback((stock: Stock) => {
    setChartSymbol(stock.symbol);
    setChartStock(stock);
    setView("chart");
  }, []);

  const openTerminal = useCallback((stock: Stock) => {
    setTerminalSymbol(stock.symbol);
    setView("terminal");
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
    if (a.type === "chart") openChart(stock);
    else if (a.type === "terminal" || a.type === "news" || a.type === "financials") openTerminal(stock);
    else if (a.type === "add") {
      addStock(stock);
      setView("canvas");
    }
  }, [openChart, openTerminal, addStock]);

  const runRafta = useCallback(async () => {
    if (raftaLoading) return;
    setChartTf(raftaRange);
    setRaftaLoading(true);
    setChartNews([]);
    setChartFinancials([]);
    const rangeMsMap: Record<string, number | null> = { "1D": 86400000, "1W": 7*86400000, "1M": 30*86400000, "2M": 60*86400000, "3M": 90*86400000, "4M": 120*86400000, "5M": 150*86400000, "6M": 180*86400000, "1Y": 365*86400000, "5Y": 5*365*86400000, "MAX": null };
    const ms = rangeMsMap[raftaRange] ?? null;
    const cutoff = ms ? Date.now() - ms : null;
    let nextNews: Array<{ title: string; link: string; publisher: string; publishedAt: number | null; preview: string }> = [];
    let nextFinancials: Array<{ period: string; endDate: number | null; totalRevenue: number | null; grossProfit: number | null; netIncome: number | null; operatingIncome: number | null }> = [];
    let gotNews = false;
    let gotFinancials = false;
    try {
      const [newsRes, finRes] = await Promise.all([
        fetch(`/api/news?symbol=${encodeURIComponent(chartSymbol)}&range=${encodeURIComponent(raftaRange)}&name=${encodeURIComponent(stockBySymbol(chartSymbol)?.name || "")}`),
        fetch(`/api/financials?symbol=${encodeURIComponent(chartSymbol)}`),
      ]);

      // Financials
      const finData = (await finRes.json().catch(() => null)) as { items?: Array<{ period: string; endDate: number | null; totalRevenue: number | null; grossProfit: number | null; netIncome: number | null; operatingIncome: number | null }>; error?: string } | null;
      if (finRes.ok) {
        nextFinancials = (finData?.items ?? []).filter((f) => !cutoff || !f.endDate || f.endDate >= cutoff);
        setChartFinancials(nextFinancials);
        gotFinancials = true;
      } else {
        pushError("Failed to fetch financials", finData?.error || `HTTP ${finRes.status}`);
      }

      // News
      const newsData = (await newsRes.json().catch(() => null)) as { items?: Array<{ title: string; link: string; publisher: string; publishedAt: number | null }>; error?: string } | null;
      if (newsRes.ok) {
        nextNews = (newsData?.items ?? []).map((n) => ({ ...n, preview: "" }));
        setChartNews(nextNews);
        gotNews = true;
        if (nextNews.length === 0) pushError("No news found", `Yahoo returned no news for ${chartSymbol} in the selected range.`);
      } else {
        pushError("Failed to fetch news", newsData?.error || `HTTP ${newsRes.status}`);
      }

      if (gotNews || gotFinancials) {
        try {
          const raw = getSyncedValue(RAFTA_CACHE_KEY);
          const cache = raw ? (JSON.parse(raw) as Record<string, { news: typeof nextNews; financials: typeof nextFinancials }>) : {};
          cache[`${chartSymbol}::${raftaRange}`] = {
            news: gotNews ? nextNews : (cache[`${chartSymbol}::${raftaRange}`]?.news ?? []),
            financials: gotFinancials ? nextFinancials : (cache[`${chartSymbol}::${raftaRange}`]?.financials ?? []),
          };
          setSyncedValue(RAFTA_CACHE_KEY, JSON.stringify(cache));
        } catch {
          // ignore cache errors
        }
      }
    } catch (err) {
      console.error(err);
      pushError("RAFTA failed", err instanceof Error ? err.message : String(err));
    } finally {
      setRaftaLoading(false);
    }
  }, [chartSymbol, raftaLoading, raftaRange, pushError]);

  const terminalStock = stockBySymbol(terminalSymbol) ?? {
    symbol: terminalSymbol,
    name: terminalSymbol,
    exchange: "—",
    market: "Other" as const,
    currency: "USD",
    domain: "",
  };

  const VIEWS: Array<{ id: View; label: string; icon: React.ReactNode }> = [
    { id: "home", label: "Home", icon: <HugeIcon icon={Bitcoin01Icon} size={16} /> },
    { id: "predictions", label: "Predictions", icon: <HugeIcon icon={Target01Icon} size={16} /> },
    { id: "belief", label: "Belief", icon: <HugeIcon icon={ArtificialIntelligence01Icon} size={16} /> },
    { id: "perps", label: "Perps", icon: <HugeIcon icon={BankIcon} size={16} /> },
    { id: "positions", label: "Positions", icon: <HugeIcon icon={Wallet01Icon} size={16} /> },
    { id: "canvas", label: "Canvas", icon: <HugeIcon icon={GridViewIcon} size={16} /> },
    { id: "chart", label: "Chart", icon: <HugeIcon icon={ChartLineData01Icon} size={16} /> },
    { id: "terminal", label: "Terminal", icon: <HugeIcon icon={CommandLineIcon} size={16} /> },
    { id: "markets", label: "Markets", icon: <HugeIcon icon={GlobalIcon} size={16} /> },
    { id: "news", label: "News", icon: <HugeIcon icon={News01Icon} size={16} /> },
  ];

  const tabBtn = (v: View, label: string, icon?: React.ReactNode) =>
    (
      <button
        key={v}
        type="button"
        role="tab"
        aria-selected={view === v}
        aria-label={label}
        onClick={() => setView(v)}
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium leading-none transition-colors sm:px-2.5",
          view === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
        )}
      >
        {icon}
        <span className="hidden lg:inline">{label}</span>
      </button>
    );

  const raftaControl = (
    <div className="inline-flex overflow-hidden rounded-md border border-zinc-300 bg-white shadow-sm">
      <Button
        variant="ghost"
        className="h-6 rounded-none border-0 bg-white px-2.5 text-xs text-black hover:bg-zinc-100 hover:text-black disabled:opacity-100"
        onClick={() => void runRafta()}
        disabled={raftaLoading}
      >
        {raftaLoading && <Loader2Icon className="size-4 animate-spin" />}
        RAFTA
      </Button>
      <div className="w-px bg-zinc-300" />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            className="h-6 rounded-none border-0 bg-white px-1.5 text-black hover:bg-zinc-100 hover:text-black disabled:opacity-100"
            aria-label="RAFTA range options"
            disabled={raftaLoading}
          >
            <ChevronDownIcon className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuGroup>
            {([
              ["1 D", "1D"],
              ["1 week", "1W"],
              ["1 month", "1M"],
              ["2 month", "2M"],
              ["3 month", "3M"],
              ["4 month", "4M"],
              ["5 month", "5M"],
              ["6 month", "6M"],
              ["1 year", "1Y"],
              ["5 year", "5Y"],
              ["Lifetime", "MAX"],
            ] as [string, TF][]).map(([label, value]) => (
              <DropdownMenuItem key={value} onClick={() => setRaftaRange(value)}>
                {label}
                {raftaRange === value ? <span className="ml-auto text-xs text-muted-foreground">✓</span> : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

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
            className="h-7 rounded-md border border-border bg-card px-2 text-xs shadow-sm"
            aria-label="News region"
          >
            <HugeIcon icon={GlobalIcon} size={14} />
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
        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-sm transition-colors hover:bg-secondary"
      >
        <HugeIcon icon={RefreshIcon} size={16} />
      </button>
    </div>
  );

  const chartHolding = useMemo(
    () => account.holdings[chartSymbol.toUpperCase()] ?? null,
    [account.holdings, chartSymbol],
  );
  const chartTrades = useMemo(
    () => account.trades.filter((t) => t.symbol === chartSymbol.toUpperCase()),
    [account.trades, chartSymbol],
  );

  const currentView = VIEWS.find((v) => v.id === view) ?? VIEWS[0];

  return (
    <main className="flex min-h-dvh flex-col bg-background text-foreground">
      <header className="flex h-[34px] shrink-0 items-center gap-1.5 border-b border-border px-2 sm:gap-2 sm:px-3">
        <button
          type="button"
          aria-label={mounted && resolvedTheme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
          className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-sm transition-colors hover:bg-secondary lg:inline-flex"
        >
          {mounted ? (
            <HugeIcon icon={resolvedTheme === "dark" ? Sun01Icon : Moon02Icon} size={16} />
          ) : (
            <span className="h-4 w-4" />
          )}
        </button>
        <button
          type="button"
          aria-label="Open paper trading"
          title="Paper trading"
          onClick={() => setPaperOpen(true)}
          className="hidden h-7 shrink-0 items-center gap-1 rounded-md border border-zinc-300 bg-white px-2 text-xs font-medium text-zinc-900 shadow-sm transition-colors hover:bg-zinc-100 lg:inline-flex"
        >
          {formatInrCompact(totalInr)}
        </button>
        <div className="mx-auto hidden min-w-0 justify-center lg:flex">
          <div className="flex rounded-full border border-border bg-card p-1 shadow-sm" role="tablist" aria-label="View">
            {VIEWS.map((v) => tabBtn(v.id, v.label, v.icon))}
          </div>
        </div>
        <div className="hidden shrink-0 items-center gap-1.5 sm:gap-2 lg:flex">
          {view === "home" && (
            <CoinSearch onAdd={addCoin} trigger={homeSearchBar("w-56")} />
          )}
          {view === "canvas" && (
            <button
              type="button"
              aria-label="Clear all canvas stocks"
              title="Clear all canvas stocks"
              onClick={clearCanvas}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-sm transition-colors hover:bg-secondary"
            >
              <HugeIcon icon={CleanIcon} size={16} />
            </button>
          )}
          {view === "canvas" && <StockSearch onAdd={addStock} />}
          {view === "chart" && raftaControl}
          {view === "news" && newsControl}
          <button
            type="button"
            aria-label="Search and commands"
            title="Search (Ctrl+K)"
            onClick={() => setCmdOpen(true)}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-sm transition-colors hover:bg-secondary"
          >
            <HugeIcon icon={Search01Icon} size={16} />
          </button>
          <button
            type="button"
            aria-label="Open AI assistant"
            title="AI assistant"
            onClick={() => setAiOpen(true)}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-sm transition-colors hover:bg-secondary"
          >
            <HugeIcon icon={AiChat02Icon} size={16} />
          </button>
          <button
            type="button"
            aria-label="Open saved stocks"
            title="Saved stocks"
            onClick={() => setSavedOpen(true)}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-sm transition-colors hover:bg-secondary"
          >
            <HugeIcon icon={Bookmark01Icon} size={16} />
          </button>
          <button
            type="button"
            aria-label="Open settings"
            title="Settings"
            onClick={() => setSettingsOpen(true)}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-sm transition-colors hover:bg-secondary"
          >
            <HugeIcon icon={Settings01Icon} size={16} />
          </button>
        </div>
        <div className="flex min-w-0 flex-1 items-center gap-2 lg:hidden">
          {view === "home" ? (
            <span className={cn(spaceGrotesk.className, "shrink-0 text-base font-bold tracking-tight text-[#F97316]")}>
              Tiger Trade
            </span>
          ) : (
            <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold">
              {currentView.icon}
              <span className="truncate">{currentView.label}</span>
            </span>
          )}
          {view === "home" ? (
            <div className="min-w-0 flex-1">
              <CoinSearch onAdd={addCoin} trigger={homeSearchBar("w-full")} />
            </div>
          ) : (
            <div className="min-w-0 flex-1" />
          )}
          {view === "canvas" && (
            <button
              type="button"
              aria-label="Clear all canvas stocks"
              title="Clear all canvas stocks"
              onClick={clearCanvas}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-sm transition-colors hover:bg-secondary"
            >
              <HugeIcon icon={CleanIcon} size={16} />
            </button>
          )}
          {view === "canvas" && <StockSearch onAdd={addStock} />}
          {view === "chart" && raftaControl}
          {view === "news" && newsControl}
          <button
            type="button"
            aria-label="Open menu"
            onClick={() => setMenuOpen(true)}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-sm transition-colors hover:bg-secondary"
          >
            <HugeIcon icon={LayoutAlignRightIcon} size={16} />
          </button>
        </div>
      </header>
      <PriceAlertsEngine />
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {view === "home" ? (
          <CoinsHome added={addedCoins} />
        ) : view === "predictions" ? (
          <PredictionMarkets />
        ) : view === "belief" ? (
          <BeliefAgent onNavigate={(v) => setView(v)} />
        ) : view === "perps" ? (
          <PerpsTrading />
        ) : view === "positions" ? (
          <PositionsView onNavigate={(v) => setView(v)} />
        ) : view === "canvas" ? (
          <TerminalCanvas placed={placed} setPlaced={setPlaced} onOpenChart={openChart} onOpenTerminal={openTerminal} clearSignal={clearSignal} />
        ) : view === "chart" ? (
          <TerminalChart symbol={chartSymbol} stock={chartStock} tf={chartTf} onTfChange={setChartTf} newsDots={chartNews} financeDots={chartFinancials} onAttachNews={(item) => setAiAttachment(item)} holding={chartHolding} trades={chartTrades} onTrade={refreshPrices} />
        ) : view === "markets" ? (
          <MarketsView
            symbols={placed.map((c) => c.stock.symbol)}
            onSelectSymbol={(s) => {
              setChartSymbol(s);
              setView("chart");
            }}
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
          <TerminalView
            stock={terminalStock}
            placedSymbols={placed.map((c) => c.stock.symbol)}
            onSelect={(s) => setTerminalSymbol(s.symbol)}
            onOpenChart={openChart}
          />
        )}
      </div>
      <SettingsPanel open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <SavedStocksPanel
        open={savedOpen}
        onClose={() => setSavedOpen(false)}
        onAddToCanvas={(stock) => {
          addStock(stock);
          setView("canvas");
        }}
        onOpenNews={(stock) => {
          setNewsSymbol(stock);
          setNewsIndustry(null);
          setView("news");
        }}
        onOpenChart={openChart}
      />
      <CommandBar open={cmdOpen} onClose={() => setCmdOpen(false)} onAction={handleCommandAction} />
      <PaperTradingPanel open={paperOpen} onClose={() => setPaperOpen(false)} defaultSymbol={chartSymbol} />
      <AiSidebar open={aiOpen} onOpenChange={setAiOpen} hideTrigger attachment={aiAttachment} onClearAttachment={() => setAiAttachment(null)} />
      <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetContent side="right" className="w-64 max-w-[80vw] gap-0 p-0 sm:max-w-[80vw] lg:hidden">
          <SheetHeader className="shrink-0 border-b px-4 py-3.5">
            <SheetTitle>Menu</SheetTitle>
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
                    className="h-10 justify-start gap-3 px-3 text-sm"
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
                  className="h-10 justify-start gap-3 px-3 text-sm"
                  onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
                >
                  {mounted ? <HugeIcon icon={resolvedTheme === "dark" ? Sun01Icon : Moon02Icon} size={16} /> : <span className="h-4 w-4" />}
                  {mounted && resolvedTheme === "dark" ? "Light mode" : "Dark mode"}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="h-10 justify-start gap-3 px-3 text-sm"
                  onClick={() => {
                    setCmdOpen(true);
                    setMenuOpen(false);
                  }}
                >
                  <HugeIcon icon={Search01Icon} size={16} />
                  Search and commands
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="h-10 justify-start gap-3 px-3 text-sm"
                  onClick={() => {
                    setAiOpen(true);
                    setMenuOpen(false);
                  }}
                >
                  <HugeIcon icon={AiChat02Icon} size={16} />
                  AI assistant
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="h-10 justify-start gap-3 px-3 text-sm"
                  onClick={() => {
                    setSavedOpen(true);
                    setMenuOpen(false);
                  }}
                >
                  <HugeIcon icon={Bookmark01Icon} size={16} />
                  Saved Stocks
                  {savedStocks.length > 0 ? (
                    <Badge variant="secondary" className="ml-auto">{savedStocks.length}</Badge>
                  ) : null}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="h-10 justify-start gap-3 px-3 text-sm"
                  onClick={() => {
                    setSettingsOpen(true);
                    setMenuOpen(false);
                  }}
                >
                  <HugeIcon icon={Settings01Icon} size={16} />
                  Settings
                </Button>
                <InstallAppButton variant="row" />
              </div>
              <Separator className="my-2" />
              {/* Paper trading at the bottom. */}
              <Button
                type="button"
                variant="outline"
                className="h-10 w-full justify-between px-3 text-sm"
                onClick={() => {
                  setPaperOpen(true);
                  setMenuOpen(false);
                }}
              >
                <span>Paper trading</span>
                <Badge variant="secondary">{formatInrCompact(totalInr)}</Badge>
              </Button>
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
                  size="sm"
                  className="shrink-0"
                  onClick={() => disconnect()}
                >
                  Disconnect
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                className="h-10 w-full"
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
    </main>
  );
}
