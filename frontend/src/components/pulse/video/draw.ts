/**
 * The pictures of the Year in Pulse video. `drawFrame(ctx, plan, assets, t)`
 * is a pure function of time: the live player and the MP4 encoder both call it,
 * so the preview and the file are the same frames.
 *
 * One idea per scene on a calm dark stage, always in the same places: a label,
 * one big number, one simple picture and one line of context. Each scene lifts
 * away as the next one rises in.
 */

import { comma, compact, languageColor } from "@/lib/format";
import { ARCHETYPES, MONTHS, MONTHS_LONG } from "../archetypes";
import { cardStats } from "../share-card";
import { COUNT_LEN, H, W, sceneAt, type Plan, type Scene } from "./timeline";

export interface Assets {
  font: string;
  avatar: CanvasImageSource | null;
  name: string;
  login: string;
  site: string;
}

type Ctx = CanvasRenderingContext2D;

// ── Easing and timing ──
const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const outCubic = (x: number) => 1 - (1 - clamp(x)) ** 3;
const inCubic = (x: number) => clamp(x) ** 3;
const inOut = (x: number) => {
  const y = clamp(x);
  return y < 0.5 ? 4 * y ** 3 : 1 - (-2 * y + 2) ** 3 / 2;
};
const outBack = (x: number) => {
  const c = 1.5;
  const y = clamp(x) - 1;
  return 1 + (c + 1) * y ** 3 + c * y ** 2;
};
/** 0 → 1 as an element arrives at `at` seconds into its scene. */
const enter = (lt: number, at: number, d = 0.55) => outCubic((lt - at) / d);
/** The count-up value at scene time lt; the score's ticks follow the same curve. */
const counted = (s: Scene, lt: number, value: number) =>
  Math.round(value * outCubic((lt - (s.countAt ?? 0)) / COUNT_LEN));

// ── Layout: one centred column, the same rows in every scene ──
const CX = W / 2;
const PAD = 100;
const INNER = W - PAD * 2;
const ROW = { label: 560, hero: 790, unit: 880, caption: 1580 };
const MUTED = "rgba(255,255,255,0.62)";
const FAINT = "rgba(255,255,255,0.4)";

// ── Drawing helpers ──
function font(ctx: Ctx, a: Assets, size: number, weight = 700, spacing = 0) {
  ctx.font = `${weight} ${size}px ${a.font}`;
  if ("letterSpacing" in ctx) (ctx as Ctx & { letterSpacing: string }).letterSpacing = `${spacing}px`;
}

interface TextOpts {
  weight?: number;
  color?: string | CanvasGradient;
  align?: CanvasTextAlign;
  alpha?: number;
  spacing?: number;
  maxW?: number;
}

function text(ctx: Ctx, a: Assets, s: string, x: number, y: number, size: number, o: TextOpts = {}) {
  if ((o.alpha ?? 1) <= 0) return;
  ctx.save();
  ctx.globalAlpha *= o.alpha ?? 1;
  let sz = size;
  font(ctx, a, sz, o.weight ?? 700, o.spacing ?? 0);
  if (o.maxW) {
    // Shrink a little, then shorten with an ellipsis rather than become unreadable.
    while (sz > size * 0.6 && ctx.measureText(s).width > o.maxW) {
      sz -= 4;
      font(ctx, a, sz, o.weight ?? 700, o.spacing ?? 0);
    }
    if (ctx.measureText(s).width > o.maxW) {
      while (s.length > 1 && ctx.measureText(`${s}…`).width > o.maxW) s = s.slice(0, -1);
      s = `${s.trimEnd()}…`;
    }
  }
  ctx.fillStyle = o.color ?? "#fff";
  ctx.textAlign = o.align ?? "center";
  ctx.textBaseline = "alphabetic";
  // Letter spacing trails the last letter too; shift by half of it so centred text is truly centred.
  const sp = o.spacing ?? 0;
  ctx.fillText(s, ctx.textAlign === "center" ? x + sp / 2 : x, y);
  ctx.restore();
}

/** Text that rises into place as it fades in. */
function rise(ctx: Ctx, a: Assets, s: string, x: number, y: number, size: number, p: number, o: TextOpts = {}) {
  text(ctx, a, s, x, y + (1 - p) * 50, size, { ...o, alpha: (o.alpha ?? 1) * p });
}

