/**
 * The drawing kit every production shares: easing, text, shapes, the avatar,
 * the GitPulse mark and film grain. A production's draw.ts only writes its
 * scenes; everything here is plain canvas and a pure function of its inputs.
 */

import { MONTHS, MONTHS_LONG } from "../../archetypes";
import { rnd } from "../timeline";

export interface Assets {
  font: string;
  mono: string;
  /** A display face for titles, with heavy weights. */
  display?: string;
  avatar: CanvasImageSource | null;
  name: string;
  login: string;
  site: string;
}

export type Ctx = CanvasRenderingContext2D;
export type P = { x: number; y: number };
/** A production's frame: a pure function of time. */
export type FrameFn = (ctx: Ctx, plan: import("../timeline").Plan, a: Assets, t: number) => void;

/** Serif titles for the film production: system serifs only, nothing to load. */
export const SERIF = "'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, 'Times New Roman', serif";

// ── Easing ──
export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a: number, b: number, x: number) => a + (b - a) * x;
export const outCubic = (x: number) => 1 - (1 - clamp(x)) ** 3;
export const inCubic = (x: number) => clamp(x) ** 3;
export const inOutCubic = (x: number) => {
  const v = clamp(x);
  return v < 0.5 ? 4 * v * v * v : 1 - (-2 * v + 2) ** 3 / 2;
};
export const outQuint = (x: number) => 1 - (1 - clamp(x)) ** 5;
export const outBack = (x: number) => {
  const v = clamp(x);
  return 1 + 2.4 * (v - 1) ** 3 + 1.4 * (v - 1) ** 2;
};
/** A spring that settles at 1 with one soft overshoot. */
export const spring = (x: number) => {
  if (x <= 0) return 0;
  if (x >= 1.6) return 1;
  return 1 - Math.exp(-6.5 * x) * Math.cos(9 * x);
};
/** A short bounce that peaks then settles: for a thing landing. */
export const bump = (x: number) => (x <= 0 || x >= 1 ? 0 : Math.sin(Math.PI * x) * (1 - x));
/** Progress of a step that starts at `at` and takes `dur`. */
export const prog = (lt: number, at: number, dur: number) => clamp((lt - at) / dur);

// ── Colour ──
export const hexRgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
export const rgba = (hex: string, a: number) => `rgba(${hexRgb(hex).join(",")},${a})`;

// ── Text ──
export interface TextOpts {
  weight?: number;
  color?: string;
  align?: CanvasTextAlign;
  alpha?: number;
  spacing?: number;
  maxW?: number;
  mono?: boolean;
  /** A font family that overrides the production's (e.g. SERIF). */
  family?: string;
  italic?: boolean;
  baseline?: CanvasTextBaseline;
}

function setFont(ctx: Ctx, a: Assets, size: number, o: TextOpts, spacing: number) {
  const fam = o.family ?? (o.mono ? a.mono : a.font);
  ctx.font = `${o.italic ? "italic " : ""}${o.weight ?? 500} ${size}px ${fam}`;
  if ("letterSpacing" in ctx) (ctx as Ctx & { letterSpacing: string }).letterSpacing = `${spacing}px`;
}

export function text(ctx: Ctx, a: Assets, s: string, x: number, y: number, size: number, o: TextOpts = {}) {
  if ((o.alpha ?? 1) <= 0.001 || !s) return;
  ctx.save();
  ctx.globalAlpha *= clamp(o.alpha ?? 1);
  const sp = o.spacing ?? 0;
  let sz = size;
  setFont(ctx, a, sz, o, sp);
  if (o.maxW) {
    while (sz > size * 0.45 && ctx.measureText(s).width > o.maxW) {
      sz -= 2;
      setFont(ctx, a, sz, o, sp * (sz / size));
    }
    if (ctx.measureText(s).width > o.maxW) {
      while (s.length > 1 && ctx.measureText(`${s}…`).width > o.maxW) s = s.slice(0, -1);
      s = `${s.trimEnd()}…`;
    }
  }
  ctx.fillStyle = o.color ?? "#ffffff";
  ctx.textAlign = o.align ?? "center";
  ctx.textBaseline = o.baseline ?? "alphabetic";
  ctx.fillText(s, x, y);
  ctx.restore();
}

export function measure(ctx: Ctx, a: Assets, s: string, size: number, o: TextOpts = {}) {
  setFont(ctx, a, size, o, o.spacing ?? 0);
  return ctx.measureText(s).width;
}

