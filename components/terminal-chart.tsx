"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownBigIcon, ArrowUpBigIcon, Bookmark01Icon, BookmarkAdd01Icon, RefreshIcon } from "@hugeicons/core-free-icons";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { getSyncedValue, initSyncedState, setSyncedValue } from "@/lib/app-state";
import { fetchChartSeries, type Candle, type ChartSeries } from "@/lib/stats";
import { computeBollinger, computeEMA, computeMACD, computeRSI, computeSMA } from "@/lib/indicators";
import { buyPaper, formatInr, getPriceInr, sellPaper, type PaperTrade } from "@/lib/paper-trading";
import { stockBySymbol, tradingViewUrl, yahooUrl, type Stock } from "@/lib/stocks";
import { isSaved, saveStockResolved, unsaveStock } from "@/lib/saved-stocks";
import { cn } from "@/lib/utils";
import { HugeIcon } from "./huge-icon";
import { BacktestPanel } from "@/components/backtest-panel";

export type TF = "1D" | "1W" | "1M" | "2M" | "3M" | "4M" | "5M" | "6M" | "1Y" | "5Y" | "MAX";
type ChartType = "candle" | "line" | "area";
const TIMEFRAMES: TF[] = ["1D", "1W", "1M", "3M", "6M", "1Y", "5Y", "MAX"];
const CHART_TYPES: { id: ChartType; label: string }[] = [
  { id: "candle", label: "Candles" },
  { id: "line", label: "Line" },
  { id: "area", label: "Area" },
];
const TF_CONFIG: Record<TF, { range: string; interval: string }> = {
  "1D": { range: "1d", interval: "5m" },
  "1W": { range: "5d", interval: "15m" },
  "1M": { range: "1mo", interval: "1d" },
  "2M": { range: "3mo", interval: "1d" },
  "3M": { range: "3mo", interval: "1d" },
  "4M": { range: "6mo", interval: "1d" },
  "5M": { range: "6mo", interval: "1d" },
  "6M": { range: "6mo", interval: "1d" },
  "1Y": { range: "1y", interval: "1d" },
  "5Y": { range: "5y", interval: "1wk" },
  MAX: { range: "max", interval: "1wk" },
};

interface Hover {
  x: number;
  y: number;
  candle: Candle;
  index: number;
}