/** Splits text into lines no wider than maxW. */
function wrap(ctx: Ctx, a: Assets, s: string, size: number, weight: number, maxW: number): string[] {
  font(ctx, a, size, weight);
  const lines: string[] = [];
  let line = "";
  for (const word of s.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > maxW) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function rrect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, Math.max(0, w), Math.max(0, h), Math.max(0, Math.min(r, w / 2, h / 2)));
}

function grad(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, from: string, to: string) {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  g.addColorStop(0, from);
  g.addColorStop(1, to);
  return g;
}

function glow(ctx: Ctx, x: number, y: number, r: number, color: string, alpha: number) {
  if (alpha <= 0 || r <= 0) return;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color);
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.save();
  ctx.globalAlpha *= clamp(alpha);
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
  ctx.restore();
}

/** A rounded panel, faintly lighter than the stage. */
function panel(ctx: Ctx, x: number, y: number, w: number, h: number, alpha = 1, r = 28) {
  if (alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  rrect(ctx, x, y, w, h, r);
  ctx.fillStyle = "rgba(255,255,255,0.055)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.1)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

/** A centred capsule with text in it. */
function pill(ctx: Ctx, a: Assets, s: string, y: number, size: number, color: string, p: number) {
  if (p <= 0) return;
  font(ctx, a, size, 600);
  const w = ctx.measureText(s).width + size * 1.6;
  const h = size * 2;
  const yy = y + (1 - p) * 40;
  ctx.save();
  ctx.globalAlpha *= p;
  rrect(ctx, CX - w / 2, yy - h / 2, w, h, h / 2);
  ctx.fillStyle = hexAlpha(color, 0.14);
  ctx.fill();
  ctx.strokeStyle = hexAlpha(color, 0.45);
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
  text(ctx, a, s, CX, yy + size * 0.36, size, { weight: 600, color: tint(color, 0.35), alpha: p });
}

function star(ctx: Ctx, x: number, y: number, r: number) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rr = i % 2 ? r * 0.45 : r;
    const ang = -Math.PI / 2 + (i * Math.PI) / 5;
    ctx.lineTo(x + Math.cos(ang) * rr, y + Math.sin(ang) * rr);
  }
  ctx.closePath();
}

