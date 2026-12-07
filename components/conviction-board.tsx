"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { decodeName } from "@pm-amm/sdk";
import { Clock01Icon, FitToScreenIcon, PinOffIcon, ZoomInIcon, ZoomOutIcon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/ui/button";
import { HugeIcon } from "@/components/huge-icon";
import { useBoardPlaced } from "@/lib/board";
import { useBetifyPaper } from "@/lib/betify-paper";
import { useBurnerWallet } from "@/lib/useBurnerWallet";
import {
  fetchLiveMarkets,
  fetchPositions,
  formatUsdcRaw,
  getReadOnlyClient,
  liveTimeLeft,
  type LiveMarket,
  type MarketPosition,
  useNow,
} from "@/lib/pm-amm";
import { fetchMarkets, marketState } from "@/lib/pm-amm-helpers";
import { useTouchLayout } from "@/lib/use-touch-layout";

const POLL_MS = 20_000;
const CARD_W = 300;
const CARD_H = 190;

/**
 * Conviction board — the Canvas view, rebuilt for Betify.
 *
 * Pinned prediction markets as draggable cards on a pannable, zoomable
 * board (drag/pan/zoom reused from the old stock canvas). A card shows
 * the question, live YES/NO prices, time left, and your position.
 * Tap a card (no drag) to open that market in Predictions and trade.
 * Positions persist via lib/board ("betify-board-placed", D1-synced).
 */
export function ConvictionBoard({
  onOpenMarket,
  onBrowseMarkets,
}: {
  onOpenMarket: (pda: string) => void;
  onBrowseMarkets: () => void;
}) {
  const [boardPlaced, setBoardPlaced] = useBoardPlaced();
  const paper = useBetifyPaper();
  const burner = useBurnerWallet({ storageKey: "betify-burner" });
  // Live clock for the pinned-card countdowns (absolute on-chain end
  // time — same live countdown every user sees).
  const nowMs = useNow();
  const [markets, setMarkets] = useState<LiveMarket[]>([]);
  const [onChain, setOnChain] = useState<Map<string, MarketPosition>>(new Map());

  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const zRef = useRef(10);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const zoomRef = useRef(1);
  const panRef = useRef({ x: 0, y: 0 });
  const panDragRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const isTouchLayout = useTouchLayout();

  // Ref mirror of the placed cards: drag handlers are captured at
  // pointerdown, so they must read the latest positions, not the
  // render-time closure.
  const placedRef = useRef(boardPlaced);
  placedRef.current = boardPlaced;

  const pinnedKey = useMemo(
    () => boardPlaced.map((p) => p.pda).sort().join(","),
    [boardPlaced],
  );

  const burnerPublicKey = burner.publicKey;

  const loadAll = useCallback(async () => {
    try {
      const client = getReadOnlyClient();
      const live = await fetchLiveMarkets(client);
      // Pinned markets can fall out of the top-50 live list (long
      // durations) — fetch them directly so their cards stay live
      // instead of wrongly reading as ended. One extra RPC call.
      const liveSet = new Set(live.map((m) => m.pda.toBase58()));
      const missing = pinnedKey.split(",").filter((p) => p && !liveSet.has(p));
      let all = live;
      if (missing.length > 0) {
        const accounts = await fetchMarkets(
          client,
          missing.map((p) => new PublicKey(p)),
        );
        const now = Math.floor(Date.now() / 1000);
        const extra: LiveMarket[] = accounts.flatMap((account, i) => {
          if (!account) return [];
          const pda = new PublicKey(missing[i]);
          return [
            {
              pda,
              account,
              name: decodeName(account.name),
              state: marketState(account, now),
              marketId: account.marketId.toString(),
              expiresAtMs: account.endTs.toNumber() * 1000,
            },
          ];
        });
        all = [...live, ...extra];
      }
      setMarkets(all);
      if (burnerPublicKey) {
        const pinnedSet = new Set(pinnedKey.split(",").filter(Boolean));
        const pinnedLive = all.filter(
          (m) =>
            pinnedSet.has(m.pda.toBase58()) &&
            !m.state.expired &&
            !m.account.resolved,
        );
        setOnChain(
          pinnedLive.length > 0
            ? await fetchPositions(client, pinnedLive, burnerPublicKey)
            : new Map(),
        );
      }
    } catch {
      // keep last data on a failed poll
    }
  }, [burnerPublicKey, pinnedKey]);

  const loadRef = useRef(loadAll);
  loadRef.current = loadAll;
  useEffect(() => {
    void loadRef.current();
    const tick = () => {
      if (document.visibilityState === "hidden") return;
      void loadRef.current();
    };
    const t = setInterval(tick, POLL_MS);
    return () => clearInterval(t);
  }, []);

  const byPda = useMemo(() => {
    const m = new Map<string, LiveMarket>();
    for (const mk of markets) m.set(mk.pda.toBase58(), mk);
    return m;
  }, [markets]);

  // Paper trades grouped by market + side (unclaimed only).
  const paperByPda = useMemo(() => {
    const m = new Map<string, { yes: number; no: number }>();
    for (const t of paper.predTrades) {
      if (t.claimed) continue;
      const prev = m.get(t.pda) ?? { yes: 0, no: 0 };
      if (t.side === "yes") prev.yes += t.tokens;
      else prev.no += t.tokens;
      m.set(t.pda, prev);
    }
    return m;
  }, [paper.predTrades]);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);
  useEffect(() => {
    panRef.current = pan;
  }, [pan]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const target = e.target as HTMLElement | null;
      let scrollEl: HTMLElement | null = target;
      while (scrollEl && scrollEl !== el) {
        const style = window.getComputedStyle(scrollEl);
        const oy = style.overflowY;
        const canScrollY =
          (oy === "auto" || oy === "scroll" || oy === "overlay") &&
          scrollEl.scrollHeight > scrollEl.clientHeight;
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

  // Pan/zoom so every card on the board is visible.
  const fitAll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const all = placedRef.current.map((c) => ({ x: c.x, y: c.y, w: CARD_W, h: CARD_H }));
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
    const nextZoom = Math.min(
      1,
      Math.max(
        0.2,
        Number(
          Math.min(
            (el.clientWidth - pad * 2) / Math.max(1, maxX - minX),
            (el.clientHeight - pad * 2) / Math.max(1, maxY - minY),
          ).toFixed(3),
        ),
      ),
    );
    const nextPan = {
      x: (el.clientWidth - (maxX - minX) * nextZoom) / 2 - minX * nextZoom,
      y: (el.clientHeight - (maxY - minY) * nextZoom) / 2 - minY * nextZoom,
    };
    zoomRef.current = nextZoom;
    panRef.current = nextPan;
    setZoom(nextZoom);
    setPan(nextPan);
  }, []);

  // On phones/tablets, fit all saved cards into view on first load so a
  // card saved off-screen (e.g. from a desktop session) is not lost.
  const didFitRef = useRef(false);
  useEffect(() => {
    if (didFitRef.current || boardPlaced.length === 0) return;
    const el = containerRef.current;
    if (!el) return;
    if (el.clientWidth >= 1024 && !window.matchMedia("(pointer: coarse)").matches) return;
    didFitRef.current = true;
    fitAll();
  }, [boardPlaced, fitAll]);

  const removePin = useCallback(
    (pda: string) => {
      setBoardPlaced(placedRef.current.filter((p) => p.pda !== pda));
    },
    [setBoardPlaced],
  );

  // Drag helper for a market card. A tap (no move) opens the market.
  const useDrag = (id: string) => {
    return (e: React.PointerEvent) => {
      if (e.button !== 0) {
        e.stopPropagation();
        return;
      }
      e.stopPropagation();
      // Keep the pointer stream coming even if the finger leaves the card.
      // Without pointer capture (and touch-action: none on the card) the
      // browser hijacks a touch drag as a scroll gesture and the card
      // never moves — this was the phone drag bug.
      try {
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      } catch {
        /* ignore */
      }
      const startX = e.clientX;
      const startY = e.clientY;
      let moved = false;
      const z = bringToFront();
      const apply = (dx: number, dy: number) => {
        const next = placedRef.current.map((c) =>
          c.pda === id ? { ...c, x: c.x + dx, y: c.y + dy, z } : c,
        );
        placedRef.current = next;
        setBoardPlaced(next);
      };
      let lastX = startX;
      let lastY = startY;
      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - lastX;
        const dy = ev.clientY - lastY;
        lastX = ev.clientX;
        lastY = ev.clientY;
        if (Math.abs(ev.clientX - startX) > 10 || Math.abs(ev.clientY - startY) > 10) {
          moved = true;
        }
        if (moved) apply(dx / zoomRef.current, dy / zoomRef.current);
      };
      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
      };
      const onUp = () => {
        cleanup();
        if (!moved) onOpenMarket(id);
      };
      const onCancel = () => {
        cleanup();
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    };
  };

  // Right-drag pans the board (desktop).
  const onBackgroundPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 2) return;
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

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 cursor-default overflow-hidden bg-background"
      style={{
        backgroundImage: `radial-gradient(circle, rgba(128,128,128,0.35) ${Math.max(0.5, zoom)}px, transparent ${Math.max(0.5, zoom)}px)`,
        backgroundSize: `${24 * zoom}px ${24 * zoom}px`,
        backgroundPosition: `${pan.x}px ${pan.y}px`,
        // The board is dragged with touch: no page scroll, pull-to-refresh
        // or callout may hijack a drag that starts here.
        touchAction: "none",
        overscrollBehavior: "none",
        WebkitTouchCallout: "none",
      }}
      onPointerDown={onBackgroundPointerDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        ref={contentRef}
        className="absolute inset-0 origin-top-left overflow-visible"
        style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
      >
        {boardPlaced.map((card) => {
          const live = byPda.get(card.pda);
          const isLive = !!live && !live.state.expired && !live.account.resolved;
          const yesPct =
            live && isLive && Number.isFinite(live.state.price)
              ? Math.round(live.state.price * 100)
              : null;
          const pos = onChain.get(card.pda);
          const paperPos = paperByPda.get(card.pda);
          return (
            <div
              key={card.pda}
              role="button"
              tabIndex={0}
              onPointerDown={useDrag(card.pda)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onOpenMarket(card.pda);
              }}
              className="absolute cursor-grab select-none rounded-lg border border-border bg-card p-3 shadow-sm transition-[box-shadow,border-color] duration-150 hover:border-foreground/20 hover:shadow-md active:cursor-grabbing"
              style={{ left: card.x, top: card.y, width: CARD_W, zIndex: card.z, touchAction: "none" }}
            >
              <div className="mb-2 flex items-start gap-2">
                <span className="min-w-0 flex-1 text-sm font-semibold leading-snug">
                  {live?.name ?? card.name}
                </span>
                <button
                  type="button"
                  aria-label={`Unpin ${live?.name ?? card.name}`}
                  title="Unpin from board"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    removePin(card.pda);
                  }}
                  className="shrink-0 rounded p-2 text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  <HugeIcon icon={PinOffIcon} size={15} />
                </button>
              </div>
              {live && isLive ? (
                <>
                  <div className="mb-2 flex gap-2">
                    <span className="flex-1 rounded-md bg-emerald-500/10 px-2.5 py-1.5 text-center">
                      <span className="block text-xs font-medium text-emerald-600">YES</span>
                      <span className="block text-base font-bold tabular-nums text-emerald-600">
                        {yesPct !== null ? `${yesPct}%` : "—"}
                      </span>
                    </span>
                    <span className="flex-1 rounded-md bg-red-500/10 px-2.5 py-1.5 text-center">
                      <span className="block text-xs font-medium text-red-500">NO</span>
                      <span className="block text-base font-bold tabular-nums text-red-500">
                        {yesPct !== null ? `${100 - yesPct}%` : "—"}
                      </span>
                    </span>
                  </div>
                  <div className="flex items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
                    <HugeIcon icon={Clock01Icon} size={13} />
                    {liveTimeLeft(live, nowMs)}
                  </div>
                </>
              ) : (
                <p className="mb-2 text-xs text-muted-foreground">
                  Ended or no longer live — unpin it, or open Predictions to see it.
                </p>
              )}
              {(pos && (pos.yes > 0 || pos.no > 0)) || paperPos ? (
                <div className="mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-xs font-medium tabular-nums">
                  {pos && pos.yes > 0 ? (
                    <span className="text-emerald-600">YES {formatUsdcRaw(pos.yes)}</span>
                  ) : null}
                  {pos && pos.no > 0 ? (
                    <span className="text-red-500">NO {formatUsdcRaw(pos.no)}</span>
                  ) : null}
                  {paperPos && paperPos.yes > 0 ? (
                    <span className="text-muted-foreground">
                      Paper YES {paperPos.yes.toFixed(2)}
                    </span>
                  ) : null}
                  {paperPos && paperPos.no > 0 ? (
                    <span className="text-muted-foreground">
                      Paper NO {paperPos.no.toFixed(2)}
                    </span>
                  ) : null}
                </div>
              ) : isLive ? (
                <p className="mt-1.5 text-xs text-muted-foreground">No position yet — tap to trade</p>
              ) : null}
            </div>
          );
        })}
      </div>
      {/* Zoom controls (touch devices have no mouse wheel) */}
      <div className="absolute bottom-3 right-3 z-40 flex flex-col gap-1.5">
        <button
          type="button"
          aria-label="Zoom in"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => zoomBy(1.25)}
          className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-md hover:bg-secondary"
        >
          <HugeIcon icon={ZoomInIcon} size={18} />
        </button>
        <button
          type="button"
          aria-label="Fit all cards in view"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => fitAll()}
          className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-md hover:bg-secondary"
        >
          <HugeIcon icon={FitToScreenIcon} size={18} />
        </button>
        <button
          type="button"
          aria-label="Zoom out"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => zoomBy(0.8)}
          className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border bg-card text-foreground shadow-md hover:bg-secondary"
        >
          <HugeIcon icon={ZoomOutIcon} size={18} />
        </button>
      </div>
      {boardPlaced.length === 0 && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="text-sm text-muted-foreground">
            Pin markets from Predictions to build your board
          </p>
          <Button type="button" onClick={onBrowseMarkets}>
            Browse markets
          </Button>
        </div>
      )}
    </div>
  );
}