/** Text that springs up into place as p goes 0 → 1. */
export function pop(ctx: Ctx, a: Assets, s: string, x: number, y: number, size: number, p: number, o: TextOpts = {}) {
  if (p <= 0) return;
  const k = spring(p * 1.6);
  ctx.save();
  ctx.translate(x, y + (1 - k) * 40);
  const sc = 0.92 + 0.08 * k;
  ctx.scale(sc, sc);
  text(ctx, a, s, 0, 0, size, { ...o, alpha: (o.alpha ?? 1) * clamp(p * 2.5) });
  ctx.restore();
}

/** Text typed out character by character; returns the caret's x. */
export function typed(ctx: Ctx, a: Assets, s: string, x: number, y: number, size: number, chars: number, o: TextOpts = {}) {
  const shown = s.slice(0, Math.max(0, Math.floor(chars)));
  text(ctx, a, shown, x, y, size, { ...o, align: "left" });
  return x + measure(ctx, a, shown, size, o);
}

/** Wraps text into lines no wider than w. */
export function wrap(ctx: Ctx, a: Assets, s: string, size: number, w: number, o: TextOpts = {}) {
  const words = s.split(" ");
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const tryLine = line ? `${line} ${word}` : word;
    if (measure(ctx, a, tryLine, size, o) > w && line) {
      lines.push(line);
      line = word;
    } else line = tryLine;
  }
  if (line) lines.push(line);
  return lines;
}

// ── Shapes ──
export function rrect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, Math.max(0, w), Math.max(0, h), Math.max(0, Math.min(r, w / 2, h / 2)));
}

export function circle(ctx: Ctx, x: number, y: number, r: number, fill: string, alpha = 1) {
  if (r <= 0 || alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export function ring(ctx: Ctx, x: number, y: number, r: number, color: string, width: number, alpha = 1, from = 0, to = Math.PI * 2) {
  if (r <= 0 || alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.arc(x, y, r, from, to);
  ctx.stroke();
  ctx.restore();
}

/** A soft radial glow; `rgb` as "r,g,b". */
export function glow(ctx: Ctx, x: number, y: number, r: number, alpha: number, rgb: string) {
  if (alpha <= 0 || r <= 0) return;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, `rgba(${rgb},${alpha})`);
  g.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

export function star(ctx: Ctx, x: number, y: number, r: number, rot: number, fill: string, alpha = 1) {
  if (alpha <= 0 || r <= 0) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rr = i % 2 ? r * 0.45 : r;
    const ang = -Math.PI / 2 + (i * Math.PI) / 5;
    ctx.lineTo(Math.cos(ang) * rr, Math.sin(ang) * rr);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

/** Lucide's Activity line, the app's mark, in a 24 × 24 box at (x, y), scaled by k. */
export function pulseLine(ctx: Ctx, x: number, y: number, k: number, color: string, width = 2.25, progress = 1) {
  const pts: [number, number][] = [[2, 12], [6, 12], [9, 3], [15, 21], [18, 12], [22, 12]];
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(k, k);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  const lens = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]));
  let left = lens.reduce((s, l) => s + l, 0) * clamp(progress);
  ctx.beginPath();
  ctx.moveTo(...pts[0]);
  for (let i = 1; i < pts.length && left > 0; i++) {
    const f = Math.min(1, left / lens[i - 1]);
    ctx.lineTo(pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f);
    left -= lens[i - 1];
  }
  ctx.stroke();
  ctx.restore();
}

/** The GitPulse mark: a rounded tile with the pulse line, and the name beside it, centred on cx. */
export function mark(ctx: Ctx, a: Assets, cx: number, y: number, p: number, o: { tile: string; edge: string; line: string; ink: string; family?: string }) {
  if (p <= 0) return;
  const k = spring(p * 1.6);
  const size = 96;
  const gap = 28;
  const wordW = measure(ctx, a, "GitPulse", 66, { weight: 600, family: o.family });
  const left = cx - (size + gap + wordW) / 2;
  const s = size * k;
  const x = left + (size - s) / 2;
  const yy = y + (size - s) / 2;
  rrect(ctx, x, yy, s, s, s * 0.22);
  ctx.fillStyle = o.tile;
  ctx.fill();
  ctx.strokeStyle = o.edge;
  ctx.lineWidth = 2;
  ctx.stroke();
  pulseLine(ctx, x + s * 0.24, yy + s * 0.24, (s * 0.52) / 24, o.line, 2.4);
  text(ctx, a, "GitPulse", left + size + gap, y + 70, 66, { weight: 600, align: "left", alpha: clamp(p * 2), color: o.ink, family: o.family });
}

/** The avatar in a circle; `pixel` > 1 draws it as blocks of that many source pixels. */
export function avatar(ctx: Ctx, a: Assets, x: number, y: number, r: number, o: { ring?: string; ringW?: number; pixel?: number; filter?: string; square?: boolean } = {}) {
  if (r <= 0.5) return;
  ctx.save();
  ctx.beginPath();
  if (o.square) ctx.rect(x - r, y - r, r * 2, r * 2);
  else ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.clip();
  if (a.avatar) {
    if (o.filter) ctx.filter = o.filter;
    if (o.pixel && o.pixel > 1) {
      const n = Math.max(4, Math.round((r * 2) / o.pixel));
      const tmp = pixelCanvas(n);
      if (tmp) {
        const g = tmp.getContext("2d")!;
        g.clearRect(0, 0, n, n);
        g.drawImage(a.avatar, 0, 0, n, n);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(tmp, x - r, y - r, r * 2, r * 2);
        ctx.imageSmoothingEnabled = true;
      }
    } else ctx.drawImage(a.avatar, x - r, y - r, r * 2, r * 2);
    ctx.filter = "none";
  } else {
    ctx.fillStyle = "rgba(255,255,255,0.15)";
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    text(ctx, a, (a.name || a.login).slice(0, 1).toUpperCase(), x, y + r * 0.36, r, { weight: 600 });
  }
  ctx.restore();
  if (o.ring) {
    ctx.strokeStyle = o.ring;
    ctx.lineWidth = o.ringW ?? Math.max(2, r * 0.04);
    ctx.beginPath();
    if (o.square) ctx.rect(x - r, y - r, r * 2, r * 2);
    else ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
  }
}

const pixelCanvases = new Map<number, HTMLCanvasElement>();
function pixelCanvas(n: number) {
  if (typeof document === "undefined") return null;
  let c = pixelCanvases.get(n);
  if (!c) {
    c = document.createElement("canvas");
    c.width = c.height = n;
    pixelCanvases.set(n, c);
  }
  return c;
}

// ── Texture ──
let grainTex: CanvasPattern | null = null;
function grainPattern(ctx: Ctx) {
  if (grainTex || typeof document === "undefined") return grainTex;
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  const img = g.createImageData(256, 256);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = rnd(i * 0.37) > 0.5 ? 255 : 0;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = Math.floor(rnd(i * 0.91) * 255);
  }
  g.putImageData(img, 0, 0);
  return (grainTex = ctx.createPattern(c, "repeat"));
}

