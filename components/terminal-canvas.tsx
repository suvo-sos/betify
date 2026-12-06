"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Analytics01Icon, ArrowDown01Icon, ArrowUp01Icon, Bookmark01Icon, BookmarkAdd01Icon, Cancel01Icon, ChartLineData01Icon, CommandLineIcon, Copy01Icon, Delete02Icon, FitToScreenIcon, HelpCircleIcon, InformationCircleIcon, NewspaperIcon, NoteIcon, PackageIcon, Tag01Icon, UserMultiple02Icon, ZoomInIcon, ZoomOutIcon } from "@hugeicons/core-free-icons";
import { getSyncedValue, initSyncedState, setSyncedValue } from "@/lib/app-state";
import { currencySymbol, fetchStats, formatCompact, formatPrice, formatStatsText, type StockStats } from "@/lib/stats";
import { useTouchLayout } from "@/lib/use-touch-layout";
import { type Stock } from "@/lib/stocks";
import { isSaved, saveStockResolved, unsaveStock } from "@/lib/saved-stocks";
import { cn } from "@/lib/utils";
import { HugeIcon } from "./huge-icon";
import { StockLogo } from "./stock-logo";

export interface PlacedCard {
  id: string;
  stock: Stock;
  x: number;
  y: number;
  z: number;
}

interface StatsCard {
  id: string;
  stock: Stock;
  x: number;
  y: number;
  z: number;
  stats: StockStats | null;
  loading: boolean;
  error: string | null;
}

interface NewsItem {
  title: string;
  link: string;
  publisher: string;
  publishedAt: number | null;
}

interface NewsCard {
  id: string;
  stock: Stock;
  x: number;
  y: number;
  z: number;
  items: NewsItem[];
  loading: boolean;
  error: string | null;
}

interface CompetitorsCard {
  id: string;
  stock: Stock;
  x: number;
  y: number;
  z: number;
  items: Stock[];
  loading: boolean;
  error: string | null;
}

interface InfoProduct { name: string; query?: string; image?: string }

interface InfoCard {
  id: string;
  stock: Stock;
  x: number;
  y: number;
  z: number;
  description: string;
  products: InfoProduct[];
  note: string;
  loading: boolean;
  error: string | null;
}

interface WikiCard {
  id: string;
  stock: Stock;
  title: string;
  x: number;
  y: number;
  z: number;
  summary: string;
  thumbnail: string | null;
  url: string;
  loading: boolean;
  error: string | null;
}

interface PopupState { stock: Stock; x: number; y: number }
interface ContextMenuState { x: number; y: number; statsCardId: string }

const STOCK_W = 208;
const STOCK_H = 56;
// Kept narrow enough to fit a 360px phone with margins (320/360 overflowed).
const STATS_W = 300;
const NEWS_W = 340;
const COMP_W = 320;
const INFO_W = 620;
const WIKI_W = 360;