function formatAxisPrice(v: number) {
  const abs = Math.abs(v);
  const digits = abs >= 1000 ? 0 : abs >= 1 ? 2 : 4;
  return v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function formatPrice(v: number | null | undefined, currency = "") {
  if (v == null || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 2 : 4;
  const n = v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return currency ? `${currency} ${n}` : n;
}

function formatVol(v: number) {
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return v.toLocaleString("en-US");
}

function formatTimeLabel(t: number, tf: TF) {
  const d = new Date(t);
  if (tf === "1D") return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (tf === "1W") return d.toLocaleDateString("en-US", { month: "short", day: "numeric", hour: "numeric" });
  if (tf === "5Y" || tf === "MAX") return d.toLocaleDateString("en-US", { month: "short", year: "2-digit" });
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function formatHoverTime(t: number, tf: TF) {
  const d = new Date(t);
  if (tf === "1D" || tf === "1W") {
    return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

const COMPARE_COLORS = ["#f59e0b", "#8b5cf6", "#06b6d4"];

export type ChartNewsDot = { title: string; link: string; publisher: string; publishedAt: number | null; preview: string };
export type ChartFinanceDot = { period: string; endDate: number | null; totalRevenue: number | null; grossProfit: number | null; netIncome: number | null; operatingIncome: number | null };

export function TerminalChart({ symbol, stock: stockProp, tf: controlledTf, onTfChange, newsDots = [], financeDots = [], onAttachNews, holding = null, trades = [], onTrade }: { symbol: string; stock?: Stock | null; tf?: TF; onTfChange?: (tf: TF) => void; newsDots?: ChartNewsDot[]; financeDots?: ChartFinanceDot[]; onAttachNews?: (item: ChartNewsDot) => void; holding?: { qty: number; avgPriceInr: number } | null; trades?: PaperTrade[]; onTrade?: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [series, setSeries] = useState<ChartSeries | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const hoverRef = useRef<Hover | null>(null);
  const drawRef = useRef<(() => void) | null>(null);
  const [nonce, setNonce] = useState(0);
  const [savedTick, setSavedTick] = useState(0);
  const [internalTf, setInternalTf] = useState<TF>("1Y");
  const tf = controlledTf ?? internalTf;
  const setTf = (next: TF) => { setInternalTf(next); onTfChange?.(next); };
  const [chartType, setChartType] = useState<ChartType>("candle");
  const [showVolume, setShowVolume] = useState(true);
  const [sma20, setSma20] = useState(false);
  const [sma50, setSma50] = useState(false);
  const [ema20, setEma20] = useState(false);
  const [ema50, setEma50] = useState(false);
  const [rsi14, setRsi14] = useState(false);
  const [macdOn, setMacdOn] = useState(false);
  const [bollinger, setBollinger] = useState(false);
  const [compareSymbols, setCompareSymbols] = useState<string[]>([]);
  const [compareData, setCompareData] = useState<Record<string, ChartSeries>>({});
  const [compareUnavailable, setCompareUnavailable] = useState<string[]>([]);
  const [compareInput, setCompareInput] = useState("");
  const [menu, setMenu] = useState<"time" | "chart" | "more" | null>(null);
  const [backtestOpen, setBacktestOpen] = useState(false);
  const [view, setView] = useState<{ start: number; end: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const dragRef = useRef<{ x: number; start: number; end: number } | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ dist: number } | null>(null);
  const tapRef = useRef<{ x: number; y: number } | null>(null);
  const [activeNews, setActiveNews] = useState<{ key: string; x: number; y: number; candle: Candle; items: ChartNewsDot[] } | null>(null);
  const [activeFinance, setActiveFinance] = useState<{ key: string; x: number; y: number; candle: Candle; item: ChartFinanceDot } | null>(null);
  const [plot, setPlot] = useState<{ w: number; h: number; padL: number; padR: number; padT: number; chartBottom: number; allH: number; range: number; candles: Candle[] } | null>(null);
  // Paper trading (chart half): ₹ prices from holdings/trades are
  // converted to the chart's native currency by dividing by the live
  // {currency}INR=X rate. fxRate is null until it loads (or when the
  // rate is unavailable) — markers are skipped rather than drawn
  // with an invented rate. INR symbols use a factor of 1.
  const [fxRate, setFxRate] = useState<number | null>(null);
  const [tradeOpen, setTradeOpen] = useState(false);
  const [tradeMode, setTradeMode] = useState<"shares" | "amount">("shares");
  const [tradeQty, setTradeQty] = useState(1);
  const [tradeAmount, setTradeAmount] = useState("");
  const [trading, setTrading] = useState(false);
  const [tradeNotice, setTradeNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const tradeNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const currency = series?.currency?.toUpperCase();
    if (!currency) {
      setFxRate(null);
      return;
    }
    if (currency === "INR") {
      setFxRate(1);
      return;
    }
    let cancelled = false;
    setFxRate(null);
    void getPriceInr(symbol)
      .then(({ priceInr, price }) => {
        if (!cancelled && price > 0 && Number.isFinite(priceInr / price)) {
          setFxRate(priceInr / price);
        }
      })
      .catch(() => {
        // Rate unavailable: markers stay hidden, chart still works.
      });
    return () => {
      cancelled = true;
    };
  }, [series?.currency, symbol]);

  useEffect(() => {
    return () => {
      if (tradeNoticeTimerRef.current) clearTimeout(tradeNoticeTimerRef.current);
    };
  }, []);

  const showTradeNotice = (text: string, ok: boolean) => {
    setTradeNotice({ text, ok });
    if (tradeNoticeTimerRef.current) clearTimeout(tradeNoticeTimerRef.current);
    tradeNoticeTimerRef.current = setTimeout(() => setTradeNotice(null), 4000);
  };

  const fmtTradeQty = (n: number) => {
    const rounded = Math.round(n * 1e6) / 1e6;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(6).replace(/\.?0+$/, "");
  };

  const doTrade = async (side: "buy" | "sell") => {
    if (trading) return;
    const value = tradeMode === "amount" ? Number(tradeAmount) : tradeQty;
    const opts = tradeMode === "amount" ? ({ by: "amount" } as const) : ({ by: "shares" } as const);
    if (!Number.isFinite(value) || value <= 0) return;
    setTrading(true);
    try {
      if (side === "buy") {
        const r = await buyPaper(symbol, value, opts);
        showTradeNotice(`Bought ${fmtTradeQty(r.qty)} ${symbol} @ ${formatInr(r.priceInr)}`, true);
      } else {
        const r = await sellPaper(symbol, value, opts);
        showTradeNotice(`Sold ${fmtTradeQty(r.qty)} ${symbol} @ ${formatInr(r.priceInr)}`, true);
      }
      onTrade?.();
    } catch (err) {
      showTradeNotice(err instanceof Error ? err.message : "Trade failed", false);
    } finally {
      setTrading(false);
    }
  };
  const chartPrefsLoadedRef = useRef(false);
  const chartPrefsJustLoadedRef = useRef(false);

  // Read the persisted chart prefs from the synced store (localStorage
  // cache; D1 wins once initSyncedState() resolves) and apply them.
  const applyChartPrefs = useCallback(() => {
    try {
      const raw = getSyncedValue("stock-chart-prefs");
      if (raw) {
        const parsed = JSON.parse(raw) as { chartType?: ChartType; showVolume?: boolean; sma20?: boolean; sma50?: boolean; ema20?: boolean; ema50?: boolean; rsi14?: boolean; macdOn?: boolean; bollinger?: boolean; compareSymbols?: string[] };
        if (parsed.chartType === "candle" || parsed.chartType === "line" || parsed.chartType === "area") setChartType(parsed.chartType);
        if (typeof parsed.showVolume === "boolean") setShowVolume(parsed.showVolume);
        if (typeof parsed.sma20 === "boolean") setSma20(parsed.sma20);
        if (typeof parsed.sma50 === "boolean") setSma50(parsed.sma50);
        if (typeof parsed.ema20 === "boolean") setEma20(parsed.ema20);
        if (typeof parsed.ema50 === "boolean") setEma50(parsed.ema50);
        if (typeof parsed.rsi14 === "boolean") setRsi14(parsed.rsi14);
        if (typeof parsed.macdOn === "boolean") setMacdOn(parsed.macdOn);
        if (typeof parsed.bollinger === "boolean") setBollinger(parsed.bollinger);
        if (Array.isArray(parsed.compareSymbols)) {
          setCompareSymbols(parsed.compareSymbols.filter((s) => typeof s === "string").map((s) => s.toUpperCase()).filter((s, i, a) => s && a.indexOf(s) === i).slice(0, 3));
        }
      }
    } catch {
      // ignore corrupt storage
    } finally {
      chartPrefsLoadedRef.current = true;
    }
  }, []);

  useEffect(() => {
    // Fast path: render from the local cache immediately, then re-apply
    // once D1 has loaded (D1 wins on a device whose cache is stale).
    chartPrefsJustLoadedRef.current = true;
    applyChartPrefs();
    let cancelled = false;
    void initSyncedState().then(() => {
      if (!cancelled) applyChartPrefs();
    });
    return () => {
      cancelled = true;
    };
  }, [applyChartPrefs]);

  useEffect(() => {
    if (!chartPrefsLoadedRef.current) return;
    if (chartPrefsJustLoadedRef.current) {
      chartPrefsJustLoadedRef.current = false;
      return;
    }
    try {
      setSyncedValue("stock-chart-prefs", JSON.stringify({ chartType, showVolume, sma20, sma50, ema20, ema50, rsi14, macdOn, bollinger, compareSymbols }));
    } catch {
      // ignore storage errors
    }
  }, [chartType, showVolume, sma20, sma50, ema20, ema50, rsi14, macdOn, bollinger, compareSymbols]);
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu]);

  const stock = stockProp ?? stockBySymbol(symbol);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const cfg = TF_CONFIG[tf];
      const s = await fetchChartSeries(symbol, cfg.range, cfg.interval);
      setSeries(s);
    } catch {
      setError("Chart data unavailable");
    } finally {
      setLoading(false);
    }
  }, [symbol, tf]);

  useEffect(() => {
    load();
  }, [load, nonce]);

  // Compare series: fetched independently so a slow/failed compare fetch
  // never blocks the main chart.
  useEffect(() => {
    if (compareSymbols.length === 0) {
      setCompareData({});
      setCompareUnavailable([]);
      return;
    }
    let cancelled = false;
    const cfg = TF_CONFIG[tf];
    Promise.allSettled(
      compareSymbols.map((s) =>
        fetchChartSeries(s, cfg.range, cfg.interval).then((series) => ({ s, series })),
      ),
    ).then((results) => {
      if (cancelled) return;
      const data: Record<string, ChartSeries> = {};
      const missing: string[] = [];
      results.forEach((r, i) => {
        if (r.status === "fulfilled") data[compareSymbols[i]] = r.value.series;
        else missing.push(compareSymbols[i]);
      });
      setCompareData(data);
      setCompareUnavailable(missing);
    });
    return () => {
      cancelled = true;
    };
  }, [compareSymbols, tf]);

  const addCompare = useCallback(() => {
    const sym = compareInput.trim().toUpperCase();
    if (!sym || compareSymbols.includes(sym) || compareSymbols.length >= 3) return;
    setCompareSymbols((cur) => [...cur, sym]);
    setCompareInput("");
  }, [compareInput, compareSymbols]);

  const removeCompare = useCallback((sym: string) => {
    setCompareSymbols((cur) => cur.filter((s) => s !== sym));
  }, []);

  useEffect(() => {
    hoverRef.current = null;
    setHover(null);
  }, [symbol, tf]);

  useEffect(() => {
    if (series?.candles.length) setView({ start: 0, end: series.candles.length });
    else setView(null);
  }, [series]);

  useEffect(() => { setActiveNews(null); }, [newsDots, symbol]);
  useEffect(() => { setActiveFinance(null); }, [financeDots, symbol]);

  const stats = useMemo(() => {
    if (!series || series.candles.length === 0) return null;
    const last = series.candles[series.candles.length - 1];
    const first = series.candles[0];
    const base = tf === "1D" ? (series.prevClose ?? first.o) : first.o;
    const change = last.c - base;
    const changePct = base ? (change / base) * 100 : 0;
    const high = Math.max(...series.candles.map((c) => c.h));
    const low = Math.min(...series.candles.map((c) => c.l));
    const vol = series.candles.reduce((a, c) => a + (c.v || 0), 0);
    return { last: last.c, change, changePct, high, low, vol, currency: series.currency };
  }, [series, tf]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap || !series || series.candles.length === 0) return;

    const draw = () => {
      const hover = hoverRef.current;
      const dpr = window.devicePixelRatio || 1;
      const w = wrap.clientWidth;
      const h = wrap.clientHeight;
      if (w <= 0 || h <= 0) return;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const dark = document.documentElement.classList.contains("dark");
      const fg = dark ? "#e5e5e5" : "#171717";
      const muted = dark ? "rgba(255,255,255,0.55)" : "rgba(0,0,0,0.55)";
      const grid = dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.08)";
      const cross = dark ? "rgba(255,255,255,0.35)" : "rgba(0,0,0,0.25)";
      const up = "#16a34a";
      const down = "#dc2626";

      // Narrow screens (phones) get a tighter bottom strip so the
      // candles get more room; the right axis is sized from the
      // actual label widths below instead of a fixed 72px.
      const isNarrow = w < 640;
      const padL = 10;
      const padT = 16;
      const padB = isNarrow ? 22 : 28;
      const volH = showVolume ? Math.max(isNarrow ? 32 : 48, Math.round((h - padT - padB) * (isNarrow ? 0.12 : 0.18))) : 0;
      const rsiH = rsi14 ? 64 : 0;
      const macdH = macdOn ? 64 : 0;
      const chartBottom = h - padB - volH - rsiH - macdH;
      const volTop = chartBottom;
      const rsiTop = chartBottom + volH;
      const macdTop = rsiTop + rsiH;
      const chartH = Math.max(40, chartBottom - padT);

      const full = series.candles;
      const vStart = Math.max(0, Math.min(view?.start ?? 0, full.length - 1));
      const vEnd = Math.max(vStart + 1, Math.min(view?.end ?? full.length, full.length));
      const candles = full.slice(vStart, vEnd);
      if (candles.length === 0) return;
      const sma20Full = sma20 ? computeSMA(full, 20) : null;
      const sma50Full = sma50 ? computeSMA(full, 50) : null;
      const sma20Vis = sma20Full ? sma20Full.slice(vStart, vEnd) : null;
      const sma50Vis = sma50Full ? sma50Full.slice(vStart, vEnd) : null;
      const ema20Full = ema20 ? computeEMA(full, 20) : null;
      const ema50Full = ema50 ? computeEMA(full, 50) : null;
      const ema20Vis = ema20Full ? ema20Full.slice(vStart, vEnd) : null;
      const ema50Vis = ema50Full ? ema50Full.slice(vStart, vEnd) : null;
      const rsiFull = rsi14 ? computeRSI(full, 14) : null;
      const rsiVis = rsiFull ? rsiFull.slice(vStart, vEnd) : null;
      const macdFull = macdOn ? computeMACD(full) : null;
      const macdVis = macdFull ? macdFull.macd.slice(vStart, vEnd) : null;
      const macdSignalVis = macdFull ? macdFull.signal.slice(vStart, vEnd) : null;
      const macdHistVis = macdFull ? macdFull.histogram.slice(vStart, vEnd) : null;
      const bbFull = bollinger ? computeBollinger(full, 20, 2) : null;
      const bbUpperVis = bbFull ? bbFull.upper.slice(vStart, vEnd) : null;
      const bbLowerVis = bbFull ? bbFull.lower.slice(vStart, vEnd) : null;

      const highs = candles.map((c) => c.h);
      const lows = candles.map((c) => c.l);
      const maxV = Math.max(...candles.map((c) => c.v || 0), 1);
      let allH = Math.max(...highs);
      let allL = Math.min(...lows);
      for (const arr of [sma20Vis, sma50Vis, ema20Vis, ema50Vis, bbUpperVis, bbLowerVis]) {
        if (!arr) continue;
        for (const v of arr) { if (v != null) { if (v > allH) allH = v; if (v < allL) allL = v; } }
      }
      const padRange = (allH - allL || allH * 0.001 || 1) * 0.04;
      allH += padRange;
      allL -= padRange;
      const range = allH - allL || 1;

      // Right axis width from the actual price labels (gridlines +
      // last close), so a phone doesn't get a wide empty strip.
      ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
      let maxLabelW = 0;
      for (let i = 0; i <= 8; i++) {
        maxLabelW = Math.max(maxLabelW, ctx.measureText(formatAxisPrice(allL + (range * i) / 8)).width);
      }
      const lastC = full[full.length - 1];
      if (lastC) maxLabelW = Math.max(maxLabelW, ctx.measureText(formatAxisPrice(lastC.c)).width);
      const padR = Math.min(72, Math.max(48, Math.ceil(maxLabelW) + 12));

      const plotW = w - padL - padR;
      const cw = plotW / candles.length;
      const xFor = (i: number) => padL + i * cw + cw / 2;
      const yFor = (p: number) => padT + ((allH - p) / range) * chartH;

      ctx.clearRect(0, 0, w, h);

      // Grid + Y axis
      ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = muted;
      ctx.strokeStyle = grid;
      ctx.lineWidth = 1;
      const ticks = 8;
      for (let i = 0; i <= ticks; i++) {
        const p = allL + (range * i) / ticks;
        const yy = yFor(p);
        ctx.beginPath();
        ctx.moveTo(padL, yy);
        ctx.lineTo(w - padR, yy);
        ctx.stroke();
        ctx.fillStyle = muted;
        ctx.fillText(formatAxisPrice(p), w - padR + 6, yy + 4);
      }

      // Volume separator
      if (showVolume) {
        ctx.strokeStyle = grid;
        ctx.beginPath();
        ctx.moveTo(padL, chartBottom);
        ctx.lineTo(w - padR, chartBottom);
        ctx.stroke();
      }

      // X axis labels
      const labelCount = Math.max(2, Math.floor(plotW / 90));
      const step = Math.max(1, Math.floor(candles.length / labelCount));
      let lastYear: number | null = null;
      for (let i = 0; i < candles.length; i += step) {
        const c = candles[i];
        const x = xFor(i);
        const year = new Date(c.t).getFullYear();
        const isYearStart = lastYear === null || year !== lastYear;
        const label = isYearStart ? String(year) : formatTimeLabel(c.t, tf);
        ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
        const tw = ctx.measureText(label).width;
        const lx = Math.min(Math.max(padL, x - tw / 2), w - padR - tw);
        if (isYearStart) {
          const padX = 6;
          const bh = 18;
          const bw = tw + padX * 2;
          const bx = lx - padX;
          const by = h - 22;
          ctx.fillStyle = "#dc2626";
          ctx.fillRect(bx, by, bw, bh);
          ctx.fillStyle = "#ffffff";
          ctx.fillText(label, lx, h - 8);
        } else {
          ctx.fillStyle = muted;
          ctx.fillText(label, lx, h - 8);
        }
        lastYear = year;
      }

      // Overlay lines (SMA / EMA / Bollinger)
      const drawLine = (arr: (number | null)[] | null, color: string, width = 1.5) => {
        if (!arr) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < arr.length; i++) {
          const v = arr[i];
          if (v == null) continue;
          const x = xFor(i);
          const y = yFor(v);
          if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
      };
      drawLine(sma20Vis, "#f59e0b");
      drawLine(sma50Vis, "#8b5cf6");
      drawLine(ema20Vis, "#f97316");
      drawLine(ema50Vis, "#ec4899");
      // Bollinger Bands: light fill between upper/lower, then the two lines.
      if (bbUpperVis && bbLowerVis) {
        ctx.save();
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < bbUpperVis.length; i++) {
          const v = bbUpperVis[i];
          if (v == null) continue;
          const x = xFor(i);
          const y = yFor(v);
          if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        }
        for (let i = bbLowerVis.length - 1; i >= 0; i--) {
          const v = bbLowerVis[i];
          if (v == null) continue;
          ctx.lineTo(xFor(i), yFor(v));
        }
        ctx.closePath();
        ctx.fillStyle = dark ? "rgba(100,116,139,0.12)" : "rgba(100,116,139,0.10)";
        ctx.fill();
        ctx.restore();
        drawLine(bbUpperVis, "#64748b", 1);
        drawLine(bbLowerVis, "#64748b", 1);
      }

      // Compare series: % change lines on their own % scale (price axis
      // stays the main symbol's). Base is the first visible compare close.
      const compareLines: { symbol: string; color: string; pts: { x: number; pct: number }[]; changePct: number | null }[] = [];
      let compareYPct: ((p: number) => number) | null = null;
      {
        let pctMin = Infinity;
        let pctMax = -Infinity;
        const perSym: { symbol: string; color: string; pts: { t: number; pct: number }[]; changePct: number | null }[] = [];
        compareSymbols.forEach((sym, si) => {
          const cs = compareData[sym];
          if (!cs || cs.candles.length === 0) return;
          const visStart = candles[0].t;
          const visEnd = candles[candles.length - 1].t;
          const vis = cs.candles.filter((c) => c.t >= visStart && c.t <= visEnd);
          const baseCandles = vis.length > 0 ? vis : cs.candles;
          const base = baseCandles[0].c;
          if (!base) return;
          const pts = baseCandles.map((c) => ({ t: c.t, pct: ((c.c / base) - 1) * 100 }));
          for (const p of pts) {
            if (p.pct < pctMin) pctMin = p.pct;
            if (p.pct > pctMax) pctMax = p.pct;
          }
          perSym.push({
            symbol: sym,
            color: COMPARE_COLORS[si % COMPARE_COLORS.length],
            pts,
            changePct: pts.length ? pts[pts.length - 1].pct : null,
          });
        });
        if (perSym.length > 0) {
          if (!Number.isFinite(pctMin) || !Number.isFinite(pctMax) || pctMax - pctMin < 1e-9) {
            pctMax = (pctMax || 0) + 1;
            pctMin = (pctMin || 0) - 1;
          }
          compareYPct = (p: number) => padT + ((pctMax - p) / (pctMax - pctMin)) * chartH;
          const nearestIdx = (t: number) => {
            let lo = 0;
            let hi = candles.length - 1;
            while (lo < hi) {
              const mid = (lo + hi) >> 1;
              if (candles[mid].t < t) lo = mid + 1;
              else hi = mid;
            }
            if (lo > 0 && Math.abs(candles[lo - 1].t - t) < Math.abs(candles[lo].t - t)) return lo - 1;
            return lo;
          };
          for (const s of perSym) {
            compareLines.push({
              symbol: s.symbol,
              color: s.color,
              pts: s.pts.map((p) => ({ x: xFor(nearestIdx(p.t)), pct: p.pct })),
              changePct: s.changePct,
            });
          }
        }
      }

      // Legend: overlays + compare symbols with % change over the visible range.
      const legend: { label: string; color: string }[] = [];
      if (sma20Vis) legend.push({ label: "SMA 20", color: "#f59e0b" });
      if (sma50Vis) legend.push({ label: "SMA 50", color: "#8b5cf6" });
      if (ema20Vis) legend.push({ label: "EMA 20", color: "#f97316" });
      if (ema50Vis) legend.push({ label: "EMA 50", color: "#ec4899" });
      if (bbUpperVis) legend.push({ label: "BB 20,2", color: "#64748b" });
      for (const cl of compareLines) {
        legend.push({
          label: `${cl.symbol} ${cl.changePct == null ? "" : `${cl.changePct >= 0 ? "+" : ""}${cl.changePct.toFixed(1)}%`}`,
          color: cl.color,
        });
      }
      if (legend.length > 0) {
        ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
        let lx = padL + 4;
        let ly = padT + 14;
        for (const item of legend) {
          const itemW = ctx.measureText(item.label).width + 12;
          if (lx + itemW > w - padR - 8 && lx > padL + 4) {
            lx = padL + 4;
            ly += 14;
          }
          ctx.fillStyle = item.color;
          ctx.fillText(item.label, lx, ly);
          lx += itemW;
        }
      }

      // Series
      const seriesPrev = tf === "1D" ? (series.prevClose ?? candles[0].o) : candles[0].o;
      const trendUp = candles[candles.length - 1].c >= seriesPrev;
      const lineColor = trendUp ? up : down;
      if (chartType === "candle") {
        candles.forEach((c, i) => {
          const x = xFor(i);
          const color = c.c >= c.o ? up : down;
          ctx.strokeStyle = color;
          ctx.fillStyle = color;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x, yFor(c.h));
          ctx.lineTo(x, yFor(c.l));
          ctx.stroke();
          const bodyTop = yFor(Math.max(c.o, c.c));
          const bodyBottom = yFor(Math.min(c.o, c.c));
          const bodyH = Math.max(1, bodyBottom - bodyTop);
          const bodyW = Math.max(1, Math.min(12, cw * 0.66));
          ctx.fillRect(x - bodyW / 2, bodyTop, bodyW, bodyH);
          if (showVolume) {
            const vh = ((c.v || 0) / maxV) * (volH - 8);
            ctx.globalAlpha = 0.28;
            ctx.fillRect(x - bodyW / 2, volTop + (volH - 8) - vh, bodyW, Math.max(0, vh));
            ctx.globalAlpha = 1;
          }
        });
      } else {
        if (chartType === "area") {
          ctx.save();
          ctx.beginPath();
          candles.forEach((c, i) => {
            const x = xFor(i);
            const y = yFor(c.c);
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          });
          ctx.lineTo(xFor(candles.length - 1), chartBottom);
          ctx.lineTo(xFor(0), chartBottom);
          ctx.closePath();
          ctx.fillStyle = trendUp ? "rgba(22,163,74,0.12)" : "rgba(220,38,38,0.12)";
          ctx.fill();
          ctx.restore();
        }
        ctx.save();
        ctx.strokeStyle = lineColor;
        ctx.lineWidth = 2;
        ctx.beginPath();
        candles.forEach((c, i) => {
          const x = xFor(i);
          const y = yFor(c.c);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.restore();
        if (showVolume) {
          candles.forEach((c, i) => {
            const x = xFor(i);
            const color = c.c >= c.o ? up : down;
            const bodyW = Math.max(1, Math.min(12, cw * 0.66));
            const vh = ((c.v || 0) / maxV) * (volH - 8);
            ctx.globalAlpha = 0.22;
            ctx.fillStyle = color;
            ctx.fillRect(x - bodyW / 2, volTop + (volH - 8) - vh, bodyW, Math.max(0, vh));
            ctx.globalAlpha = 1;
          });
        }
      }

      // Compare % lines (drawn over the main series, on their own % scale)
      if (compareYPct) {
        for (const cl of compareLines) {
          if (cl.pts.length === 0) continue;
          const yPct = compareYPct;
          ctx.save();
          ctx.strokeStyle = cl.color;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          cl.pts.forEach((p, i) => {
            if (i === 0) ctx.moveTo(p.x, yPct(p.pct));
            else ctx.lineTo(p.x, yPct(p.pct));
          });
          ctx.stroke();
          ctx.restore();
        }
      }

      // Last price line
      const last = candles[candles.length - 1];
      const prev = tf === "1D" ? (series.prevClose ?? candles[0].o) : candles[0].o;
      const lastColor = last.c >= prev ? up : down;
      const ly = yFor(last.c);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = lastColor;
      ctx.beginPath();
      ctx.moveTo(padL, ly);
      ctx.lineTo(w - padR, ly);
      ctx.stroke();
      ctx.restore();

      // Last price tag
      const tagText = formatAxisPrice(last.c);
      ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
      const tagW = ctx.measureText(tagText).width + 10;
      const tagH = 18;
      const tagY = Math.min(Math.max(padT, ly - tagH / 2), chartBottom - tagH);
      ctx.fillStyle = lastColor;
      ctx.fillRect(w - padR + 2, tagY, Math.max(tagW, padR - 6), tagH);
      ctx.fillStyle = "#fff";
      ctx.fillText(tagText, w - padR + 7, tagY + 13);

      // High / Low / previous-close price tags on the right axis.
      const placedTagCenters: number[] = [tagY + tagH / 2];
      const drawAxisTag = (price: number, label: string, color: string) => {
        const y = yFor(price);
        const center = Math.min(Math.max(padT + 9, y), chartBottom - 9);
        if (placedTagCenters.some((c) => Math.abs(center - c) < 20)) return;
        const text = `${label} ${formatAxisPrice(price)}`;
        ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
        const tw = ctx.measureText(text).width + 10;
        const top = center - 9;
        ctx.fillStyle = color;
        ctx.fillRect(w - padR + 2, top, Math.max(tw, padR - 6), 18);
        ctx.fillStyle = "#fff";
        ctx.fillText(text, w - padR + 7, top + 13);
        placedTagCenters.push(center);
      };
      const axisTagColor = dark ? "#404040" : "#525252";
      const visHigh = Math.max(...candles.map((c) => c.h));
      const visLow = Math.min(...candles.map((c) => c.l));
      drawAxisTag(visHigh, "H", axisTagColor);
      drawAxisTag(visLow, "L", axisTagColor);
      if (tf === "1D" && series.prevClose != null) {
        const py = yFor(series.prevClose);
        ctx.save();
        ctx.setLineDash([2, 4]);
        ctx.strokeStyle = muted;
        ctx.beginPath();
        ctx.moveTo(padL, py);
        ctx.lineTo(w - padR, py);
        ctx.stroke();
        ctx.restore();
        drawAxisTag(series.prevClose, "PC", axisTagColor);
      }

      // Paper trading markers: position entry line + trade triangles.
      // ₹ prices are converted to native currency via fxRate; nothing
      // is drawn while the rate is unknown (never an invented rate).
      if (fxRate != null && fxRate > 0) {
        // Position marker: dashed amber line at the average entry
        // price. When the entry is outside the visible range the line
        // is clamped to the nearest plot edge so it never leaves the
        // canvas (chosen over skipping, so the position stays visible).
        if (holding && holding.qty > 0 && holding.avgPriceInr > 0) {
          const entryNative = holding.avgPriceInr / fxRate;
          const clampedEntry = Math.min(Math.max(entryNative, allL), allH);
          const ey = yFor(clampedEntry);
          ctx.save();
          ctx.setLineDash([6, 4]);
          ctx.strokeStyle = "#f59e0b";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(padL, ey);
          ctx.lineTo(w - padR, ey);
          ctx.stroke();
          ctx.restore();
          const entryLabel = `▲ ${symbol} @ ${formatInr(holding.avgPriceInr)}`;
          ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
          const lw = ctx.measureText(entryLabel).width + 12;
          const lh = 18;
          const labelTop = Math.min(Math.max(padT, ey - lh / 2), chartBottom - lh);
          ctx.fillStyle = "#f59e0b";
          ctx.fillRect(padL + 2, labelTop, lw, lh);
          ctx.fillStyle = "#171717";
          ctx.fillText(entryLabel, padL + 8, labelTop + 13);
        }
        // Trade markers: small (~7px) triangles at each trade's price,
        // at the nearest visible candle. Buys green ▲, sells red ▼.
        if (trades.length > 0 && candles.length > 0) {
          const firstT = candles[0].t;
          const lastT = candles[candles.length - 1].t;
          const nearestIdx = (t: number) => {
            let lo = 0;
            let hi = candles.length - 1;
            while (lo < hi) {
              const mid = (lo + hi) >> 1;
              if (candles[mid].t < t) lo = mid + 1;
              else hi = mid;
            }
            if (lo > 0 && Math.abs(candles[lo - 1].t - t) < Math.abs(candles[lo].t - t)) return lo - 1;
            return lo;
          };
          for (const trade of trades) {
            if (trade.time < firstT || trade.time > lastT) continue;
            const idx = nearestIdx(trade.time);
            const x = xFor(idx);
            const y = Math.min(Math.max(yFor(trade.priceInr / fxRate), padT + 4), chartBottom - 4);
            ctx.fillStyle = trade.side === "buy" ? up : down;
            ctx.beginPath();
            if (trade.side === "buy") {
              ctx.moveTo(x, y - 4);
              ctx.lineTo(x - 4, y + 3);
              ctx.lineTo(x + 4, y + 3);
            } else {
              ctx.moveTo(x, y + 4);
              ctx.lineTo(x - 4, y - 3);
              ctx.lineTo(x + 4, y - 3);
            }
            ctx.closePath();
            ctx.fill();
          }
        }
      }

      // Crosshair
      if (hover && hover.index >= 0 && hover.index < candles.length) {
        const hc = hover.candle;
        const hx = xFor(hover.index);
        const hy = yFor(hc.c);
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = cross;
        ctx.beginPath();
        ctx.moveTo(hx, padT);
        ctx.lineTo(hx, h - padB);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(padL, hy);
        ctx.lineTo(w - padR, hy);
        ctx.stroke();
        ctx.restore();

        ctx.fillStyle = fg;
        ctx.beginPath();
        ctx.arc(hx, hy, 3, 0, Math.PI * 2);
        ctx.fill();

        // Y crosshair label
        const yLabel = formatAxisPrice(hc.c);
        ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
        const yW = ctx.measureText(yLabel).width + 10;
        const yTagY = Math.min(Math.max(padT, hy - 9), chartBottom - 18);
        ctx.fillStyle = dark ? "#2a2a2a" : "#171717";
        ctx.fillRect(w - padR + 2, yTagY, Math.max(yW, padR - 6), 18);
        ctx.fillStyle = "#fff";
        ctx.fillText(yLabel, w - padR + 7, yTagY + 13);

        // X crosshair label
        const xLabel = formatHoverTime(hc.t, tf);
        const xW = ctx.measureText(xLabel).width + 10;
        const xTagX = Math.min(Math.max(padL, hx - xW / 2), w - padR - xW);
        ctx.fillStyle = dark ? "#2a2a2a" : "#171717";
        ctx.fillRect(xTagX, h - padB + 4, xW, 18);
        ctx.fillStyle = "#fff";
        ctx.fillText(xLabel, xTagX + 5, h - padB + 17);
      }

      // Volume label
      if (showVolume) {
        ctx.fillStyle = muted;
        ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText("Vol", padL + 2, chartBottom + 12);
      }

      // Oscillator panes (RSI / MACD), stacked below the volume pane.
      if (rsi14 && rsiVis) {
        ctx.strokeStyle = grid;
        ctx.beginPath();
        ctx.moveTo(padL, rsiTop);
        ctx.lineTo(w - padR, rsiTop);
        ctx.stroke();
        const paneH = Math.max(8, rsiH - 8);
        const yRsi = (v: number) => rsiTop + 4 + (1 - v / 100) * paneH;
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = grid;
        for (const g of [30, 70]) {
          const gy = yRsi(g);
          ctx.beginPath();
          ctx.moveTo(padL, gy);
          ctx.lineTo(w - padR, gy);
          ctx.stroke();
        }
        ctx.restore();
        ctx.save();
        ctx.strokeStyle = "#8b5cf6";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < rsiVis.length; i++) {
          const v = rsiVis[i];
          if (v == null) continue;
          const x = xFor(i);
          const y = yRsi(v);
          if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = muted;
        ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText("RSI 14", padL + 2, rsiTop + 12);
      }
      if (macdOn && macdVis && macdSignalVis && macdHistVis) {
        ctx.strokeStyle = grid;
        ctx.beginPath();
        ctx.moveTo(padL, macdTop);
        ctx.lineTo(w - padR, macdTop);
        ctx.stroke();
        let mMin = Infinity;
        let mMax = -Infinity;
        for (const arr of [macdVis, macdSignalVis, macdHistVis]) {
          for (const v of arr) {
            if (v == null) continue;
            if (v < mMin) mMin = v;
            if (v > mMax) mMax = v;
          }
        }
        if (Number.isFinite(mMin) && Number.isFinite(mMax)) {
          if (mMax - mMin < 1e-9) {
            mMax += 1;
            mMin -= 1;
          }
          const paneH = Math.max(8, macdH - 8);
          const yMacd = (v: number) => macdTop + 4 + ((mMax - v) / (mMax - mMin)) * paneH;
          const zeroY = yMacd(0);
          ctx.save();
          ctx.strokeStyle = grid;
          ctx.beginPath();
          ctx.moveTo(padL, zeroY);
          ctx.lineTo(w - padR, zeroY);
          ctx.stroke();
          ctx.restore();
          // Histogram bars
          const barW = Math.max(1, Math.min(12, cw * 0.66));
          for (let i = 0; i < macdHistVis.length; i++) {
            const v = macdHistVis[i];
            if (v == null) continue;
            const x = xFor(i);
            const y = yMacd(v);
            ctx.fillStyle = v >= 0 ? up : down;
            ctx.globalAlpha = 0.55;
            ctx.fillRect(x - barW / 2, Math.min(y, zeroY), barW, Math.max(1, Math.abs(y - zeroY)));
            ctx.globalAlpha = 1;
          }
          const drawMacdLine = (arr: (number | null)[], color: string) => {
            ctx.save();
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            let started = false;
            for (let i = 0; i < arr.length; i++) {
              const v = arr[i];
              if (v == null) continue;
              const x = xFor(i);
              const y = yMacd(v);
              if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
            }
            ctx.stroke();
            ctx.restore();
          };
          drawMacdLine(macdVis, "#0ea5e9");
          drawMacdLine(macdSignalVis, "#f97316");
          ctx.fillStyle = muted;
          ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.fillText("MACD", padL + 2, macdTop + 12);
        }
      }

      setPlot((prev) => {
        const next = { w, h, padL, padR, padT, chartBottom, allH, range, candles };
        if (
          prev && prev.w === next.w && prev.h === next.h && prev.padL === next.padL && prev.padR === next.padR &&
          prev.padT === next.padT && prev.chartBottom === next.chartBottom && prev.allH === next.allH && prev.range === next.range &&
          prev.candles.length === next.candles.length && prev.candles[0]?.t === next.candles[0]?.t &&
          prev.candles[next.candles.length - 1]?.t === next.candles[next.candles.length - 1]?.t
        ) return prev;
        return next;
      });
    };

    drawRef.current = draw;
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(wrap);
    return () => { ro.disconnect(); drawRef.current = null; };
  }, [series, tf, view, chartType, showVolume, sma20, sma50, ema20, ema50, rsi14, macdOn, bollinger, compareData, compareSymbols, holding, trades, fxRate]);

  const getVisible = useCallback(() => {
    const full = series?.candles ?? [];
    const start = Math.max(0, Math.min(view?.start ?? 0, Math.max(0, full.length - 1)));
    const end = Math.max(start + 1, Math.min(view?.end ?? full.length, full.length));
    return { full, start, end, candles: full.slice(start, end) };
  }, [series, view]);

  const updateHover = (clientX: number, clientY: number) => {
    const wrap = wrapRef.current;
    if (!wrap || !series || series.candles.length === 0) return;
    const { candles } = getVisible();
    if (candles.length === 0) return;
    const rect = wrap.getBoundingClientRect();
    const x = clientX - rect.left;
    const padL = 10;
    const padR = 72;
    const plotW = rect.width - padL - padR;
    const cw = plotW / candles.length;
    const idx = Math.floor((x - padL) / cw);
    if (idx >= 0 && idx < candles.length) {
      const px = padL + idx * cw + cw / 2;
      const next = { x: px, y: clientY - rect.top, candle: candles[idx], index: idx };
      const prev = hoverRef.current;
      hoverRef.current = next;
      if (!prev || prev.index !== idx || prev.candle.t !== next.candle.t) setHover(next);
      drawRef.current?.();
    } else if (hoverRef.current) {
      hoverRef.current = null;
      setHover(null);
      drawRef.current?.();
    }
  };

  const zoomView = useCallback((factor: number, anchorClientX: number) => {
    if (!series || series.candles.length === 0) return;
    const wrap = wrapRef.current;
    if (!wrap) return;
    const { full, start, end } = getVisible();
    const len = full.length;
    const visible = end - start;
    const minVisible = Math.min(20, len);
    const rect = wrap.getBoundingClientRect();
    const padL = 10;
    const padR = 72;
    const plotW = rect.width - padL - padR;
    const ratio = Math.min(1, Math.max(0, (anchorClientX - rect.left - padL) / (plotW || 1)));
    const nextVisible = Math.max(minVisible, Math.min(len, Math.round(visible * factor)));
    const delta = nextVisible - visible;
    let nextStart = Math.round(start - delta * ratio);
    let nextEnd = nextStart + nextVisible;
    if (nextStart < 0) { nextStart = 0; nextEnd = nextVisible; }
    if (nextEnd > len) { nextEnd = len; nextStart = len - nextVisible; }
    setView({ start: nextStart, end: nextEnd });
  }, [series, getVisible]);

  const onWheel = useCallback((e: WheelEvent) => {
    e.preventDefault();
    zoomView(e.deltaY < 0 ? 0.85 : 1.15, e.clientX);
  }, [zoomView]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [onWheel]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !view) return;
    try {
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size === 2) {
      // Second finger down: start a pinch, cancel any pan.
      const pts = [...pointersRef.current.values()];
      pinchRef.current = { dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) };
      dragRef.current = null;
      setIsDragging(false);
      tapRef.current = null;
      return;
    }
    tapRef.current = { x: e.clientX, y: e.clientY };
    dragRef.current = { x: e.clientX, start: view.start, end: view.end };
    setIsDragging(true);
    hoverRef.current = null;
    setHover(null);
    drawRef.current?.();
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pointers = pointersRef.current;
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && pinchRef.current) {
      const pts = [...pointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (dist > 0 && pinchRef.current.dist > 0) {
        const midX = (pts[0].x + pts[1].x) / 2;
        zoomView(pinchRef.current.dist / dist, midX);
      }
      pinchRef.current = { dist };
      return;
    }
    const drag = dragRef.current;
    const wrap = wrapRef.current;
    if (drag && wrap && series) {
      const rect = wrap.getBoundingClientRect();
      const padL = 10;
      const padR = 72;
      const plotW = rect.width - padL - padR;
      const visible = drag.end - drag.start;
      const dx = e.clientX - drag.x;
      const shift = Math.round((-dx / (plotW || 1)) * visible);
      let nextStart = drag.start + shift;
      let nextEnd = drag.end + shift;
      const len = series.candles.length;
      if (nextStart < 0) { nextStart = 0; nextEnd = visible; }
      if (nextEnd > len) { nextEnd = len; nextStart = len - visible; }
      setView({ start: nextStart, end: nextEnd });
      return;
    }
    updateHover(e.clientX, e.clientY);
  };

  const endPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const wasTap =
      tapRef.current && Math.hypot(e.clientX - tapRef.current.x, e.clientY - tapRef.current.y) < 8;
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (pointersRef.current.size === 1) {
      // One finger left after a pinch: don't start a pan with it.
      dragRef.current = null;
      setIsDragging(false);
      tapRef.current = null;
      return;
    }
    dragRef.current = null;
    setIsDragging(false);
    // A tap (no drag) shows the crosshair at that point.
    if (wasTap) updateHover(e.clientX, e.clientY);
    tapRef.current = null;
  };

  const onPointerLeave = () => {
    if (dragRef.current) return;
    hoverRef.current = null;
    setHover(null);
    drawRef.current?.();
  };

  const activeCandle = hover?.candle ?? series?.candles[series.candles.length - 1] ?? null;
  const prev = series ? (tf === "1D" ? (series.prevClose ?? series.candles[0]?.o ?? 0) : (series.candles[0]?.o ?? 0)) : 0;
  const activeChange = activeCandle ? activeCandle.c - prev : 0;
  const activeChangePct = prev ? (activeChange / prev) * 100 : 0;
  const up = activeChange >= 0;

  const newsPoints = (() => {
    if (!plot || newsDots.length === 0) return [] as Array<{ key: string; x: number; y: number; candle: Candle; items: ChartNewsDot[] }>;
    const { w, padL, padR, padT, chartBottom, allH, range, candles } = plot;
    if (candles.length === 0) return [] as Array<{ key: string; x: number; y: number; candle: Candle; items: ChartNewsDot[] }>;
    const plotW = w - padL - padR;
    const cw = plotW / candles.length;
    const xFor = (i: number) => padL + i * cw + cw / 2;
    const yFor = (p: number) => padT + ((allH - p) / range) * (chartBottom - padT);
    const buckets = new Map<number, ChartNewsDot[]>();
    for (const dot of newsDots) {
      if (!dot.publishedAt) continue;
      let bestI = -1;
      let bestD = Infinity;
      for (let i = 0; i < candles.length; i++) {
        const d = Math.abs(candles[i].t - dot.publishedAt);
        if (d < bestD) { bestD = d; bestI = i; }
      }
      if (bestI < 0) continue;
      const span = candles.length > 1 ? Math.abs(candles[1].t - candles[0].t) * 7 : Infinity;
      if (bestD > span) continue;
      const arr = buckets.get(bestI) || [];
      arr.push(dot);
      buckets.set(bestI, arr);
    }
    const pts: Array<{ key: string; x: number; y: number; candle: Candle; items: ChartNewsDot[] }> = [];
    for (const [i, items] of buckets.entries()) {
      const c = candles[i];
      pts.push({ key: String(i), x: xFor(i), y: yFor(c.c), candle: c, items });
    }
    return pts;
  })();

  const financePoints = (() => {
    if (!plot || financeDots.length === 0) return [] as Array<{ key: string; x: number; y: number; candle: Candle; item: ChartFinanceDot }>;
    const { w, padL, padR, padT, chartBottom, allH, range, candles } = plot;
    if (candles.length === 0) return [] as Array<{ key: string; x: number; y: number; candle: Candle; item: ChartFinanceDot }>;
    const plotW = w - padL - padR;
    const cw = plotW / candles.length;
    const xFor = (i: number) => padL + i * cw + cw / 2;
    const yFor = (p: number) => padT + ((allH - p) / range) * (chartBottom - padT);
    const pts: Array<{ key: string; x: number; y: number; candle: Candle; item: ChartFinanceDot }> = [];
    for (const item of financeDots) {
      if (!item.endDate) continue;
      let bestI = -1;
      let bestD = Infinity;
      for (let i = 0; i < candles.length; i++) {
        const d = Math.abs(candles[i].t - item.endDate);
        if (d < bestD) { bestD = d; bestI = i; }
      }
      if (bestI < 0) continue;
      const span = candles.length > 1 ? Math.abs(candles[1].t - candles[0].t) * 7 : Infinity;
      if (bestD > span) continue;
      const c = candles[bestI];
      pts.push({ key: `${item.period}-${item.endDate}`, x: xFor(bestI), y: Math.max(padT + 10, yFor(c.h) - 14), candle: c, item });
    }
    return pts;
  })();

  return (
    <div className="absolute inset-0 flex flex-col bg-background">
      <div className="flex items-center gap-2 border-b border-border px-2 py-1.5 sm:gap-3 sm:px-4 sm:py-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-x-1.5 sm:gap-x-2">
            <span className="min-w-0 truncate text-xs font-semibold sm:text-sm">{stock?.name ?? symbol}</span>
            <span className="shrink-0 font-mono text-[13px] text-muted-foreground sm:text-xs">{symbol}</span>
            <span className="shrink-0 font-mono text-xs font-semibold text-foreground sm:text-sm">{formatPrice(stats?.last, stats?.currency)}</span>
            <span className={cn("shrink-0 font-mono text-[13px] font-medium sm:text-xs", up ? "text-green-600" : "text-red-600")}>
              {up ? "+" : ""}{formatPrice(activeChange, "")} ({up ? "+" : ""}{activeChangePct.toFixed(2)}%)
            </span>
          </div>
          {activeCandle && (
            <div className="flex items-center gap-x-2 overflow-hidden whitespace-nowrap text-[13px] sm:gap-x-3 sm:text-[14.3px]">
              <span className="text-muted-foreground">O <span className="font-mono text-foreground">{formatPrice(activeCandle.o, "")}</span></span>
              <span className="text-muted-foreground">H <span className="font-mono text-foreground">{formatPrice(activeCandle.h, "")}</span></span>
              <span className="text-muted-foreground">L <span className="font-mono text-foreground">{formatPrice(activeCandle.l, "")}</span></span>
              <span className="text-muted-foreground">C <span className="font-mono text-foreground">{formatPrice(activeCandle.c, "")}</span></span>
              <span className="text-muted-foreground">Vol <span className="font-mono text-foreground">{formatVol(activeCandle.v || 0)}</span></span>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          <button
            type="button"
            aria-label={isSaved(symbol) ? `Remove ${symbol} from saved` : `Save ${symbol}`}
            title={isSaved(symbol) ? "Saved" : "Save stock"}
            onClick={() => {
              const s: Stock = stock ?? { symbol, name: symbol, exchange: "—", market: "Other", currency: "USD", domain: "" };
              if (isSaved(symbol)) unsaveStock(symbol);
              else saveStockResolved(s);
              setSavedTick((n) => n + 1);
            }}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border bg-card text-muted-foreground shadow-sm transition-colors hover:bg-secondary hover:text-foreground sm:h-7 sm:w-7"
          >
            <HugeIcon icon={isSaved(symbol) ? Bookmark01Icon : BookmarkAdd01Icon} size={15} className={isSaved(symbol) ? "text-primary" : undefined} />
          </button>
          <div className="relative">
            <button
              type="button"
              onClick={() => setMenu(menu === "time" ? null : "time")}
              aria-haspopup="menu"
              aria-expanded={menu === "time"}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-1.5 py-0.5 text-[14.3px] font-medium hover:bg-secondary sm:px-2 sm:py-1 sm:text-xs"
            >
              {tf}
              <ChevronDownIcon size={13} className={cn("transition-transform", menu === "time" && "rotate-180")} />
            </button>
            {menu === "time" && (
              <>
                <button type="button" aria-label="Close menu" className="fixed inset-0 z-40 cursor-default" onClick={() => setMenu(null)} />
                <div role="menu" className="absolute right-0 top-full z-50 mt-1 w-40 overflow-hidden rounded-xl border border-border bg-popover py-1 text-popover-foreground shadow-xl">
                  {TIMEFRAMES.map((t) => (
                    <button
                      key={t}
                      type="button"
                      role="menuitemradio"
                      aria-checked={tf === t}
                      onClick={() => { setTf(t); setMenu(null); }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent/10"
                    >
                      <span className="w-4 shrink-0">{tf === t && <CheckIcon size={14} />}</span>
                      {t}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          <div className="relative">
            <button
              type="button"
              onClick={() => setMenu(menu === "chart" ? null : "chart")}
              aria-haspopup="menu"
              aria-expanded={menu === "chart"}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-1.5 py-0.5 text-[14.3px] font-medium hover:bg-secondary sm:px-2 sm:py-1 sm:text-xs"
            >
              {CHART_TYPES.find((t) => t.id === chartType)?.label ?? "Candles"}
              <ChevronDownIcon size={13} className={cn("transition-transform", menu === "chart" && "rotate-180")} />
            </button>
            {menu === "chart" && (
              <>
                <button type="button" aria-label="Close menu" className="fixed inset-0 z-40 cursor-default" onClick={() => setMenu(null)} />
                <div role="menu" className="absolute right-0 top-full z-50 mt-1 max-h-[80vh] w-48 overflow-y-auto rounded-xl border border-border bg-popover py-1 text-popover-foreground shadow-xl">
                  <div className="px-3 pb-1 pt-2 text-[14.3px] font-semibold uppercase tracking-wide text-muted-foreground">Type</div>
                  {CHART_TYPES.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={chartType === t.id}
                      onClick={() => { setChartType(t.id); setMenu(null); }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent/10"
                    >
                      <span className="w-4 shrink-0">{chartType === t.id && <CheckIcon size={14} />}</span>
                      {t.label}
                    </button>
                  ))}
                  <div className="mx-2 my-1 border-t border-border" />
                  <div className="px-3 pb-1 pt-2 text-[14.3px] font-semibold uppercase tracking-wide text-muted-foreground">Indicators</div>
                  {[
                    { label: "SMA 20", on: sma20, toggle: () => setSma20((v) => !v) },
                    { label: "SMA 50", on: sma50, toggle: () => setSma50((v) => !v) },
                    { label: "EMA 20", on: ema20, toggle: () => setEma20((v) => !v) },
                    { label: "EMA 50", on: ema50, toggle: () => setEma50((v) => !v) },
                    { label: "Bollinger Bands", on: bollinger, toggle: () => setBollinger((v) => !v) },
                    { label: "RSI 14", on: rsi14, toggle: () => setRsi14((v) => !v) },
                    { label: "MACD", on: macdOn, toggle: () => setMacdOn((v) => !v) },
                  ].map((t) => (
                    <button
                      key={t.label}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={t.on}
                      onClick={t.toggle}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent/10"
                    >
                      <span className="w-4 shrink-0">{t.on && <CheckIcon size={14} />}</span>
                      {t.label}
                    </button>
                  ))}
                  <div className="mx-2 my-1 border-t border-border" />
                  <div className="px-3 pb-1 pt-2 text-[14.3px] font-semibold uppercase tracking-wide text-muted-foreground">Volume</div>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={showVolume}
                    onClick={() => setShowVolume((v) => !v)}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent/10"
                  >
                    <span className="w-4 shrink-0">{showVolume && <CheckIcon size={14} />}</span>
                    Vol
                  </button>
                  <div className="mx-2 my-1 border-t border-border" />
                  <div className="px-3 pb-1 pt-2 text-[14.3px] font-semibold uppercase tracking-wide text-muted-foreground">Compare</div>
                  <div className="flex items-center gap-1.5 px-3 py-1">
                    <input
                      type="text"
                      value={compareInput}
                      onChange={(e) => setCompareInput(e.target.value.toUpperCase())}
                      onKeyDown={(e) => { if (e.key === "Enter") addCompare(); }}
                      placeholder="Symbol"
                      aria-label="Compare symbol"
                      maxLength={12}
                      className="min-w-0 flex-1 rounded-md border border-input bg-background px-2 py-1 text-xs uppercase outline-none focus:border-ring"
                    />
                    <button
                      type="button"
                      onClick={addCompare}
                      disabled={compareSymbols.length >= 3}
                      className="shrink-0 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
                    >
                      Add
                    </button>
                  </div>
                  {compareSymbols.map((s, i) => (
                    <div key={s} className="flex items-center gap-2 px-3 py-1 text-sm">
                      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: COMPARE_COLORS[i % COMPARE_COLORS.length] }} />
                      <span className="min-w-0 flex-1 truncate font-mono">{s}</span>
                      <button
                        type="button"
                        onClick={() => removeCompare(s)}
                        aria-label={`Remove ${s} from compare`}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                  {compareSymbols.length >= 3 && (
                    <div className="px-3 py-1 text-[14.3px] text-muted-foreground">Max 3 compare symbols.</div>
                  )}
                  {compareUnavailable.length > 0 && (
                    <div className="px-3 py-1 text-[14.3px] text-muted-foreground">
                      {compareUnavailable.join(", ")} unavailable
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
          <div className="relative">
            <button
              type="button"
              onClick={() => setMenu(menu === "more" ? null : "more")}
              aria-haspopup="menu"
              aria-expanded={menu === "more"}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-1.5 py-0.5 text-[14.3px] font-medium hover:bg-secondary sm:px-2 sm:py-1 sm:text-xs"
            >
              More
              <ChevronDownIcon size={13} className={cn("transition-transform", menu === "more" && "rotate-180")} />
            </button>
            {menu === "more" && (
              <>
                <button type="button" aria-label="Close menu" className="fixed inset-0 z-40 cursor-default" onClick={() => setMenu(null)} />
                <div role="menu" className="absolute right-0 top-full z-50 mt-1 w-44 overflow-hidden rounded-xl border border-border bg-popover py-1 text-popover-foreground shadow-xl">
                  <button
                    type="button"
                    onClick={() => { if (series?.candles.length) setView({ start: 0, end: series.candles.length }); setMenu(null); }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent/10"
                  >
                    Reset zoom
                  </button>
                  <div className="mx-2 my-1 border-t border-border" />
                  <button
                    type="button"
                    onClick={() => { setBacktestOpen(true); setMenu(null); }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent/10"
                  >
                    Backtest
                  </button>
                  <div className="mx-2 my-1 border-t border-border" />
                  <button
                    type="button"
                    onClick={() => { setNonce((n) => n + 1); setMenu(null); }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent/10"
                  >
                    <HugeIcon icon={RefreshIcon} size={14} />
                    Refresh
                  </button>
                  <a href={tradingViewUrl(symbol)} target="_blank" rel="noreferrer" onClick={() => setMenu(null)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent/10">
                    TradingView
                  </a>
                  <a href={yahooUrl(symbol)} target="_blank" rel="noreferrer" onClick={() => setMenu(null)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent/10">
                    Yahoo
                  </a>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <div
        ref={wrapRef}
        className={cn("relative min-h-0 flex-1 select-none overflow-hidden", isDragging ? "cursor-grabbing" : "cursor-crosshair")}
        style={{ touchAction: "none" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onPointerLeave={onPointerLeave}
        onDoubleClick={() => { if (series?.candles.length) setView({ start: 0, end: series.candles.length }); }}
      >
        <canvas ref={canvasRef} className="block h-full w-full" />
        {newsPoints.map((p) => (
          <button
            key={p.key}
            type="button"
            className={cn(
              "absolute z-20 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-zinc-900 shadow dark:border-zinc-100",
              activeNews?.key === p.key ? "bg-white ring-2 ring-white/50 scale-110" : "bg-white hover:scale-110",
            )}
            style={{ left: p.x, top: p.y }}
            title={`${p.items.length} news item${p.items.length > 1 ? "s" : ""}`}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); setActiveFinance(null); setActiveNews((cur) => (cur?.key === p.key ? null : p)); }}
          />
        ))}
        {financePoints.map((p) => (
          <button
            key={p.key}
            type="button"
            className={cn(
              "absolute z-20 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-zinc-900 shadow dark:border-zinc-100",
              activeFinance?.key === p.key ? "bg-pink-400 ring-2 ring-pink-400/50 scale-110" : "bg-pink-400 hover:scale-110",
            )}
            style={{ left: p.x, top: p.y }}
            title={p.item.period}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); setActiveNews(null); setActiveFinance((cur) => (cur?.key === p.key ? null : p)); }}
          />
        ))}
        {activeNews && (() => {
          const left = Math.min(Math.max(12, activeNews.x), (plot?.w ?? 400) - 360);
          const top = Math.min(Math.max(12, activeNews.y + 14), (plot?.h ?? 300) - 260);
          const c = activeNews.candle;
          const chg = c.c - c.o;
          const chgPct = c.o ? (chg / c.o) * 100 : 0;
          const upC = chg >= 0;
          return (
            <>
              <button
                type="button"
                aria-label="Close news popup"
                className="absolute inset-0 z-20 cursor-default"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => setActiveNews(null)}
              />
              <div
                className="absolute z-30 w-[442px] max-h-[416px] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl flex flex-col"
                style={{ left, top }}
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div className="border-b border-border px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-semibold">News & Trade Data</div>
                    <button type="button" className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary" onClick={() => setActiveNews(null)} aria-label="Close">×</button>
                  </div>
                  <div className="mt-1 text-[14.3px] text-muted-foreground">{formatHoverTime(c.t, tf)}</div>
                  <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[14.3px]">
                    <div className="text-muted-foreground">O <span className="font-mono text-foreground">{formatPrice(c.o, "")}</span></div>
                    <div className="text-muted-foreground">H <span className="font-mono text-foreground">{formatPrice(c.h, "")}</span></div>
                    <div className="text-muted-foreground">L <span className="font-mono text-foreground">{formatPrice(c.l, "")}</span></div>
                    <div className="text-muted-foreground">C <span className="font-mono text-foreground">{formatPrice(c.c, "")}</span></div>
                    <div className="text-muted-foreground">Vol <span className="font-mono text-foreground">{formatVol(c.v || 0)}</span></div>
                    <div className={cn("font-mono font-medium", upC ? "text-green-600" : "text-red-600")}>{upC ? "+" : ""}{formatPrice(chg, "")} ({upC ? "+" : ""}{chgPct.toFixed(2)}%)</div>
                  </div>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto p-2 space-y-2">
                  {activeNews.items.map((item, i) => (
                    <div key={`${item.link}-${i}`} className="rounded-lg border border-border bg-card p-2">
                      <div className="flex items-start gap-2">
                        <a href={item.link} target="_blank" rel="noreferrer" className="min-w-0 flex-1 text-sm font-medium leading-snug hover:underline">
                          {item.title}
                        </a>
                        <button
                          type="button"
                          className="shrink-0 inline-flex h-7 items-center rounded-md border border-input bg-background px-2 text-[14.3px] font-medium hover:bg-secondary"
                          onClick={() => onAttachNews?.(item)}
                        >
                          AI
                        </button>
                      </div>
                      <div className="mt-1 text-[14.3px] text-muted-foreground">
                        {[item.publisher, item.publishedAt ? new Date(item.publishedAt).toLocaleString() : null].filter(Boolean).join(" · ")}
                      </div>
                      {item.preview && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{item.preview}</p>}
                      <a href={item.link} target="_blank" rel="noreferrer" className="mt-1 inline-block text-xs font-medium text-primary hover:underline">Open full article</a>
                    </div>
                  ))}
                </div>
              </div>
            </>
          );
        })()}
        {activeFinance && (() => {
          const left = Math.min(Math.max(12, activeFinance.x), (plot?.w ?? 400) - 340);
          const top = Math.min(Math.max(12, activeFinance.y + 14), (plot?.h ?? 300) - 220);
          const f = activeFinance.item;
          return (
            <>
              <button
                type="button"
                aria-label="Close finance popup"
                className="absolute inset-0 z-20 cursor-default"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => setActiveFinance(null)}
              />
              <div
                className="absolute z-30 w-[416px] rounded-xl border border-pink-500/30 bg-popover p-3 text-popover-foreground shadow-xl"
                style={{ left, top }}
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-pink-500">{f.period} Financials</div>
                    <div className="text-[14.3px] text-muted-foreground">{f.endDate ? new Date(f.endDate).toLocaleDateString() : "—"}</div>
                  </div>
                  <button type="button" className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary" onClick={() => setActiveFinance(null)} aria-label="Close">×</button>
                </div>
                <dl className="mt-3 space-y-1.5 text-xs">
                  {[
                    ["Total Revenue", f.totalRevenue],
                    ["Gross Profit", f.grossProfit],
                    ["Operating Income", f.operatingIncome],
                    ["Net Income", f.netIncome],
                  ].map(([label, val]) => (
                    <div key={String(label)} className="flex items-center justify-between gap-3 border-b border-border/50 pb-1 last:border-0 last:pb-0">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="font-mono font-medium text-foreground">{typeof val === "number" ? `$${formatVol(val)}` : "—"}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </>
          );
        })()}
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center bg-background/60 text-sm text-muted-foreground">Loading chart…</div>
        )}
        {error && !loading && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background text-sm">
            <span className="text-muted-foreground">{error}. Live data could not be reached.</span>
            <button type="button" onClick={() => setNonce((n) => n + 1)} className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground">Retry</button>
          </div>
        )}
        {/* Paper trading quick trade: top-left, toggled by a button. */}
        <div
          className="absolute left-2 top-2 z-20 flex flex-col items-start gap-1.5"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            aria-label={tradeOpen ? "Close quick trade" : "Open quick trade"}
            onClick={() => setTradeOpen((o) => !o)}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-card px-2 text-xs font-medium shadow-md hover:bg-secondary"
          >
            {tradeOpen ? "×" : "Trade"}
          </button>

          {tradeOpen && (
            <div className="flex flex-col gap-1.5 rounded-md border border-border bg-card p-2 shadow-lg">
              <div className="flex gap-1 rounded-md border border-border bg-muted/30 p-0.5">
                <button
                  type="button"
                  onClick={() => setTradeMode("shares")}
                  className={cn(
                    "rounded px-2 py-1 text-[14.3px] font-medium transition-colors",
                    tradeMode === "shares" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Shares
                </button>
                <button
                  type="button"
                  onClick={() => setTradeMode("amount")}
                  className={cn(
                    "rounded px-2 py-1 text-[14.3px] font-medium transition-colors",
                    tradeMode === "amount" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Amount ₹
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                {tradeMode === "shares" ? (
                  <div className="flex items-center rounded-md border border-border bg-background shadow-sm">
                    <button
                      type="button"
                      aria-label="Decrease quantity"
                      disabled={trading || tradeQty <= 1}
                      onClick={() => setTradeQty((q) => Math.max(1, q - 1))}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-l-md text-sm font-medium hover:bg-secondary disabled:opacity-40"
                    >
                      −
                    </button>
                    <span className="min-w-6 px-1 text-center font-mono text-xs font-semibold" aria-label="Quantity">
                      {tradeQty}
                    </span>
                    <button
                      type="button"
                      aria-label="Increase quantity"
                      disabled={trading}
                      onClick={() => setTradeQty((q) => q + 1)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-r-md text-sm font-medium hover:bg-secondary disabled:opacity-40"
                    >
                      +
                    </button>
                  </div>
                ) : (
                  <input
                    value={tradeAmount}
                    onChange={(e) => setTradeAmount(e.target.value.replace(/[^0-9.]/g, ""))}
                    inputMode="decimal"
                    placeholder="Amount ₹"
                    aria-label="Trade amount in rupees"
                    className="h-7 w-28 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                )}

                <button
                  type="button"
                  aria-label={`Buy ${symbol}`}
                  disabled={trading || (tradeMode === "amount" ? !(Number(tradeAmount) > 0) : tradeQty <= 0)}
                  onClick={() => void doTrade("buy")}
                  className="inline-flex h-7 items-center gap-1 rounded-md bg-green-600 px-2 text-xs font-semibold text-white shadow-sm hover:bg-green-700 disabled:opacity-50"
                >
                  <HugeIcon icon={ArrowUpBigIcon} size={14} fill="currentColor" />
                  <span className="hidden sm:inline">Buy</span>
                </button>
                <button
                  type="button"
                  aria-label={`Sell ${symbol}`}
                  disabled={trading || !holding || holding.qty <= 0 || (tradeMode === "amount" ? !(Number(tradeAmount) > 0) : tradeQty <= 0)}
                  onClick={() => void doTrade("sell")}
                  className="inline-flex h-7 items-center gap-1 rounded-md bg-red-600 px-2 text-xs font-semibold text-white shadow-sm hover:bg-red-700 disabled:opacity-50"
                >
                  <HugeIcon icon={ArrowDownBigIcon} size={14} fill="currentColor" />
                  <span className="hidden sm:inline">Sell</span>
                </button>
              </div>
            </div>
          )}

          {tradeNotice && (
            <div
              role="status"
              className={cn(
                "max-w-[338px] rounded-md border px-2 py-1 text-[14.3px] font-medium shadow-md",
                tradeNotice.ok
                  ? "border-green-600/40 bg-green-600 text-white"
                  : "border-red-600/40 bg-red-600 text-white",
              )}
            >
              {tradeNotice.text}
            </div>
          )}
        </div>
      </div>
      {backtestOpen && (
        <div className="fixed inset-0 z-[70]" role="dialog" aria-modal="true" aria-label="Backtest">
          <button type="button" aria-label="Close backtest" className="absolute inset-0 cursor-default bg-black/40" onClick={() => setBacktestOpen(false)} />
          <div className="absolute right-0 top-0 h-full w-full max-w-xl overflow-y-auto border-l border-border bg-background p-4 shadow-xl">
            <div className="mb-3 flex items-center justify-end">
              <button type="button" className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary" onClick={() => setBacktestOpen(false)} aria-label="Close backtest">
                ×
              </button>
            </div>
            <BacktestPanel symbol={symbol} tf={tf} />
          </div>
        </div>
      )}
    </div>
  );
}