const rgbOf = (hex: string) => {
  const n = parseInt((/^#[0-9a-f]{6}$/i.test(hex) ? hex : "#8b5cf6").slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const hexAlpha = (hex: string, a: number) => `rgba(${rgbOf(hex).join(",")},${a})`;
/** Mixes a colour towards white. */
const tint = (hex: string, k: number) => `rgb(${rgbOf(hex).map((x) => Math.round(x + (255 - x) * k)).join(",")})`;
/** Lifts dark language colours so they read on the dark stage. */
const bright = (hex: string) => {
  const [r, g, b] = rgbOf(hex);
  const lum = (0.3 * r + 0.59 * g + 0.11 * b) / 255;
  return lum < 0.6 ? tint(hex, (0.6 - lum) / (1 - lum)) : hex;
};

/** How hard the kick just hit: 1 on the beat, falling away before the next. */
function kick(plan: Plan, s: Scene, t: number): number {
  if (s.section !== "groove" && s.section !== "drop") return 0;
  const step = plan.halfTime ? plan.beat * 2 : plan.beat;
  return Math.exp(-(((t - s.start) % step) / plan.beat) * 6);
}

/** The pulse line inside a 40 × 40 box at (x, y), scaled by k. */
function pulseLine(ctx: Ctx, x: number, y: number, k: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(k, k);
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 4;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(6, 21);
  ctx.lineTo(14, 21);
  ctx.lineTo(18, 10);
  ctx.lineTo(24, 32);
  ctx.lineTo(28, 21);
  ctx.lineTo(34, 21);
  ctx.stroke();
  ctx.restore();
}

/** The GitPulse mark: a rounded square with the pulse line, centred on (cx, cy). */
function logo(ctx: Ctx, cx: number, cy: number, size: number) {
  const k = size / 40;
  ctx.save();
  ctx.translate(cx - size / 2, cy - size / 2);
  ctx.scale(k, k);
  ctx.fillStyle = grad(ctx, 0, 0, 40, 0, "#818cf8", "#c084fc");
  rrect(ctx, 0, 0, 40, 40, 12);
  ctx.fill();
  pulseLine(ctx, 0, 0, 1);
  ctx.restore();
}

// ── The frame ──
export function drawFrame(ctx: Ctx, plan: Plan, a: Assets, t: number) {
  const s = sceneAt(plan, t);
  const lt = t - s.start;
  const prev = plan.scenes[plan.scenes.indexOf(s) - 1];
  const k = kick(plan, s, t);

  ctx.save();
  background(ctx, plan, s, prev, lt, t);

  // The scene lifts away in its last moments, as the next one rises in.
  const leave = s.key === "outro" ? 0 : inCubic((lt - (s.dur - 0.38)) / 0.38);
  ctx.save();
  ctx.translate(0, -110 * leave);
  ctx.globalAlpha = 1 - leave;
  SCENES[s.key](ctx, plan, a, s, lt, k);
  ctx.restore();

  chrome(ctx, plan, a, s, t);

  // A soft flash on the personality reveal.
  if (s.key === "archetype" && lt < 0.6) {
    ctx.globalAlpha = 0.75 * (1 - lt / 0.6) ** 2;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, W, H);
  }
  // Fade to black at the very end.
  const end = clamp((t - (plan.duration - 0.8)) / 0.8);
  if (end > 0) {
    ctx.globalAlpha = end;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
  }
  ctx.restore();
}

const dots = new WeakMap<object, CanvasPattern | null>();

function background(ctx: Ctx, plan: Plan, s: Scene, prev: Scene | undefined, lt: number, t: number) {
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#07070d";
  ctx.fillRect(0, 0, W, H);

  // Two slow glows in the scene's colours, blending over from the last scene's.
  const mix = prev ? inOut(lt / 0.8) : 1;
  const strength = (sc: Scene) =>
    sc.key === "open" ? 0.25 + 0.35 * clamp(lt / plan.bar) : sc.key === "build" ? 0.35 : 0.6;
  const layers: [Scene, number][] = prev && mix < 1 ? [[prev, 1 - mix], [s, mix]] : [[s, 1]];
  for (const [sc, w] of layers) {
    const st = strength(sc) * w;
    glow(ctx, CX + 220 * Math.sin(t * 0.22), 380 + 70 * Math.cos(t * 0.3), 950, sc.glow[0], st * 0.55);
    glow(ctx, CX - 240 * Math.cos(t * 0.18), H - 300 + 60 * Math.sin(t * 0.27), 1000, sc.glow[1], st * 0.4);
  }

  // A faint dot grid, drawn once and tiled.
  let pat = dots.get(ctx);
  if (pat === undefined) {
    const size = 54;
    const c: OffscreenCanvas | HTMLCanvasElement =
      typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(size, size)
        : Object.assign(document.createElement("canvas"), { width: size, height: size });
    const g = c.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (g) {
      g.fillStyle = "rgba(255,255,255,0.07)";
      g.beginPath();
      g.arc(size / 2, size / 2, 1.8, 0, Math.PI * 2);
      g.fill();
    }
    pat = g ? ctx.createPattern(c, "repeat") : null;
    dots.set(ctx, pat);
  }
  if (pat) {
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, W, H);
  }

  // A vignette to hold the eye in the middle.
  const v = ctx.createRadialGradient(CX, H / 2, H * 0.25, CX, H / 2, H * 0.72);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, "rgba(0,0,0,0.6)");
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);
}

/** Story-style progress at the top and the year. */
function chrome(ctx: Ctx, plan: Plan, a: Assets, s: Scene, t: number) {
  if (s.key === "open") return;
  const shown = plan.scenes.filter((x) => x.key !== "open" && x.key !== "build");
  ctx.save();
  ctx.globalAlpha = s.key === "intro" ? clamp((t - s.start) / 0.5) : 1;
  const gap = 10;
  const x0 = 64;
  const w = (W - x0 * 2 - gap * (shown.length - 1)) / shown.length;
  shown.forEach((sc, j) => {
    const x = x0 + j * (w + gap);
    rrect(ctx, x, 70, w, 6, 3);
    ctx.fillStyle = "rgba(255,255,255,0.16)";
    ctx.fill();
    // The build-up belongs to the reveal.
    const start = sc.key === "archetype" ? sc.start - plan.bar : sc.start;
    const p = clamp((t - start) / (sc.start + sc.dur - start));
    if (p > 0) {
      rrect(ctx, x, 70, w * p, 6, 3);
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.fill();
    }
  });
  text(ctx, a, `YEAR IN PULSE · ${plan.recap.year}`, CX, 140, 24, { weight: 600, spacing: 8, color: FAINT });
  ctx.restore();
}