function hashString(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

function connectorColors(key: string) {
  const h = hashString(key);
  const hue1 = h % 360;
  const hue2 = (hue1 + 52 + (h % 80)) % 360;
  return {
    from: `hsl(${hue1} 78% 58%)`,
    to: `hsl(${hue2} 82% 62%)`,
  };
}

export function TerminalCanvas({
  placed,
  setPlaced,
  onOpenChart,
  onOpenTerminal,
  clearSignal = 0,
}: {
  placed: PlacedCard[];
  setPlaced: React.Dispatch<React.SetStateAction<PlacedCard[]>>;
  onOpenChart: (stock: Stock) => void;
  onOpenTerminal: (stock: Stock) => void;
  clearSignal?: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const zRef = useRef(10);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const zoomRef = useRef(1);
  const panRef = useRef({ x: 0, y: 0 });
  const panDragRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const isTouchLayout = useTouchLayout();
  const [statsCards, setStatsCards] = useState<StatsCard[]>([]);
  const [newsCards, setNewsCards] = useState<NewsCard[]>([]);
  const [competitorsCards, setCompetitorsCards] = useState<CompetitorsCard[]>([]);
  const [infoCards, setInfoCards] = useState<InfoCard[]>([]);
  const [wikiCards, setWikiCards] = useState<WikiCard[]>([]);

  useEffect(() => {
    if (!clearSignal) return;
    setStatsCards([]);
    setNewsCards([]);
    setCompetitorsCards([]);
    setInfoCards([]);
    setWikiCards([]);
    setPopup(null);
    setContextMenu(null);
  }, [clearSignal]);

  useEffect(() => { zoomRef.current = zoom; }, [zoom]);
  useEffect(() => { panRef.current = pan; }, [pan]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const target = e.target as HTMLElement | null;
      let scrollEl: HTMLElement | null = target;
      while (scrollEl && scrollEl !== el) {
        const style = window.getComputedStyle(scrollEl);
        const oy = style.overflowY;
        const canScrollY = (oy === "auto" || oy === "scroll" || oy === "overlay") && scrollEl.scrollHeight > scrollEl.clientHeight;
        if (canScrollY) return;
        scrollEl = scrollEl.parentElement;
      }
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cursorX = e.clientX - rect.left;
      const cursorY = e.clientY - rect.top;
      const oldZoom = zoomRef.current;
      const oldPan = panRef.current;
      const delta = -e.deltaY;
      const factor = delta > 0 ? 1.08 : 0.92;
      const nextZoom = Math.min(4, Math.max(0.2, Number((oldZoom * factor).toFixed(3))));
      const ratio = nextZoom / oldZoom;
      const nextPan = {
        x: cursorX - (cursorX - oldPan.x) * ratio,
        y: cursorY - (cursorY - oldPan.y) * ratio,
      };
      zoomRef.current = nextZoom;
      panRef.current = nextPan;
      setZoom(nextZoom);
      setPan(nextPan);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  const statsLoadedRef = useRef(false);
  const statsJustLoadedRef = useRef(false);
  const viewportLoadedRef = useRef(false);
  const viewportJustLoadedRef = useRef(false);

  // Read the persisted canvas cards/viewport from the synced store
  // (localStorage cache; D1 wins once initSyncedState() resolves) and
  // apply them. `first` marks the initial mount read, which the save
  // effects must skip once so they don't re-post what was loaded.
  const applyCanvasStored = useCallback((first: boolean) => {
    if (first) {
      statsJustLoadedRef.current = true;
      viewportJustLoadedRef.current = true;
    }
    try {
      const raw = getSyncedValue("stock-canvas-stats");
      if (raw) {
        const parsed = JSON.parse(raw) as StatsCard[];
        if (Array.isArray(parsed)) {
          setStatsCards(parsed.map((c) => ({ ...c, loading: false })));
        }
      }
      const newsRaw = getSyncedValue("stock-canvas-news");
      if (newsRaw) {
        const parsed = JSON.parse(newsRaw) as NewsCard[];
        if (Array.isArray(parsed)) {
          setNewsCards(parsed.map((c) => ({ ...c, loading: false })));
        }
      }
      const compRaw = getSyncedValue("stock-canvas-competitors");
      if (compRaw) {
        const parsed = JSON.parse(compRaw) as CompetitorsCard[];
        if (Array.isArray(parsed)) {
          setCompetitorsCards(parsed.map((c) => ({ ...c, loading: false })));
        }
      }
      const infoRaw = getSyncedValue("stock-canvas-info");
      if (infoRaw) {
        const parsed = JSON.parse(infoRaw) as Partial<InfoCard>[];
        if (Array.isArray(parsed)) {
          setInfoCards(parsed.map((c) => ({
            id: typeof c.id === "string" ? c.id : `info-${Date.now()}`,
            stock: c.stock as Stock,
            x: typeof c.x === "number" ? c.x : 80,
            y: typeof c.y === "number" ? c.y : 80,
            z: typeof c.z === "number" ? c.z : 10,
            description: typeof c.description === "string" ? c.description : "",
            products: Array.isArray(c.products) ? c.products.map((p: any) => typeof p === "string" ? { name: p, query: p, image: "" } : { name: typeof p?.name === "string" ? p.name : "", query: typeof p?.query === "string" ? p.query : (typeof p?.name === "string" ? p.name : ""), image: typeof p?.image === "string" ? p.image : "" }).filter((p: any) => p.name) : [],
            note: typeof c.note === "string" ? c.note : "",
            loading: false,
            error: typeof c.error === "string" ? c.error : null,
          })).filter((c) => c.stock && typeof c.stock.symbol === "string"));
        }
      }
      const wikiRaw = getSyncedValue("stock-canvas-wiki");
      if (wikiRaw) {
        const parsed = JSON.parse(wikiRaw) as Partial<WikiCard>[];
        if (Array.isArray(parsed)) {
          setWikiCards(parsed.map((c) => ({
            id: typeof c.id === "string" ? c.id : `wiki-${Date.now()}`,
            stock: c.stock as Stock,
            title: typeof c.title === "string" ? c.title : "",
            x: typeof c.x === "number" ? c.x : 80,
            y: typeof c.y === "number" ? c.y : 80,
            z: typeof c.z === "number" ? c.z : 10,
            summary: typeof c.summary === "string" ? c.summary : "",
            thumbnail: typeof c.thumbnail === "string" ? c.thumbnail : null,
            url: typeof c.url === "string" ? c.url : "",
            loading: false,
            error: typeof c.error === "string" ? c.error : null,
          })).filter((c) => c.stock && typeof c.stock.symbol === "string" && c.title));
        }
      }
      const viewportRaw = getSyncedValue("stock-canvas-viewport");
      if (viewportRaw) {
        const parsed = JSON.parse(viewportRaw) as { zoom?: number; pan?: { x: number; y: number } };
        if (parsed && typeof parsed === "object") {
          if (typeof parsed.zoom === "number" && Number.isFinite(parsed.zoom)) {
            const nextZoom = Math.min(4, Math.max(0.2, parsed.zoom));
            zoomRef.current = nextZoom;
            setZoom(nextZoom);
          }
          if (parsed.pan && typeof parsed.pan.x === "number" && typeof parsed.pan.y === "number") {
            const nextPan = { x: parsed.pan.x, y: parsed.pan.y };
            panRef.current = nextPan;
            setPan(nextPan);
          }
        }
      }
    } catch {
      // ignore corrupt storage
    } finally {
      statsLoadedRef.current = true;
      viewportLoadedRef.current = true;
    }
  }, []);

  useEffect(() => {
    // Fast path: render from the local cache immediately, then re-apply
    // once D1 has loaded (D1 wins on a device whose cache is stale).
    applyCanvasStored(true);
    let cancelled = false;
    void initSyncedState().then(() => {
      if (!cancelled) applyCanvasStored(false);
    });
    return () => {
      cancelled = true;
    };
  }, [applyCanvasStored]);

  useEffect(() => {
    if (!statsLoadedRef.current) return;
    if (statsJustLoadedRef.current) {
      statsJustLoadedRef.current = false;
      return;
    }
    try {
      setSyncedValue("stock-canvas-stats", JSON.stringify(statsCards));
    } catch {
      // ignore storage errors
    }
  }, [statsCards]);

  useEffect(() => {
    if (!viewportLoadedRef.current) return;
    if (viewportJustLoadedRef.current) {
      viewportJustLoadedRef.current = false;
      return;
    }
    try {
      setSyncedValue("stock-canvas-news", JSON.stringify(newsCards));
      setSyncedValue("stock-canvas-competitors", JSON.stringify(competitorsCards));
      setSyncedValue("stock-canvas-info", JSON.stringify(infoCards));
      setSyncedValue("stock-canvas-wiki", JSON.stringify(wikiCards));
      setSyncedValue("stock-canvas-viewport", JSON.stringify({ zoom, pan }));
    } catch {
      // ignore storage errors
    }
  }, [newsCards, competitorsCards, infoCards, wikiCards, zoom, pan]);
  const [popup, setPopup] = useState<PopupState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const bringToFront = useCallback(() => {
    zRef.current += 1;
    return zRef.current;
  }, []);

  // Zoom around the centre of the visible canvas (touch devices have no wheel).
  const zoomBy = useCallback((factor: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const oldZoom = zoomRef.current;
    const oldPan = panRef.current;
    const nextZoom = Math.min(4, Math.max(0.2, Number((oldZoom * factor).toFixed(3))));
    const ratio = nextZoom / oldZoom;
    const nextPan = { x: cx - (cx - oldPan.x) * ratio, y: cy - (cy - oldPan.y) * ratio };
    zoomRef.current = nextZoom;
    panRef.current = nextPan;
    setZoom(nextZoom);
    setPan(nextPan);
  }, []);

  // Pan/zoom so every card on the canvas is visible.
  const fitAll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const all: Array<{ x: number; y: number; w: number; h: number }> = [
      ...placed.map((c) => ({ x: c.x, y: c.y, w: STOCK_W, h: STOCK_H })),
      ...statsCards.map((c) => ({ x: c.x, y: c.y, w: STATS_W, h: 480 })),
      ...newsCards.map((c) => ({ x: c.x, y: c.y, w: NEWS_W, h: 420 })),
      ...competitorsCards.map((c) => ({ x: c.x, y: c.y, w: COMP_W, h: 420 })),
      ...infoCards.map((c) => ({ x: c.x, y: c.y, w: isTouchLayout ? 340 : INFO_W, h: 420 })),
      ...wikiCards.map((c) => ({ x: c.x, y: c.y, w: WIKI_W, h: 360 })),
    ];
    if (all.length === 0) {
      zoomRef.current = 1;
      panRef.current = { x: 0, y: 0 };
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    const minX = Math.min(...all.map((c) => c.x));
    const minY = Math.min(...all.map((c) => c.y));
    const maxX = Math.max(...all.map((c) => c.x + c.w));
    const maxY = Math.max(...all.map((c) => c.y + c.h));
    const pad = 24;
    const nextZoom = Math.min(1, Math.max(0.2, Number(Math.min((el.clientWidth - pad * 2) / Math.max(1, maxX - minX), (el.clientHeight - pad * 2) / Math.max(1, maxY - minY)).toFixed(3))));
    const nextPan = {
      x: (el.clientWidth - (maxX - minX) * nextZoom) / 2 - minX * nextZoom,
      y: (el.clientHeight - (maxY - minY) * nextZoom) / 2 - minY * nextZoom,
    };
    zoomRef.current = nextZoom;
    panRef.current = nextPan;
    setZoom(nextZoom);
    setPan(nextPan);
  }, [placed, statsCards, newsCards, competitorsCards, infoCards, wikiCards, isTouchLayout]);

  // On phones/tablets, fit all saved cards into view on first load so a
  // card saved off-screen (e.g. from a desktop session) is not lost.
  const didFitRef = useRef(false);
  useEffect(() => {
    if (didFitRef.current || placed.length === 0) return;
    const el = containerRef.current;
    if (!el) return;
    if (el.clientWidth >= 1024 && !window.matchMedia("(pointer: coarse)").matches) return;
    didFitRef.current = true;
    fitAll();
  }, [placed, fitAll]);

  // Clamp a floating element (popup menu, stats/news card, context menu) so
  // it stays inside the visible canvas area. Positions here are canvas
  // coordinates inside the panned/zoomed content layer, so the visible
  // range starts at -pan / zoom and spans container size / zoom. On a
  // phone viewport an unclamped 240px menu or 360px news card opened to
  // the right of a stock card lands off-screen.
  const clampToCanvas = useCallback((x: number, y: number, w: number, h: number) => {
    const el = containerRef.current;
    if (!el) return { x, y };
    const zoom = zoomRef.current || 1;
    const vw = el.clientWidth / zoom;
    const vh = el.clientHeight / zoom;
    const minX = -panRef.current.x / zoom + 8;
    const minY = -panRef.current.y / zoom + 8;
    return {
      x: Math.max(minX, Math.min(x, Math.max(minX, minX + vw - w - 8))),
      y: Math.max(minY, Math.min(y, Math.max(minY, minY + vh - h - 8))),
    };
  }, []);

  const createStatsCard = useCallback((stock: Stock, anchor: PlacedCard) => {
    const id = `stats-${stock.symbol}-${Date.now()}`;
    const z = bringToFront();
    // Prefer below the stock; if there is no room below, put it above.
    const el = containerRef.current;
    const z2 = zoomRef.current || 1;
    const visibleBottom = el ? (-panRef.current.y + el.clientHeight) / z2 : Number.POSITIVE_INFINITY;
    const y = anchor.y + 150 + 480 <= visibleBottom ? anchor.y + 150 : anchor.y - 480 - 20;
    const pos = clampToCanvas(anchor.x, y, STATS_W, 480);
    setStatsCards((prev) => {
      if (prev.some((c) => c.stock.symbol === stock.symbol)) return prev;
      return [...prev, { id, stock, x: pos.x, y: pos.y, z, stats: null, loading: true, error: null }];
    });
    fetchStats(stock.symbol, stock.currency)
      .then((stats) => setStatsCards((prev) => prev.map((c) => (c.id === id ? { ...c, stats, loading: false } : c))))
      .catch(() => setStatsCards((prev) => prev.map((c) => (c.id === id ? { ...c, loading: false, error: "Stats unavailable" } : c))));
  }, [bringToFront, clampToCanvas]);

  const createNewsCard = useCallback((stock: Stock, anchor: PlacedCard) => {
    const id = `news-${stock.symbol}-${Date.now()}`;
    const z = bringToFront();
    // Prefer the right of the stock card; on a narrow screen put the card
    // below the stock instead of off-screen to the right.
    const rightX = anchor.x + STOCK_W + 40;
    const fitsRight = clampToCanvas(rightX, anchor.y, NEWS_W, 420).x === rightX;
    const pos = clampToCanvas(fitsRight ? rightX : anchor.x, fitsRight ? anchor.y : anchor.y + 150, NEWS_W, 420);
    setNewsCards((prev) => {
      if (prev.some((c) => c.stock.symbol === stock.symbol)) return prev;
      return [...prev, { id, stock, x: pos.x, y: pos.y, z, items: [], loading: true, error: null }];
    });
    fetch(`/api/news?symbol=${encodeURIComponent(stock.symbol)}`)
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as { items?: NewsItem[]; error?: string } | null;
        if (!res.ok) throw new Error(data?.error || "News unavailable");
        return data?.items ?? [];
      })
      .then((items) => setNewsCards((prev) => prev.map((c) => (c.id === id ? { ...c, items, loading: false } : c))))
      .catch((err) => setNewsCards((prev) => prev.map((c) => (c.id === id ? { ...c, loading: false, error: err instanceof Error ? err.message : "News unavailable" } : c))));
  }, [bringToFront, clampToCanvas]);

  const createCompetitorsCard = useCallback((stock: Stock, anchor: PlacedCard) => {
    const id = `comp-${stock.symbol}-${Date.now()}`;
    const z = bringToFront();
    const rightX = anchor.x + STOCK_W + 40;
    const fitsRight = clampToCanvas(rightX, anchor.y + 40, COMP_W, 420).x === rightX;
    const pos = clampToCanvas(fitsRight ? rightX : anchor.x, fitsRight ? anchor.y + 40 : anchor.y + 150, COMP_W, 420);
    setCompetitorsCards((prev) => {
      if (prev.some((c) => c.stock.symbol === stock.symbol)) return prev;
      return [...prev, { id, stock, x: pos.x, y: pos.y, z, items: [], loading: true, error: null }];
    });
    fetch(`/api/competitors?symbol=${encodeURIComponent(stock.symbol)}&name=${encodeURIComponent(stock.name)}&limit=10`)
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as { items?: Stock[]; error?: string } | null;
        if (!res.ok) throw new Error(data?.error || "Competitors unavailable");
        return data?.items ?? [];
      })
      .then((items) => setCompetitorsCards((prev) => prev.map((c) => (c.id === id ? { ...c, items, loading: false } : c))))
      .catch((err) => setCompetitorsCards((prev) => prev.map((c) => (c.id === id ? { ...c, loading: false, error: err instanceof Error ? err.message : "Competitors unavailable" } : c))));
  }, [bringToFront, clampToCanvas]);

  const createInfoCard = useCallback((stock: Stock, anchor: PlacedCard) => {
    const id = `info-${stock.symbol}-${Date.now()}`;
    const z = bringToFront();
    const infoW = isTouchLayout ? 340 : INFO_W;
    const pos = clampToCanvas(anchor.x + STOCK_W + 20, anchor.y + 20, infoW, 260);
    setInfoCards((prev) => {
      if (prev.some((c) => c.stock.symbol === stock.symbol)) return prev;
      return [...prev, { id, stock, x: pos.x, y: pos.y, z, description: "", products: [], note: "", loading: true, error: null }];
    });
    fetch(`/api/company-info?symbol=${encodeURIComponent(stock.symbol)}&name=${encodeURIComponent(stock.name)}`)
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as { description?: string; products?: Array<string | { name?: string; query?: string; image?: string }>; note?: string; error?: string } | null;
        if (!res.ok) throw new Error(data?.error || "Company info unavailable");
        const products = Array.isArray(data?.products)
          ? data!.products.map((p) => {
              if (typeof p === "string") return { name: p, query: p, image: "" };
              const name = typeof p?.name === "string" ? p.name : "";
              return { name, query: typeof p?.query === "string" ? p.query : name, image: typeof p?.image === "string" ? p.image : "" };
            }).filter((p) => p.name)
          : [];
        return {
          description: typeof data?.description === "string" ? data.description : "",
          products,
          note: typeof data?.note === "string" ? data.note : "",
        };
      })
      .then((info) => setInfoCards((prev) => prev.map((c) => (c.id === id ? { ...c, ...info, loading: false } : c))))
      .catch((err) => setInfoCards((prev) => prev.map((c) => (c.id === id ? { ...c, loading: false, error: err instanceof Error ? err.message : "Company info unavailable" } : c))));
  }, [bringToFront, clampToCanvas, isTouchLayout]);

  const createWikiCard = useCallback((stock: Stock, title: string, anchor: { x: number; y: number }) => {
    const id = `wiki-${stock.symbol}-${title}-${Date.now()}`;
    const z = bringToFront();
    const pos = clampToCanvas(anchor.x + 40, anchor.y + 40, WIKI_W, 360);
    setWikiCards((prev) => [...prev, { id, stock, title, x: pos.x, y: pos.y, z, summary: "", thumbnail: null, url: "", loading: true, error: null }]);
    fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`)
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as { extract?: string; thumbnail?: { source?: string }; content_urls?: { desktop?: { page?: string } }; title?: string; type?: string } | null;
        if (!res.ok || !data || data.type === "disambiguation") throw new Error("Wikipedia page unavailable");
        return {
          title: typeof data.title === "string" ? data.title : title,
          summary: typeof data.extract === "string" ? data.extract : "",
          thumbnail: typeof data.thumbnail?.source === "string" ? data.thumbnail.source : null,
          url: typeof data.content_urls?.desktop?.page === "string" ? data.content_urls.desktop.page : `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`,
        };
      })
      .then((info) => setWikiCards((prev) => prev.map((c) => (c.id === id ? { ...c, ...info, loading: false } : c))))
      .catch((err) => setWikiCards((prev) => prev.map((c) => (c.id === id ? { ...c, loading: false, error: err instanceof Error ? err.message : "Wikipedia page unavailable" } : c))));
  }, [bringToFront, clampToCanvas]);

  const removePlaced = useCallback((id: string, symbol: string) => {
    setPlaced((prev) => prev.filter((c) => c.id !== id));
    setStatsCards((prev) => prev.filter((c) => c.stock.symbol !== symbol));
    setNewsCards((prev) => prev.filter((c) => c.stock.symbol !== symbol));
    setCompetitorsCards((prev) => prev.filter((c) => c.stock.symbol !== symbol));
    setInfoCards((prev) => prev.filter((c) => c.stock.symbol !== symbol));
    setWikiCards((prev) => prev.filter((c) => c.stock.symbol !== symbol));
    setPopup(null);
  }, [setPlaced]);

  const removeStatsCard = useCallback((id: string) => {
    setStatsCards((prev) => prev.filter((c) => c.id !== id));
    setContextMenu(null);
  }, []);

  const removeNewsCard = useCallback((id: string) => {
    setNewsCards((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const removeCompetitorsCard = useCallback((id: string) => {
    setCompetitorsCards((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const removeInfoCard = useCallback((id: string) => {
    setInfoCards((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const removeWikiCard = useCallback((id: string) => {
    setWikiCards((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const copyStats = useCallback(async (card: StatsCard) => {
    if (!card.stats) return;
    const text = formatStatsText(card.stock.name, card.stock.symbol, card.stats);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setContextMenu(null);
  }, []);

  // Generic drag helper for a card: returns handlers to attach on pointerdown.
  const useDrag = (
    kind: "stock" | "stats" | "news" | "competitors" | "info" | "wiki",
    id: string,
  ) => {
    return (e: React.PointerEvent) => {
      if (e.button !== 0) { e.stopPropagation(); return; }
      // Touches that start inside a scrollable area (news/competitors lists,
      // info columns) scroll that area instead of dragging the card.
      if ((e.target as HTMLElement | null)?.closest?.("[data-scroll]")) return;
      e.stopPropagation();
      // Starting a drag dismisses any open menu: the popup's backdrop used
      // to sit above the cards (z-40) and block dragging while open.
      setPopup(null);
      setContextMenu(null);
      // Keep the pointer stream coming even if the finger leaves the card.
      // Without pointer capture (and touch-action: none on the card) the
      // browser hijacks a touch drag as a scroll gesture and the card
      // never moves — this was the phone drag bug.
      try { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      let moved = false;
      const z = bringToFront();
      const apply = (dx: number, dy: number) => {
        if (kind === "stock") {
          setPlaced((prev) => prev.map((c) => (c.id === id ? { ...c, x: c.x + dx, y: c.y + dy, z } : c)));
        } else if (kind === "stats") {
          setStatsCards((prev) => prev.map((c) => (c.id === id ? { ...c, x: c.x + dx, y: c.y + dy, z } : c)));
        } else if (kind === "news") {
          setNewsCards((prev) => prev.map((c) => (c.id === id ? { ...c, x: c.x + dx, y: c.y + dy, z } : c)));
        } else if (kind === "competitors") {
          setCompetitorsCards((prev) => prev.map((c) => (c.id === id ? { ...c, x: c.x + dx, y: c.y + dy, z } : c)));
        } else if (kind === "info") {
          setInfoCards((prev) => prev.map((c) => (c.id === id ? { ...c, x: c.x + dx, y: c.y + dy, z } : c)));
        } else {
          setWikiCards((prev) => prev.map((c) => (c.id === id ? { ...c, x: c.x + dx, y: c.y + dy, z } : c)));
        }
      };
      let lastX = startX;
      let lastY = startY;
      let longPressTimer: ReturnType<typeof setTimeout> | null = null;
      if (kind === "stats") {
        longPressTimer = setTimeout(() => {
          const card = statsCards.find((c) => c.id === id);
          if (card) { const pos = clampToCanvas(startX - rect.left + 6, startY - rect.top + 6, 176, 90); setContextMenu({ x: pos.x, y: pos.y, statsCardId: id }); }
        }, 550);
      }
      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - lastX;
        const dy = ev.clientY - lastY;
        lastX = ev.clientX;
        lastY = ev.clientY;
        if (Math.abs(ev.clientX - startX) > 10 || Math.abs(ev.clientY - startY) > 10) {
          moved = true;
          if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
        }
        if (moved) apply(dx / zoomRef.current, dy / zoomRef.current);
      };
      const cleanup = () => {
        if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
      };
      const onUp = (ev: PointerEvent) => {
        cleanup();
        if (kind === "stock" && !moved) {
          const card = placed.find((c) => c.id === id);
          if (!card) return;
          const pos = clampToCanvas(card.x + STOCK_W + 12, card.y, 240, 380);
          setPopup({ stock: card.stock, x: pos.x, y: pos.y });
        }
      };
      const onCancel = () => {
        cleanup();
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    };
  };

  // Close popup / context menu on Escape.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setPopup(null); setContextMenu(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onBackgroundPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 2) {
      if (e.button === 0) {
        setPopup(null);
        setContextMenu(null);
      }
      return;
    }
    if (popup || contextMenu) {
      setPopup(null);
      setContextMenu(null);
    }
    e.preventDefault();
    panDragRef.current = { x: e.clientX, y: e.clientY, panX: panRef.current.x, panY: panRef.current.y };
    const onMove = (ev: PointerEvent) => {
      const d = panDragRef.current;
      if (!d) return;
      const next = { x: d.panX + (ev.clientX - d.x), y: d.panY + (ev.clientY - d.y) };
      panRef.current = next;
      setPan(next);
    };
    const onUp = () => {
      panDragRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const popupStockCard = popup ? placed.find((c) => c.stock.symbol === popup.stock.symbol) : undefined;

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 overflow-hidden bg-background cursor-default"
      style={{
        backgroundImage: `radial-gradient(circle, rgba(128,128,128,0.35) ${Math.max(0.5, zoom)}px, transparent ${Math.max(0.5, zoom)}px)`,
        backgroundSize: `${24 * zoom}px ${24 * zoom}px`,
        backgroundPosition: `${pan.x}px ${pan.y}px`,
        // The canvas is dragged with touch: no page scroll, pull-to-refresh
        // or callout may hijack a drag that starts here.
        touchAction: "none",
        overscrollBehavior: "none",
        WebkitTouchCallout: "none",
      }}
      onClick={() => { if (!popup) setContextMenu(null); }}
      onPointerDown={onBackgroundPointerDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        ref={contentRef}
        className="absolute inset-0 origin-top-left overflow-visible"
        style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
      >
      {/* Dotted connector lines between stocks and their stats cards */}
      <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" style={{ overflow: "visible" }} aria-hidden>
        {(() => {
          const connectors: Array<{ id: string; x1: number; y1: number; x2: number; y2: number; key: string }> = [];
          for (const sc of statsCards) {
            const stockCard = placed.find((c) => c.stock.symbol === sc.stock.symbol);
            if (!stockCard) continue;
            connectors.push({ id: sc.id, x1: stockCard.x + STOCK_W / 2, y1: stockCard.y + STOCK_H, x2: sc.x + STATS_W / 2, y2: sc.y, key: `stats:${sc.id}` });
          }
          for (const nc of newsCards) {
            const stockCard = placed.find((c) => c.stock.symbol === nc.stock.symbol);
            if (!stockCard) continue;
            connectors.push({ id: nc.id, x1: stockCard.x + STOCK_W, y1: stockCard.y + STOCK_H / 2, x2: nc.x, y2: nc.y + 24, key: `news:${nc.id}` });
          }
          for (const cc of competitorsCards) {
            const stockCard = placed.find((c) => c.stock.symbol === cc.stock.symbol);
            if (!stockCard) continue;
            connectors.push({ id: cc.id, x1: stockCard.x + STOCK_W, y1: stockCard.y + STOCK_H / 2 + 10, x2: cc.x, y2: cc.y + 24, key: `comp:${cc.id}` });
          }
          for (const ic of infoCards) {
            const stockCard = placed.find((c) => c.stock.symbol === ic.stock.symbol);
            if (!stockCard) continue;
            connectors.push({ id: ic.id, x1: stockCard.x + STOCK_W, y1: stockCard.y + STOCK_H / 2 - 10, x2: ic.x, y2: ic.y + 24, key: `info:${ic.id}` });
          }
          return (
            <>
              <defs>
                {connectors.map((c) => {
                  const { from, to } = connectorColors(c.key);
                  const gid = `line-grad-${c.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
                  return (
                    <linearGradient key={gid} id={gid} gradientUnits="userSpaceOnUse" x1={c.x1} y1={c.y1} x2={c.x2} y2={c.y2}>
                      <stop offset="0%" stopColor={from} />
                      <stop offset="100%" stopColor={to} />
                    </linearGradient>
                  );
                })}
              </defs>
              {connectors.map((c) => {
                const { from, to } = connectorColors(c.key);
                const gid = `line-grad-${c.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
                return (
                  <g key={c.id}>
                    <line x1={c.x1} y1={c.y1} x2={c.x2} y2={c.y2} stroke={`url(#${gid})`} strokeWidth={2.5} strokeLinecap="round" />
                    <circle cx={c.x1} cy={c.y1} r={4} fill={from} />
                    <circle cx={c.x2} cy={c.y2} r={4} fill={to} />
                  </g>
                );
              })}
            </>
          );
        })()}
      </svg>

      {/* Stock cards */}
      {placed.map((card) => (
        <div
          key={card.id}
          role="button"
          tabIndex={0}
          onPointerDown={useDrag("stock", card.id)}
          onKeyDown={(e) => { if (e.key === "Enter") { const pos = clampToCanvas(card.x + STOCK_W + 12, card.y, 240, 380); setPopup({ stock: card.stock, x: pos.x, y: pos.y }); } }}
          className="absolute flex h-[72.8px] cursor-grab items-center gap-2 rounded-lg border border-border bg-card px-1.5 py-1 shadow-sm select-none transition-[box-shadow,border-color] duration-150 hover:border-foreground/20 hover:shadow-md active:cursor-grabbing"
          style={{ left: card.x, top: card.y, width: STOCK_W, zIndex: card.z, touchAction: "none" }}
        >
          <StockLogo symbol={card.stock.symbol} name={card.stock.name} domain={card.stock.domain} size={48} className="h-12 w-12 rounded-md" />
          <span className="min-w-0 flex-1 py-0.5">
            <span className="block truncate text-[19.5px] font-semibold leading-tight">{card.stock.name}</span>
            <span className="block truncate font-mono text-xs text-muted-foreground leading-tight">{card.stock.symbol}</span>
          </span>
          <div className="flex shrink-0 items-center gap-0.5 pr-0.5">
            <button
              type="button"
              aria-label={`Open info for ${card.stock.symbol}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); createInfoCard(card.stock, card); }}
              className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <HugeIcon icon={HelpCircleIcon} size={16} />
            </button>
            <button
              type="button"
              aria-label={`Remove ${card.stock.symbol}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); removePlaced(card.id, card.stock.symbol); }}
              className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <HugeIcon icon={Cancel01Icon} size={16} />
            </button>
          </div>
        </div>
      ))}

      {/* Stats cards */}
      {statsCards.map((sc) => {
        const gain = sc.stats?.price != null && sc.stats?.prevClose != null ? sc.stats.price - sc.stats.prevClose : null;
        const gainPct = gain != null && sc.stats?.prevClose ? (gain / sc.stats.prevClose) * 100 : null;
        const up = gain != null && gain >= 0;
        return (
          <div
            key={sc.id}
            role="button"
            tabIndex={0}
            onPointerDown={useDrag("stats", sc.id)}
            onContextMenu={(e) => { e.preventDefault(); const rect = containerRef.current?.getBoundingClientRect(); if (rect) { const pos = clampToCanvas(e.clientX - rect.left + 6, e.clientY - rect.top + 6, 176, 90); setContextMenu({ x: pos.x, y: pos.y, statsCardId: sc.id }); } }}
            className="absolute rounded-lg border border-border bg-card p-3 shadow-md select-none transition-[box-shadow,border-color] duration-150 hover:border-foreground/20 hover:shadow-lg"
            style={{ left: sc.x, top: sc.y, width: STATS_W, zIndex: sc.z, touchAction: "none" }}
          >
            <div className="flex items-center gap-2">
              <StockLogo symbol={sc.stock.symbol} name={sc.stock.name} domain={sc.stock.domain} size={28} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold">{sc.stock.name}</div>
                <div className="font-mono text-[14.3px] text-muted-foreground">{sc.stock.symbol} · {sc.stock.exchange}</div>
              </div>
              <button type="button" aria-label="Delete stats card" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); removeStatsCard(sc.id); }} className="rounded p-1 text-muted-foreground hover:bg-secondary">
                <HugeIcon icon={Cancel01Icon} size={15} />
              </button>
            </div>
            {sc.loading && <p className="mt-3 text-sm text-muted-foreground">Loading stats…</p>}
            {sc.error && !sc.loading && <p className="mt-3 text-sm text-muted-foreground">{sc.error}. Try again from the stock menu.</p>}
            {sc.stats && (
              <>
                <div className="mt-3 flex items-center justify-between gap-2 rounded-md border border-border/60 bg-secondary/30 px-2.5 py-2">
                  <span className="text-xl font-bold tracking-tight">{formatPrice(sc.stats.price, sc.stats.currency)}</span>
                  {gain != null && (
                    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold", up ? "bg-green-600/15 text-green-600 dark:text-green-400" : "bg-red-600/15 text-red-600 dark:text-red-400")}>
                      <HugeIcon icon={up ? ArrowUp01Icon : ArrowDown01Icon} size={12} />
                      {gain >= 0 ? "+" : "-"}{currencySymbol(sc.stats.currency)}{Math.abs(gain).toFixed(2)} ({Math.abs(gainPct ?? 0).toFixed(2)}%)
                    </span>
                  )}
                </div>
                <dl className="mt-2 overflow-hidden rounded-md border border-border/60 text-xs">
                  {[
                    ["Prev Close", formatPrice(sc.stats.prevClose, sc.stats.currency)],
                    ["Open", formatPrice(sc.stats.open, sc.stats.currency)],
                    ["Day Range", `${formatPrice(sc.stats.dayLow, sc.stats.currency)} – ${formatPrice(sc.stats.dayHigh, sc.stats.currency)}`],
                    ["52W Range", `${formatPrice(sc.stats.week52Low, sc.stats.currency)} – ${formatPrice(sc.stats.week52High, sc.stats.currency)}`],
                    ["Volume", formatCompact(sc.stats.volume)],
                    ["Avg Volume", formatCompact(sc.stats.avgVolume)],
                    ["Market Cap", formatCompact(sc.stats.marketCap)],
                    ["P/E Ratio", sc.stats.pe?.toFixed(2) ?? "—"],
                    ["Exchange", sc.stock.exchange],
                    ["Currency", sc.stats.currency],
                  ].map(([k, v], i) => (
                    <div key={k} className={cn("flex items-center justify-between gap-3 px-2.5 py-1.5", i > 0 && "border-t border-border/60", i % 2 === 0 ? "bg-card" : "bg-secondary/20")}>
                      <dt className="text-muted-foreground">{k}</dt>
                      <dd className="text-right font-mono font-medium text-foreground">{v}</dd>
                    </div>
                  ))}
                </dl>
              </>
            )}
          </div>
        );
      })}

      {/* News cards */}
      {newsCards.map((nc) => (
        <div
          key={nc.id}
          role="button"
          tabIndex={0}
          onPointerDown={useDrag("news", nc.id)}
          className="absolute rounded-lg border border-border bg-card shadow-md select-none flex flex-col transition-[box-shadow,border-color] duration-150 hover:border-foreground/20 hover:shadow-lg"
          style={{ left: nc.x, top: nc.y, width: NEWS_W, maxHeight: 420, zIndex: nc.z, touchAction: "none" }}
        >
          <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
            <HugeIcon icon={NewspaperIcon} size={16} className="text-accent shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">News · {nc.stock.name}</div>
            </div>
            <button
              type="button"
              aria-label="Close news card"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); removeNewsCard(nc.id); }}
              className="rounded p-1 text-muted-foreground hover:bg-secondary"
            >
              <HugeIcon icon={Cancel01Icon} size={15} />
            </button>
          </div>
          <div data-scroll className="min-h-0 flex-1 overflow-y-auto p-2" style={{ touchAction: "pan-y" }}>
            {nc.loading && <p className="px-1 py-2 text-sm text-muted-foreground">Loading news…</p>}
            {nc.error && !nc.loading && <p className="px-1 py-2 text-sm text-muted-foreground">{nc.error}</p>}
            {!nc.loading && !nc.error && nc.items.length === 0 && (
              <p className="px-1 py-2 text-sm text-muted-foreground">No news found.</p>
            )}
            <ul className="space-y-1">
              {nc.items.map((item, idx) => (
                <li key={`${item.link}-${idx}`}>
                  <a
                    href={item.link}
                    target="_blank"
                    rel="noreferrer"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    className="block rounded-md px-2 py-2 transition-colors hover:bg-secondary"
                  >
                    <div className="text-sm font-medium leading-snug text-foreground">{item.title}</div>
                    <div className="mt-1 flex items-center gap-2 text-[14.3px] text-muted-foreground">
                      {item.publisher && <span className="truncate">{item.publisher}</span>}
                      {item.publishedAt && (
                        <>
                          {item.publisher && <span>·</span>}
                          <span className="text-green-600 dark:text-green-400">{new Date(item.publishedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
                        </>
                      )}
                    </div>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ))}

      {/* Competitors cards */}
      {competitorsCards.map((cc) => (
        <div
          key={cc.id}
          role="button"
          tabIndex={0}
          onPointerDown={useDrag("competitors", cc.id)}
          className="absolute rounded-lg border border-border bg-card shadow-md select-none flex flex-col transition-[box-shadow,border-color] duration-150 hover:border-foreground/20 hover:shadow-lg"
          style={{ left: cc.x, top: cc.y, width: COMP_W, maxHeight: 420, zIndex: cc.z, touchAction: "none" }}
        >
          <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
            <StockLogo symbol={cc.stock.symbol} name={cc.stock.name} domain={cc.stock.domain} size={28} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">{cc.stock.name} Competitors</div>
              <div className="font-mono text-[14.3px] text-muted-foreground">{cc.stock.symbol} · Top 10 direct</div>
            </div>
            <button
              type="button"
              aria-label="Close competitors card"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); removeCompetitorsCard(cc.id); }}
              className="rounded p-1 text-muted-foreground hover:bg-secondary"
            >
              <HugeIcon icon={Cancel01Icon} size={15} />
            </button>
          </div>
          <div data-scroll className="min-h-0 flex-1 overflow-y-auto p-2" style={{ touchAction: "pan-y" }}>
            {cc.loading && <p className="px-1 py-2 text-sm text-muted-foreground">Loading competitors…</p>}
            {cc.error && !cc.loading && <p className="px-1 py-2 text-sm text-muted-foreground">{cc.error}</p>}
            {!cc.loading && !cc.error && cc.items.length === 0 && (
              <p className="px-1 py-2 text-sm text-muted-foreground">No competitors found.</p>
            )}
            <ul className="space-y-1">
              {cc.items.map((item) => (
                <li key={item.symbol}>
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      setPlaced((prev) => {
                        if (prev.some((c) => c.stock.symbol === item.symbol)) return prev;
                        zRef.current += 1;
                        return [...prev, {
                          id: `${item.symbol}-${Date.now()}`,
                          stock: item,
                          x: isTouchLayout ? cc.x : cc.x + COMP_W + 40,
                          y: isTouchLayout ? cc.y + 440 : cc.y + prev.length * 8,
                          z: zRef.current,
                        }];
                      });
                    }}
                    className="flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left transition-colors hover:bg-accent/10"
                  >
                    <StockLogo symbol={item.symbol} name={item.name} domain={item.domain} size={28} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{item.name}</span>
                      <span className="block font-mono text-[14.3px] text-muted-foreground">{item.symbol} · {item.exchange}</span>
                    </span>
                    <span className="rounded border border-border px-1.5 py-0.5 text-[13px] font-medium text-muted-foreground">Add</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ))}

      {/* Info cards */}
      {infoCards.map((ic) => (
        <div
          key={ic.id}
          role="button"
          tabIndex={0}
          onPointerDown={useDrag("info", ic.id)}
          className="absolute rounded-lg border border-border bg-card shadow-md select-none transition-[box-shadow,border-color] duration-150 hover:border-foreground/20 hover:shadow-lg flex flex-col"
          style={{ left: ic.x, top: ic.y, width: isTouchLayout ? 340 : INFO_W, maxHeight: 420, zIndex: ic.z, touchAction: "none" }}
        >
          <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
            <StockLogo symbol={ic.stock.symbol} name={ic.stock.name} domain={ic.stock.domain} size={28} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">{ic.stock.name}</div>
              <div className="font-mono text-[14.3px] text-muted-foreground">{ic.stock.symbol} · {ic.stock.exchange}</div>
            </div>
            <button
              type="button"
              aria-label="Close info card"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); removeInfoCard(ic.id); }}
              className="rounded p-1 text-muted-foreground hover:bg-secondary"
            >
              <HugeIcon icon={Cancel01Icon} size={15} />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden text-sm">
            {ic.loading && <p className="px-3 py-3 text-muted-foreground">Loading company info…</p>}
            {ic.error && !ic.loading && <p className="px-3 py-3 text-muted-foreground">{ic.error}</p>}
            {!ic.loading && !ic.error && (
              <div className={cn("grid h-full min-h-0", isTouchLayout ? "grid-cols-1" : "grid-cols-[1fr_1fr]")}>
                <div data-scroll className="min-h-0 overflow-y-auto border-r border-border px-3 py-3" style={{ touchAction: "pan-y" }}>
                  <div className="mb-2 flex items-center gap-2 text-[14.3px] font-semibold uppercase tracking-wide text-muted-foreground">
                    <HugeIcon icon={InformationCircleIcon} size={14} className="text-accent" />
                    About
                  </div>
                  {ic.description ? (
                    <p className="leading-relaxed text-foreground/90">{ic.description}</p>
                  ) : (
                    <p className="text-muted-foreground">No description available.</p>
                  )}
                  {ic.note ? (
                    <div className="mt-3 flex items-start gap-2 rounded-md bg-secondary/40 px-2.5 py-2 text-xs text-muted-foreground">
                      <HugeIcon icon={NoteIcon} size={14} className="mt-0.5 shrink-0 text-accent" />
                      <span>{ic.note}</span>
                    </div>
                  ) : null}
                </div>

                <div data-scroll className="min-h-0 overflow-y-auto px-3 py-3" style={{ touchAction: "pan-y" }}>
                  <div className="mb-2 flex items-center gap-2 text-[14.3px] font-semibold uppercase tracking-wide text-muted-foreground">
                    <HugeIcon icon={PackageIcon} size={14} className="text-accent" />
                    Products / Services
                  </div>
                  {ic.products.length > 0 ? (
                    <div className="grid grid-cols-2 gap-2">
                      {ic.products.map((p) => (
                        <button
                          key={p.name}
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            const q = p.query || `${p.name} ${ic.stock.name}`;
                            window.open(`https://www.google.com/search?q=${encodeURIComponent(q)}`, "_blank", "noopener,noreferrer");
                          }}
                          className="group flex flex-col overflow-hidden rounded-md border border-border bg-secondary/20 text-left transition-colors hover:bg-accent/10 hover:border-accent/30"
                        >
                          {p.image ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={p.image} alt="" className="h-16 w-full bg-white object-cover" loading="lazy" />
                          ) : (
                            <span className="inline-flex h-16 w-full items-center justify-center bg-secondary text-muted-foreground">
                              <HugeIcon icon={Tag01Icon} size={18} />
                            </span>
                          )}
                          <span className="block truncate px-2 py-1.5 text-[14.3px] font-medium text-foreground/90 group-hover:text-foreground">{p.name}</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">No products listed.</p>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      ))}

      {/* Popup menu (not a sidebar). No full-screen backdrop: the canvas
          background already closes the menu on pointerdown, and a backdrop
          would sit above the cards and block dragging while open. */}
      {popup && popupStockCard && (
        <>
          <div
            role="menu"
            className="absolute z-50 w-[312px] overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-xl"
            style={{ left: popup.x, top: popup.y }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 border-b border-border px-3 py-2.5">
              <StockLogo symbol={popup.stock.symbol} name={popup.stock.name} domain={popup.stock.domain} size={32} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold">{popup.stock.name}</div>
                <div className="font-mono text-[14.3px] text-muted-foreground">{popup.stock.symbol} · {popup.stock.exchange}</div>
              </div>
              <button type="button" aria-label="Close menu" onClick={() => setPopup(null)} className="rounded p-1 text-muted-foreground hover:bg-secondary">
                <HugeIcon icon={Cancel01Icon} size={16} />
              </button>
            </div>
            <ul className="py-1 text-sm">
              <li>
                <button type="button" className="group flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-accent/10 hover:text-accent" onClick={() => { createStatsCard(popup.stock, popupStockCard); setPopup(null); }}>
                  <HugeIcon icon={Analytics01Icon} size={16} className="text-muted-foreground transition-colors group-hover:text-accent" />
                  Company Stats
                </button>
              </li>
              <li>
                <button type="button" className="group flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-accent/10 hover:text-accent" onClick={() => { createNewsCard(popup.stock, popupStockCard); setPopup(null); }}>
                  <HugeIcon icon={NewspaperIcon} size={16} className="text-muted-foreground transition-colors group-hover:text-accent" />
                  Company News
                </button>
              </li>
              <li>
                <button type="button" className="group flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-accent/10 hover:text-accent" onClick={() => { createCompetitorsCard(popup.stock, popupStockCard); setPopup(null); }}>
                  <HugeIcon icon={UserMultiple02Icon} size={16} className="text-muted-foreground transition-colors group-hover:text-accent" />
                  Show Competitors
                </button>
              </li>
              <li>
                <button type="button" className="group flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-accent/10 hover:text-accent" onClick={() => { onOpenChart(popup.stock); setPopup(null); }}>
                  <HugeIcon icon={ChartLineData01Icon} size={16} className="text-muted-foreground transition-colors group-hover:text-accent" />
                  Open Chart
                </button>
              </li>
              <li>
                <button type="button" className="group flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-accent/10 hover:text-accent" onClick={() => { onOpenTerminal(popup.stock); setPopup(null); }}>
                  <HugeIcon icon={CommandLineIcon} size={16} className="text-muted-foreground transition-colors group-hover:text-accent" />
                  Open Terminal
                </button>
              </li>
              <li>
                <button type="button" className="group flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-accent/10 hover:text-accent" onClick={() => {
                  if (isSaved(popup.stock.symbol)) unsaveStock(popup.stock.symbol);
                  else saveStockResolved(popup.stock);
                  setPopup(null);
                }}>
                  <HugeIcon icon={isSaved(popup.stock.symbol) ? Bookmark01Icon : BookmarkAdd01Icon} size={16} className="text-muted-foreground transition-colors group-hover:text-accent" />
                  {isSaved(popup.stock.symbol) ? "Saved ✓" : "Save stock"}
                </button>
              </li>
            </ul>
          </div>
        </>
      )}

      {/* Long-press / right-click menu for stats cards */}
      {contextMenu && (() => {
        const card = statsCards.find((c) => c.id === contextMenu.statsCardId);
        if (!card) return null;
        return (
          <div className="absolute z-50 w-44 overflow-hidden rounded-lg border border-border bg-card shadow-xl" style={{ left: contextMenu.x, top: contextMenu.y }} onPointerDown={(e) => e.stopPropagation()}>
            <button type="button" className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-secondary" onClick={() => copyStats(card)}>
              <HugeIcon icon={Copy01Icon} size={15} className="text-muted-foreground" /> Copy Stats
            </button>
            <button type="button" className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-sm text-red-600 transition-colors hover:bg-secondary" onClick={() => removeStatsCard(card.id)}>
              <HugeIcon icon={Delete02Icon} size={15} /> Delete Card
            </button>
          </div>
        );
      })()}
      </div>
      {/* Zoom controls (touch devices have no mouse wheel) */}
      <div className="absolute bottom-3 right-3 z-40 flex flex-col gap-1.5">
        <button type="button" aria-label="Zoom in" onPointerDown={(e) => e.stopPropagation()} onClick={() => zoomBy(1.25)} className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-md hover:bg-secondary">
          <HugeIcon icon={ZoomInIcon} size={18} />
        </button>
        <button type="button" aria-label="Fit all cards in view" onPointerDown={(e) => e.stopPropagation()} onClick={() => fitAll()} className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-md hover:bg-secondary">
          <HugeIcon icon={FitToScreenIcon} size={18} />
        </button>
        <button type="button" aria-label="Zoom out" onPointerDown={(e) => e.stopPropagation()} onClick={() => zoomBy(0.8)} className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-md hover:bg-secondary">
          <HugeIcon icon={ZoomOutIcon} size={18} />
        </button>
      </div>
      {placed.length === 0 && (
        <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
          Search with the + button and add a stock to the canvas.
        </p>
      )}
    </div>
  );
}