/** Film grain that moves every frame. */
export function grain(ctx: Ctx, t: number, alpha: number, w: number, h: number) {
  const pat = grainPattern(ctx);
  if (!pat || alpha <= 0) return;
  const f = Math.floor(t * 24);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(-Math.floor(rnd(f) * 256), -Math.floor(rnd(f + 1) * 256));
  ctx.fillStyle = pat;
  ctx.fillRect(0, 0, w + 256, h + 256);
  ctx.restore();
}

export function vignette(ctx: Ctx, w: number, h: number, rgb: string, strength: number) {
  const v = ctx.createRadialGradient(w / 2, h * 0.47, h * 0.28, w / 2, h / 2, h * 0.75);
  v.addColorStop(0, `rgba(${rgb},0)`);
  v.addColorStop(1, `rgba(${rgb},${strength})`);
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, w, h);
}

// ── Numbers and dates ──
export const comma = (n: number) => Math.round(n).toLocaleString("en-US");
/** The value at progress p, counted up like an odometer. */
export const countTo = (v: number, p: number) => Math.round(v * clamp(p));
export const fmtDate = (d: string, long = false) => {
  const [, m, day] = d.split("-").map(Number);
  return `${(long ? MONTHS_LONG : MONTHS)[m - 1]} ${day}`;
};

// ── Scenes ──
export interface Moment {
  /** The scene on screen and its local time. */
  s: import("../timeline").Scene;
  lt: number;
  /** The scene being replaced while the cut runs, and its local time. */
  prev: import("../timeline").Scene | null;
  plt: number;
  /** Progress of the cut into `s`, 0 → 1 over plan.pan (1 once it is done). */
  k: number;
}

export function momentAt(plan: import("../timeline").Plan, t: number): Moment {
  let i = plan.scenes.length - 1;
  while (i > 0 && t < plan.scenes[i].start) i--;
  const s = plan.scenes[i];
  const lt = t - s.start;
  const prev = i > 0 && lt < plan.pan ? plan.scenes[i - 1] : null;
  return { s, lt, prev, plt: prev ? t - prev.start : 0, k: prev ? clamp(lt / plan.pan) : 1 };
}