// ── The shared rows ──
type Draw = (ctx: Ctx, plan: Plan, a: Assets, s: Scene, lt: number, k: number) => void;

function label(ctx: Ctx, a: Assets, s: Scene, str: string, lt: number) {
  rise(ctx, a, str, CX, ROW.label, 30, enter(lt, 0.05), { weight: 700, spacing: 10, color: tint(s.glow[0], 0.25) });
}

function hero(ctx: Ctx, a: Assets, s: Scene, str: string, lt: number, k: number, size = 210, color?: string) {
  const p = enter(lt, 0.15, 0.6);
  const cy = ROW.hero - size * 0.35;
  ctx.save();
  // A small push on each kick.
  const z = 1 + 0.014 * k;
  ctx.translate(CX, cy);
  ctx.scale(z, z);
  ctx.translate(-CX, -cy);
  const fill = color ?? grad(ctx, 0, ROW.hero - size * 0.8, 0, ROW.hero, "#ffffff", tint(s.glow[0], 0.45));
  rise(ctx, a, str, CX, ROW.hero, size, p, { weight: 800, color: fill, maxW: INNER, spacing: -4 });
  ctx.restore();
}

function unit(ctx: Ctx, a: Assets, str: string, lt: number) {
  rise(ctx, a, str, CX, ROW.unit, 44, enter(lt, 0.3), { weight: 500, color: MUTED, maxW: INNER });
}

function caption(ctx: Ctx, a: Assets, str: string, lt: number) {
  rise(ctx, a, str, CX, ROW.caption, 36, enter(lt, 1.2), { weight: 500, color: MUTED, maxW: INNER });
}

// ── Scenes ──

