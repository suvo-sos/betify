"use client";

import * as React from "react";

/**
 * HeroField — ported from the Onward Summit template's GlyphField
 * (components/onward-summit-template/onward-summit-template.tsx).
 * A canvas of tiny glyphs (default "arrow") that lean away from the
 * pointer, ripple out from a click, shimmer on their own, and part
 * around the title. Hero mode only. Respects prefers-reduced-motion.
 */

export type HeroGlyph = "arrow" | "plus" | "ring" | "dot";

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The signed angle in (-PI, PI] that turns 0 into a.
function shortestAngle(a: number): number {
  const T = Math.PI * 2;
  let r = (((a + Math.PI) % T) + T) % T - Math.PI;
  if (r === -Math.PI) r = Math.PI;
  return r;
}

// How much of each glyph colour a cell of the field gets, at (u, v) in the
// box (0..1 each) with the box's width / height. Light glyphs live on the
// deep blue, dark ones on the lighter blue, and both part around the title.
function fieldWeights(u: number, v: number, aspect: number): [number, number] {
  const rise = 0.3 + 0.7 * smoothstep(0.02, 0.48, v);
  const light = rise * (1 - smoothstep(0.5, 0.74, v));
  const dark = smoothstep(0.54, 0.72, v) * (1 - smoothstep(0.8, 0.985, v));
  const dx = (u - 0.5) * aspect;
  const dy = (v - 0.47) * 1.25;
  const d = Math.sqrt(dx * dx + dy * dy);
  const part = 0.1 + 0.9 * smoothstep(0.1, 0.4, d);
  return [light * part, dark * part * 0.9];
}

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = React.useState(false);
  React.useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    on();
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

function drawGlyph(ctx: CanvasRenderingContext2D, kind: HeroGlyph, s: number) {
  // in a unit box of side s, centred
  const h = s * 0.31;
  const c = s / 2;
  ctx.beginPath();
  if (kind === "plus") {
    ctx.moveTo(c - h, c);
    ctx.lineTo(c + h, c);
    ctx.moveTo(c, c - h);
    ctx.lineTo(c, c + h);
    ctx.stroke();
  } else if (kind === "ring") {
    ctx.arc(c, c, h * 0.78, 0, Math.PI * 2);
    ctx.stroke();
  } else if (kind === "dot") {
    ctx.arc(c, c, h * 0.42, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // arrow (default): diagonal shaft + arrowhead
    ctx.moveTo(c - h, c + h);
    ctx.lineTo(c + h, c - h);
    ctx.moveTo(c - h * 0.15, c - h);
    ctx.lineTo(c + h, c - h);
    ctx.lineTo(c + h, c + h * 0.15);
    ctx.stroke();
  }
}

export function HeroField({
  glyph = "arrow",
  light,
  dark,
  reduced,
  cell = 13,
}: {
  glyph?: HeroGlyph;
  light: string;
  dark: string;
  reduced: boolean;
  cell?: number;
}) {
  const wrapRef = React.useRef(null as HTMLDivElement | null);
  const canvasRef = React.useRef(null as HTMLCanvasElement | null);

  React.useEffect(() => {
    const wrap = wrapRef.current;
    const cv = canvasRef.current;
    const host = wrap?.parentElement;
    if (!wrap || !cv || !host) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;

    let W = 0;
    let H = 0;
    let dpr = 1;
    let n = 0;
    let xs = new Float32Array(0);
    let ys = new Float32Array(0);
    let wl = new Float32Array(0);
    let wd = new Float32Array(0);
    let grain = new Float32Array(0);
    let ang = new Float32Array(0);
    let scl = new Float32Array(0);
    let spriteL: HTMLCanvasElement | null = null;
    let spriteD: HTMLCanvasElement | null = null;
    const ptr = { x: 0, y: 0, on: false };
    const ripples: { x: number; y: number; t0: number }[] = [];
    let raf = 0;
    let visible = true;
    const half = cell / 2;

    const sprite = (color: string) => {
      const c = document.createElement("canvas");
      const px = Math.ceil(cell * dpr * 2);
      c.width = c.height = px;
      const g = c.getContext("2d");
      if (!g) return c;
      g.scale(px / cell, px / cell);
      g.strokeStyle = g.fillStyle = color;
      g.lineWidth = Math.max(1.05, cell * 0.105);
      g.lineCap = "square";
      g.lineJoin = "miter";
      drawGlyph(g, glyph, cell);
      return c;
    };

    const layout = () => {
      const r = wrap.getBoundingClientRect();
      W = Math.max(1, r.width);
      H = Math.max(1, r.height);
      dpr = Math.min(2, window.devicePixelRatio || 1);
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
      cv.style.width = W + "px";
      cv.style.height = H + "px";
      const cols = Math.ceil(W / cell) + 1;
      const rows = Math.ceil(H / cell) + 1;
      n = cols * rows;
      xs = new Float32Array(n);
      ys = new Float32Array(n);
      wl = new Float32Array(n);
      wd = new Float32Array(n);
      grain = new Float32Array(n);
      ang = new Float32Array(n);
      scl = new Float32Array(n).fill(1);
      const ox = (W - (cols - 1) * cell) / 2;
      const oy = (H - (rows - 1) * cell) / 2;
      const rand = mulberry32(cols * 977 + rows);
      for (let j = 0, k = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++, k++) {
          const x = ox + i * cell;
          const y = oy + j * cell;
          const w = fieldWeights(x / W, y / H, W / H);
          xs[k] = x;
          ys[k] = y;
          wl[k] = w[0];
          wd[k] = w[1];
          grain[k] = 0.5 + 0.5 * rand();
        }
      }
      spriteL = sprite(light);
      spriteD = sprite(dark);
    };

    const draw = (t: number) => {
      if (!spriteL || !spriteD) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, cv.width, cv.height);
      const R = 150;
      const R2 = R * R;
      for (let q = ripples.length - 1; q >= 0; q--) if (t - ripples[q].t0 > 1900) ripples.splice(q, 1);
      let busy = ripples.length > 0;
      for (let i = 0; i < n; i++) {
        const a0 = wl[i];
        const b0 = wd[i];
        if (a0 + b0 < 0.012) continue;
        const x = xs[i];
        const y = ys[i];
        let tA = 0;
        let tS = 1;
        let boost = 0;
        if (!reduced) {
          if (ptr.on) {
            const dx = x - ptr.x;
            const dy = y - ptr.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < R2) {
              let w = 1 - Math.sqrt(d2) / R;
              w = w * w * (3 - 2 * w);
              tA = shortestAngle(Math.atan2(dy, dx) + Math.PI / 4) * w;
              tS = 1 + 0.75 * w;
              boost = 0.55 * w;
            }
          }
          for (const rp of ripples) {
            const age = t - rp.t0;
            const dx = x - rp.x;
            const dy = y - rp.y;
            const dd = Math.abs(Math.sqrt(dx * dx + dy * dy) - age * 0.62);
            if (dd < 56) {
              const k = (1 - dd / 56) * (1 - age / 1900);
              tS += 0.9 * k;
              boost += 0.7 * k;
              tA += shortestAngle(Math.atan2(dy, dx) + Math.PI / 4) * k * 0.6;
            }
          }
          ang[i] += (tA - ang[i]) * 0.12;
          scl[i] += (tS - scl[i]) * 0.16;
          if (Math.abs(ang[i] - tA) > 0.004 || Math.abs(scl[i] - tS) > 0.004) busy = true;
        }
        const shimmer = reduced ? 1 : 0.8 + 0.2 * Math.sin((x + y * 0.8) * 0.011 - t * 0.0012);
        const g = grain[i] * shimmer;
        const tot = a0 + b0;
        const la = clamp(a0 * g + boost * (a0 / tot) * 0.7, 0, 1);
        const da = clamp(b0 * g + boost * (b0 / tot) * 0.7, 0, 1);
        const a = ang[i];
        const s = scl[i];
        const plain = Math.abs(a) < 0.003 && Math.abs(s - 1) < 0.003;
        if (plain) ctx.setTransform(dpr, 0, 0, dpr, dpr * x, dpr * y);
        else {
          const c = Math.cos(a) * s * dpr;
          const sn = Math.sin(a) * s * dpr;
          ctx.setTransform(c, sn, -sn, c, dpr * x, dpr * y);
        }
        if (la > 0.01) {
          ctx.globalAlpha = la;
          ctx.drawImage(spriteL, -half, -half, cell, cell);
        }
        if (da > 0.01) {
          ctx.globalAlpha = da;
          ctx.drawImage(spriteD, -half, -half, cell, cell);
        }
      }
      ctx.globalAlpha = 1;
      return busy;
    };

    const loop = (t: number) => {
      raf = 0;
      draw(t);
      if (visible && !reduced) raf = requestAnimationFrame(loop);
    };
    const start = () => {
      if (!raf && visible && !reduced) raf = requestAnimationFrame(loop);
    };

    layout();
    draw(performance.now());

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => {
      layout();
      draw(performance.now());
    }) : null;
    ro?.observe(wrap);
    const io = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver((es) => {
      visible = es.some((e) => e.isIntersecting);
      if (visible) start();
      else if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    }) : null;
    io?.observe(wrap);

    const local = (e: PointerEvent) => {
      const r = wrap.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const p = local(e);
      ptr.x = p.x;
      ptr.y = p.y;
      ptr.on = true;
    };
    const leave = () => {
      ptr.on = false;
    };
    const down = (e: PointerEvent) => {
      if (reduced) return;
      if ((e.target as HTMLElement | null)?.closest?.("a,button,input,select,textarea,label")) return;
      const p = local(e);
      ripples.push({ x: p.x, y: p.y, t0: performance.now() });
      if (ripples.length > 4) ripples.shift();
    };
    host.addEventListener("pointermove", move);
    host.addEventListener("pointerleave", leave);
    host.addEventListener("pointerdown", down);
    // an opening pulse from the centre of the hero
    const intro = !reduced ? setTimeout(() => ripples.push({ x: W / 2, y: H * 0.47, t0: performance.now() }), 350) : 0;
    start();

    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(intro);
      ro?.disconnect();
      io?.disconnect();
      host.removeEventListener("pointermove", move);
      host.removeEventListener("pointerleave", leave);
      host.removeEventListener("pointerdown", down);
    };
  }, [glyph, light, dark, reduced, cell]);

  return (
    <div ref={wrapRef} className="tt-hero-field" aria-hidden="true">
      <canvas ref={canvasRef} className="tt-hero-canvas" />
    </div>
  );
}