/** The heartbeat line: flat, with a beat where each thump of the score lands. */
const open: Draw = (ctx, plan, a, s, lt) => {
  const span = plan.bar;
  const head = clamp(lt / (span * 0.92)) * W;
  const beats = [plan.beat * 1.5, plan.beat * 3.5].map((b) => (b / span) * W);
  const y0 = H / 2;
  const yAt = (x: number) => {
    let y = 0;
    for (const bx of beats) {
      const d = x - bx;
      for (const [off, amp, wd] of [[0, -230, 14], [26, 160, 16], [-30, 26, 18]] as const) {
        const z = (d - off) / wd;
        y += amp * Math.exp(-z * z);
      }
      // The second, softer beat.
      const z2 = (d - 118) / 16;
      y += -100 * Math.exp(-z2 * z2);
    }
    return y0 + y;
  };
  ctx.save();
  ctx.lineWidth = 6;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = grad(ctx, 0, 0, W, 0, s.glow[0], s.glow[1]);
  ctx.beginPath();
  for (let x = 0; x <= head; x += 4) (x === 0 ? ctx.moveTo : ctx.lineTo).call(ctx, x, yAt(x));
  ctx.stroke();
  if (head < W) {
    glow(ctx, head, yAt(head), 110, "#c4b5fd", 0.8);
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(head, yAt(head), 9, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
};

const intro: Draw = (ctx, plan, a, s, lt) => {
  const r = plan.recap;
  // The avatar, with a ring drawing itself around it.
  const cy = 540;
  const rad = 130;
  const p = outBack(lt / 0.6);
  ctx.save();
  ctx.globalAlpha *= clamp(lt / 0.25);
  ctx.translate(CX, cy);
  ctx.scale(p, p);
  glow(ctx, 0, 0, rad * 2.2, s.glow[0], 0.35 * clamp(lt / 0.4));
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, rad, 0, Math.PI * 2);
  ctx.clip();
  if (a.avatar) ctx.drawImage(a.avatar, -rad, -rad, rad * 2, rad * 2);
  else {
    ctx.fillStyle = grad(ctx, -rad, -rad, rad, rad, s.glow[0], s.glow[1]);
    ctx.fillRect(-rad, -rad, rad * 2, rad * 2);
    text(ctx, a, (a.name || a.login).slice(0, 1).toUpperCase(), 0, rad * 0.36, rad, { weight: 800 });
  }
  ctx.restore();
  ctx.lineWidth = 8;
  ctx.lineCap = "round";
  ctx.strokeStyle = grad(ctx, -rad, -rad, rad, rad, s.glow[0], s.glow[1]);
  ctx.beginPath();
  ctx.arc(0, 0, rad + 16, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * outCubic((lt - 0.15) / 0.9));
  ctx.stroke();
  ctx.restore();

  const first = (a.name || a.login).split(/\s+/)[0];
  rise(ctx, a, `Hi, ${first}`, CX, 800, 56, enter(lt, 0.3), { weight: 600, color: MUTED, maxW: INNER });
  const yearFill = grad(ctx, 0, 960, 0, 1200, "#ffffff", tint(s.glow[1], 0.35));
  rise(ctx, a, String(r.year), CX, 1180, 280, enter(lt, 0.45, 0.7), { weight: 800, color: yearFill, spacing: -8 });
  rise(ctx, a, r.complete ? "Your year in code" : "Your year in code, so far", CX, 1290, 46, enter(lt, 0.65), {
    weight: 500, color: MUTED,
  });
};

const contributions: Draw = (ctx, plan, a, s, lt, k) => {
  const c = plan.recap.contributions!;
  label(ctx, a, s, "CONTRIBUTIONS", lt);
  hero(ctx, a, s, comma(counted(s, lt, c.total)), lt, k);
  unit(ctx, a, plan.recap.complete ? "contributions this year" : "contributions so far this year", lt);

  // Twelve months as bars; the best month in full colour.
  const m = c.monthly;
  const max = Math.max(1, ...m);
  const best = c.best_month;
  const gap = 16;
  const bw = (INNER - gap * 11) / 12;
  const base = 1420;
  const tall = 360;
  m.forEach((v, i) => {
    const g = outCubic((lt - (s.countAt ?? 0) - i * 0.06) / 0.6);
    if (g <= 0) return;
    const x = PAD + i * (bw + gap);
    const h = Math.max(10, (v / max) * tall) * g;
    rrect(ctx, x, base - h, bw, h, 12);
    ctx.fillStyle = i === best ? grad(ctx, 0, base - h, 0, base, s.glow[1], s.glow[0]) : "rgba(255,255,255,0.13)";
    ctx.fill();
    text(ctx, a, MONTHS[i].slice(0, 1), x + bw / 2, base + 48, 26, {
      weight: 600, color: i === best ? tint(s.glow[0], 0.3) : FAINT, alpha: g,
    });
    if (i === best)
      text(ctx, a, comma(v), x + bw / 2, base - h - 20, 32, { weight: 700, color: tint(s.glow[0], 0.3), alpha: g });
  });
  if (best !== null) caption(ctx, a, `${MONTHS_LONG[best]} was your busiest month`, lt);
};

const calendar: Draw = (ctx, plan, a, s, lt, k) => {
  const r = plan.recap;
  const c = r.contributions!;
  label(ctx, a, s, "CONSISTENCY", lt);
  hero(ctx, a, s, comma(counted(s, lt, c.active_days)), lt, k);
  unit(ctx, a, "days you showed up", lt);

  // The year as two half-year blocks of weeks, filling in from January.
  const days = r.year % 4 === 0 && (r.year % 100 !== 0 || r.year % 400 === 0) ? 366 : 365;
  const offset = c.calendar.offset;
  const levels = c.calendar.levels;
  const step = 32;
  const cell = 26;
  const cols = 27;
  const x0 = CX - (cols * step - (step - cell)) / 2;
  const y0 = 1000;
  const half = 7 * step + 30;
  const doy = (d: string | null) =>
    d ? Math.round((Date.parse(`${d}T00:00:00Z`) - Date.UTC(r.year, 0, 1)) / 864e5) : -1;
  const s0 = doy(c.longest_start);
  const s1 = doy(c.longest_end);
  const ALPHA = [0, 0.3, 0.55, 0.8, 1];
  const ring = clamp((lt - 1.7) / 0.4);
  for (let d = 0; d < days; d++) {
    const n = d + offset;
    const week = Math.floor(n / 7);
    const p = clamp((lt - 0.45 - (week / 54) * 1.1) / 0.25);
    if (p <= 0) continue;
    const b = week >= cols ? 1 : 0;
    const x = x0 + (week - b * cols) * step;
    const y = y0 + b * half + (n % 7) * step;
    const level = d < levels.length ? levels[d] : -1;
    const sz = cell * (0.4 + 0.6 * p);
    const off = (cell - sz) / 2;
    rrect(ctx, x + off, y + off, sz, sz, 6);
    ctx.fillStyle =
      level > 0
        ? hexAlpha(s.glow[0], ALPHA[Math.min(4, level)])
        : level === 0
          ? "rgba(255,255,255,0.08)"
          : "rgba(255,255,255,0.035)";
    ctx.fill();
    // The longest streak, outlined once the grid is in.
    if (ring > 0 && s0 >= 0 && d >= s0 && d <= s1) {
      ctx.save();
      ctx.globalAlpha *= ring;
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2.5;
      rrect(ctx, x - 1, y - 1, cell + 2, cell + 2, 7);
      ctx.stroke();
      ctx.restore();
    }
  }
  if (c.longest_streak > 1)
    pill(ctx, a, `Longest streak · ${comma(c.longest_streak)} days`, ROW.caption - 12, 36, s.glow[0], enter(lt, 1.4));
};

const reach: Draw = (ctx, plan, a, s, lt, k) => {
  const re = plan.recap.reach!;
  label(ctx, a, s, "REACH", lt);
  hero(ctx, a, s, comma(counted(s, lt, re.views)), lt, k);
  unit(ctx, a, "repository views", lt);

  // Two figures side by side, then the most visited repository.
  const tw = (INNER - 24) / 2;
  const tiles: [string, string][] = [
    [compact(re.visitors), "unique visitors"],
    [compact(re.clones), "clones"],
  ];
  tiles.forEach(([v, l], j) => {
    const p = enter(lt, 0.5 + j * 0.1);
    const x = PAD + j * (tw + 24);
    const y = 1010 + (1 - p) * 40;
    panel(ctx, x, y, tw, 190, p);
    text(ctx, a, v, x + tw / 2, y + 104, 66, { weight: 800, alpha: p });
    text(ctx, a, l, x + tw / 2, y + 152, 30, { weight: 500, color: MUTED, alpha: p });
  });
  const top = re.top_repos[0];
  if (top) {
    const p = enter(lt, 0.75);
    const y = 1230 + (1 - p) * 40;
    panel(ctx, PAD, y, INNER, 170, p);
    text(ctx, a, "MOST VISITED", CX, y + 58, 24, { weight: 700, spacing: 6, color: tint(s.glow[0], 0.25), alpha: p });
    text(ctx, a, top.name, CX, y + 122, 46, { weight: 700, alpha: p, maxW: INNER - 80 });
  }
  if (re.recorded_days > 14)
    caption(ctx, a, `All ${comma(re.recorded_days)} days kept, not just the last 14`, lt);
};

const stars: Draw = (ctx, plan, a, s, lt, k) => {
  const st = plan.recap.stars;
  const au = plan.recap.audience;
  if (st && st.gained > 0) {
    label(ctx, a, s, "STARS", lt);
    hero(ctx, a, s, `+${comma(counted(s, lt, st.gained))}`, lt, k);
    unit(ctx, a, "new stars on your repositories", lt);
    st.top_repos.slice(0, 3).forEach((rp, j) => {
      const p = enter(lt, 0.5 + j * 0.1);
      const y = 1000 + j * 132 + (1 - p) * 40;
      panel(ctx, PAD, y, INNER, 112, p, 24);
      ctx.save();
      ctx.globalAlpha *= p;
      ctx.fillStyle = s.glow[0];
      star(ctx, PAD + 62, y + 56, 22);
      ctx.fill();
      ctx.restore();
      text(ctx, a, rp.name, PAD + 110, y + 70, 38, { weight: 600, align: "left", alpha: p, maxW: INNER - 300 });
      text(ctx, a, `+${comma(rp.gained)}`, W - PAD - 36, y + 70, 38, {
        weight: 800, align: "right", color: tint(s.glow[0], 0.3), alpha: p,
      });
    });
    if (au && au.gained > 0)
      pill(ctx, a, `+${comma(au.gained)} new followers`, ROW.caption - 12, 36, s.glow[1], enter(lt, 1.3));
    return;
  }
  // No new stars: the followers are the story.
  const gained = au?.gained ?? 0;
  label(ctx, a, s, "FOLLOWERS", lt);
  hero(ctx, a, s, `+${comma(counted(s, lt, gained))}`, lt, k);
  unit(ctx, a, "new followers", lt);
  const p = enter(lt, 0.6);
  const y = 1040 + (1 - p) * 40;
  panel(ctx, PAD + 120, y, INNER - 240, 190, p);
  text(ctx, a, comma(au?.followers ?? 0), CX, y + 104, 66, { weight: 800, alpha: p });
  text(ctx, a, "followers in all", CX, y + 152, 30, { weight: 500, color: MUTED, alpha: p });
};

const languages: Draw = (ctx, plan, a, s, lt, k) => {
  const r = plan.recap;
  const langs = r.repositories.languages;
  const total = langs.reduce((x, l) => x + l.share, 0) || 1;
  const top = langs[0];
  const pct = (share: number) => Math.round((share / total) * 100);
  label(ctx, a, s, "TOP LANGUAGE", lt);
  hero(ctx, a, s, top.name, lt, k, 170, bright(languageColor(top.name)));
  unit(ctx, a, `${pct(top.share)}% of your code`, lt);

  // One bar split by language, then the top five.
  const g = outCubic((lt - 0.45) / 0.8);
  const y = 1010;
  ctx.save();
  rrect(ctx, PAD, y, INNER, 34, 17);
  ctx.clip();
  ctx.fillStyle = "rgba(255,255,255,0.08)";
  ctx.fillRect(PAD, y, INNER, 34);
  let x = PAD;
  for (const l of langs) {
    const w = (l.share / total) * INNER * g;
    ctx.fillStyle = bright(languageColor(l.name));
    ctx.fillRect(x, y, Math.max(0, w - 4), 34);
    x += w;
  }
  ctx.restore();
  langs.slice(0, 5).forEach((l, j) => {
    const p = enter(lt, 0.6 + j * 0.08);
    const yy = 1130 + j * 78 + (1 - p) * 30;
    ctx.save();
    ctx.globalAlpha *= p;
    ctx.fillStyle = bright(languageColor(l.name));
    ctx.beginPath();
    ctx.arc(PAD + 14, yy - 14, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    text(ctx, a, l.name, PAD + 48, yy, 40, { weight: 600, align: "left", alpha: p, maxW: INNER - 200 });
    text(ctx, a, `${pct(l.share)}%`, W - PAD, yy, 40, { weight: 600, align: "right", color: MUTED, alpha: p });
  });
  const made = r.repositories.created;
  if (made > 0) caption(ctx, a, `and ${comma(made)} new ${made === 1 ? "repository" : "repositories"} started`, lt);
};

const build: Draw = (ctx, plan, a, s, lt) => {
  rise(ctx, a, "And your coding", CX, H / 2 - 30, 64, enter(lt, 0.05, 0.5), { weight: 700 });
  rise(ctx, a, "personality is", CX, H / 2 + 50, 64, enter(lt, 0.15, 0.5), { weight: 700 });
  // Three dots, one per beat.
  for (let i = 0; i < 3; i++) {
    const q = enter(lt, plan.beat * (1 + i * 0.6), 0.25);
    ctx.save();
    ctx.globalAlpha *= q;
    ctx.fillStyle = tint(s.glow[0], 0.3);
    ctx.beginPath();
    ctx.arc(CX - 50 + i * 50, H / 2 + 150 + (1 - q) * 20, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
};

const archetype: Draw = (ctx, plan, a, s, lt, k) => {
  const arch = ARCHETYPES[plan.recap.archetype.key];
  // The badge: a gradient disc with the pulse line, rings going out on the beat.
  const cy = 590;
  const rad = 150;
  const p = outBack((lt - 0.1) / 0.6);
  for (let i = 0; i < 2; i++) {
    const q = ((lt + i * 0.9) % 1.8) / 1.8;
    ctx.save();
    ctx.globalAlpha *= (1 - q) * 0.5 * clamp(lt / 0.5);
    ctx.strokeStyle = arch.to;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(CX, cy, rad + 20 + q * 160, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  if (p > 0) {
    ctx.save();
    ctx.translate(CX, cy);
    const z = p * (1 + 0.02 * k);
    ctx.scale(z, z);
    glow(ctx, 0, 0, rad * 2.4, arch.from, 0.45);
    ctx.fillStyle = grad(ctx, -rad, -rad, rad, rad, arch.from, arch.to);
    ctx.beginPath();
    ctx.arc(0, 0, rad, 0, Math.PI * 2);
    ctx.fill();
    pulseLine(ctx, -rad * 0.62, -rad * 0.66, (rad * 1.24) / 40);
    ctx.restore();
  }

  rise(ctx, a, "YOUR CODING PERSONALITY", CX, 880, 30, enter(lt, 0.3), {
    weight: 700, spacing: 10, color: tint(arch.from, 0.3),
  });
  const fill = grad(ctx, PAD, 0, W - PAD, 0, tint(arch.from, 0.2), tint(arch.to, 0.2));
  rise(ctx, a, arch.title, CX, 1010, 108, enter(lt, 0.4, 0.6), { weight: 800, color: fill, maxW: INNER, spacing: -2 });
  rise(ctx, a, arch.tagline, CX, 1090, 42, enter(lt, 0.55), { weight: 500, color: MUTED, maxW: INNER });

  const lines = wrap(ctx, a, plan.recap.archetype.reason, 38, 500, INNER - 100).slice(0, 3);
  const q = enter(lt, 0.85);
  const h = lines.length * 54 + 70;
  const y = 1180 + (1 - q) * 40;
  panel(ctx, PAD, y, INNER, h, q);
  lines.forEach((l, j) =>
    text(ctx, a, l, CX, y + 72 + j * 54, 38, { weight: 500, color: "rgba(255,255,255,0.85)", alpha: q }),
  );
};

const outro: Draw = (ctx, plan, a, s, lt) => {
  const r = plan.recap;
  rise(ctx, a, `That was your ${r.year}`, CX, 430, 64, enter(lt, 0), { weight: 800 });

  // The year's best figures, two by two.
  const stats = cardStats(r).slice(0, 4);
  const tw = (INNER - 24) / 2;
  stats.forEach((st, j) => {
    const p = enter(lt, 0.15 + j * 0.08);
    const x = PAD + (j % 2) * (tw + 24);
    const y = 510 + Math.floor(j / 2) * 224 + (1 - p) * 40;
    panel(ctx, x, y, tw, 200, p);
    text(ctx, a, st.value, x + tw / 2, y + 108, 68, { weight: 800, alpha: p, maxW: tw - 40 });
    text(ctx, a, st.label, x + tw / 2, y + 158, 30, { weight: 500, color: MUTED, alpha: p });
  });

  // The brand, only here at the end.
  const q = enter(lt, 0.7, 0.6);
  const by = 1260 + (1 - q) * 40;
  font(ctx, a, 76, 800);
  const word = ctx.measureText("GitPulse").width;
  const mark = 92;
  const lx = CX - (mark + 24 + word) / 2;
  ctx.save();
  ctx.globalAlpha *= q;
  logo(ctx, lx + mark / 2, by - 27, mark);
  ctx.restore();
  text(ctx, a, "GitPulse", lx + mark + 24, by, 76, { weight: 800, align: "left", alpha: q });
  pill(ctx, a, `Get yours at ${a.site}`, 1420, 34, "#a78bfa", enter(lt, 0.95));
  rise(ctx, a, `@${a.login}`, CX, 1560, 34, enter(lt, 1.1), { weight: 500, color: FAINT });
};

const SCENES: Record<Scene["key"], Draw> = {
  open, intro, contributions, calendar, reach, stars, languages, build, archetype, outro,
};
