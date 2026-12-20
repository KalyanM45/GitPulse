/**
 * The pictures of the Year in Pulse video. One continuous world, lit like a
 * late evening ("Afterglow": deep violet and indigo, the pulse's orange, gold for
 * the figure that matters), with a camera that pans from scene to
 * scene and a small orange spark, the pulse, that carries the story: it prints
 * the calendar, pulls the streak, calls in visitors, followers and stars, and
 * becomes the personality badge.
 *
 * `drawFrame(ctx, plan, assets, t)` is a pure function of time: the player and
 * the MP4 encoder draw the same frames, and every landing matches a note in
 * score.ts because both read their times from timeline.ts.
 */

import { comma } from "@/lib/format";
import { ARCHETYPES, MONTHS, MONTHS_LONG, WEEKDAYS } from "../../../archetypes";
import { cardStats } from "../../../share-card";
import {
  FALL, H, W, beginLit, factList, factTime, hourLabel, hourTime, peakHour, placeInLine, rankSteps,
  rankTime, rnd, sceneAt, streakBlocks, streakTimes, topRepo,
  type Plan, type Scene, type SceneKey,
} from "../../timeline";

export interface Assets {
  font: string;
  mono: string;
  /** A display face for the title, with heavy weights; falls back to `font`. */
  display?: string;
  avatar: CanvasImageSource | null;
  name: string;
  login: string;
  site: string;
}

type Ctx = CanvasRenderingContext2D;
type P = { x: number; y: number };

// ── Palette: Afterglow ──
// The colour lives in the background; everything on it is white, softened with
// alpha, so it reads on every mood. Orange is the pulse, gold is the highlight.
const INK = "#ffffff";
const INK2 = "rgba(255,255,255,0.84)";
const INK3 = "rgba(255,255,255,0.62)";
const SURFACE = "rgba(255,255,255,0.09)";
const ELEVATED = "rgba(255,255,255,0.15)";
const HAIRLINE = "rgba(255,255,255,0.18)";
const HAIRLINE_STRONG = "rgba(255,255,255,0.28)";
const ACCENT = "#ff6b1a";
const LIFT = "#ffb347";
const GOLD = "#ffd166";
/** What the video is called: the first words a viewer sees, and the label at the top of every scene. */
const TITLE = "GitHub Unwrapped";
/** Calendar levels, dim to bright. */
const LEVELS = ["rgba(255,255,255,0.13)", "rgba(255,179,71,0.5)", "#ff8a3d", "#ffb347", "#ffe08a"];

/** Each scene's light: a top and bottom wash, and three colour clouds that drift. */
type Mood = { top: string; bottom: string; clouds: [string, string, string] };
const MOODS: Record<SceneKey, Mood> = {
  open: { top: "#0d0820", bottom: "#1a0d38", clouds: ["#4c1d95", "#ff6b1a", "#1e1b6b"] },
  beginning: { top: "#1a1680", bottom: "#2c1599", clouds: ["#4f46e5", "#7c3aed", "#c026d3"] },
  contributions: { top: "#230b52", bottom: "#3f0d63", clouds: ["#7e22ce", "#ff6b1a", "#db2777"] },
  streak: { top: "#3d0a3f", bottom: "#62122f", clouds: ["#e11d74", "#ff6b1a", "#9333ea"] },
  rhythm: { top: "#41083a", bottom: "#5e0d4b", clouds: ["#db2777", "#a21caf", "#ff6b1a"] },
  hours: { top: "#070d33", bottom: "#17124a", clouds: ["#3730a3", "#7c3aed", "#0ea5e9"] },
  reach: { top: "#06243f", bottom: "#141656", clouds: ["#0891b2", "#6d28d9", "#22d3ee"] },
  rank: { top: "#1f0b3a", bottom: "#4a1238", clouds: ["#f59e0b", "#7c3aed", "#e11d74"] },
  facts: { top: "#2b0a3d", bottom: "#51123f", clouds: ["#ff6b1a", "#c026d3", "#4338ca"] },
  audience: { top: "#2e0a52", bottom: "#4b0f66", clouds: ["#c026d3", "#7c3aed", "#ff6b1a"] },
  stars: { top: "#0b0930", bottom: "#1f0d4d", clouds: ["#4338ca", "#f59e0b", "#7c3aed"] },
  languages: { top: "#0a2042", bottom: "#24105a", clouds: ["#0d9488", "#6d28d9", "#2563eb"] },
  archetype: { top: "#2a0742", bottom: "#4a0a4f", clouds: ["#a21caf", "#ff6b1a", "#7c3aed"] },
  outro: { top: "#140a33", bottom: "#250c42", clouds: ["#7c3aed", "#ff6b1a", "#db2777"] },
};
const hexRgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a: string, b: string, k: number) => {
  const x = hexRgb(a);
  const y = hexRgb(b);
  return x.map((v, i) => Math.round(v + (y[i] - v) * k));
};

// ── Easing ──
const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a: number, b: number, x: number) => a + (b - a) * x;
const outCubic = (x: number) => 1 - (1 - clamp(x)) ** 3;
const inCubic = (x: number) => clamp(x) ** 3;
const inOutCubic = (x: number) => {
  const v = clamp(x);
  return v < 0.5 ? 4 * v * v * v : 1 - (-2 * v + 2) ** 3 / 2;
};
const outQuint = (x: number) => 1 - (1 - clamp(x)) ** 5;
/** A spring that settles at 1 with one soft overshoot. */
const spring = (x: number) => {
  if (x <= 0) return 0;
  if (x >= 1.6) return 1;
  return 1 - Math.exp(-6.5 * x) * Math.cos(9 * x);
};
/** A short bounce that peaks then settles: for a thing landing. */
const bump = (x: number) => (x <= 0 || x >= 1 ? 0 : Math.sin(Math.PI * x) * (1 - x));

// ── Text ──
interface TextOpts {
  weight?: number;
  color?: string;
  align?: CanvasTextAlign;
  alpha?: number;
  spacing?: number;
  maxW?: number;
  mono?: boolean;
}

function setFont(ctx: Ctx, a: Assets, size: number, weight: number, spacing: number, mono = false) {
  ctx.font = `${weight} ${size}px ${mono ? a.mono : a.font}`;
  if ("letterSpacing" in ctx) (ctx as Ctx & { letterSpacing: string }).letterSpacing = `${spacing}px`;
}

function text(ctx: Ctx, a: Assets, s: string, x: number, y: number, size: number, o: TextOpts = {}) {
  if ((o.alpha ?? 1) <= 0.001) return;
  ctx.save();
  ctx.globalAlpha *= clamp(o.alpha ?? 1);
  const w = o.weight ?? 500;
  const sp = o.spacing ?? 0;
  let sz = size;
  setFont(ctx, a, sz, w, sp, o.mono);
  if (o.maxW) {
    while (sz > size * 0.45 && ctx.measureText(s).width > o.maxW) {
      sz -= 2;
      setFont(ctx, a, sz, w, sp * (sz / size), o.mono);
    }
    if (ctx.measureText(s).width > o.maxW) {
      while (s.length > 1 && ctx.measureText(`${s}…`).width > o.maxW) s = s.slice(0, -1);
      s = `${s.trimEnd()}…`;
    }
  }
  ctx.fillStyle = o.color ?? INK;
  ctx.textAlign = o.align ?? "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(s, x, y);
  ctx.restore();
}

function measure(ctx: Ctx, a: Assets, s: string, size: number, weight = 500, spacing = 0, mono = false) {
  setFont(ctx, a, size, weight, spacing, mono);
  return ctx.measureText(s).width;
}

/** Text that pops up into place: rises and scales from 92%. */
function pop(ctx: Ctx, a: Assets, s: string, x: number, y: number, size: number, p: number, o: TextOpts = {}) {
  if (p <= 0) return;
  const k = spring(p * 1.6);
  ctx.save();
  ctx.translate(x, y + (1 - k) * 40);
  const sc = 0.92 + 0.08 * k;
  ctx.scale(sc, sc);
  text(ctx, a, s, 0, 0, size, { ...o, alpha: (o.alpha ?? 1) * clamp(p * 2.5) });
  ctx.restore();
}

function rrect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, Math.max(0, w), Math.max(0, h), Math.max(0, Math.min(r, w / 2, h / 2)));
}

function circle(ctx: Ctx, x: number, y: number, r: number, fill: string, alpha = 1) {
  if (r <= 0 || alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** A soft orange glow. */
function glow(ctx: Ctx, x: number, y: number, r: number, alpha: number, color = "247,107,21") {
  if (alpha <= 0 || r <= 0) return;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, `rgba(${color},${alpha})`);
  g.addColorStop(1, `rgba(${color},0)`);
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

function star(ctx: Ctx, x: number, y: number, r: number, rot: number, fill: string, alpha = 1) {
  if (alpha <= 0) return;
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
function pulseLine(ctx: Ctx, x: number, y: number, k: number, color = LIFT, width = 2.25, progress = 1) {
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

function logo(ctx: Ctx, x: number, y: number, size: number) {
  rrect(ctx, x, y, size, size, size * 0.22);
  ctx.fillStyle = ELEVATED;
  ctx.fill();
  ctx.strokeStyle = HAIRLINE_STRONG;
  ctx.lineWidth = 2;
  ctx.stroke();
  pulseLine(ctx, x + size * 0.24, y + size * 0.24, (size * 0.52) / 24, LIFT, 2.4);
}

function avatar(ctx: Ctx, a: Assets, x: number, y: number, r: number, ring = HAIRLINE_STRONG) {
  if (r <= 0.5) return;
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.clip();
  if (a.avatar) ctx.drawImage(a.avatar, x - r, y - r, r * 2, r * 2);
  else {
    ctx.fillStyle = ELEVATED;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    text(ctx, a, (a.name || a.login).slice(0, 1).toUpperCase(), x, y + r * 0.36, r, { weight: 600 });
  }
  ctx.restore();
  ctx.strokeStyle = ring;
  ctx.lineWidth = Math.max(2, r * 0.04);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
}

const fmtDate = (d: string, long = false) => {
  const [, m, day] = d.split("-").map(Number);
  return `${(long ? MONTHS_LONG : MONTHS)[m - 1]} ${day}`;
};

// ── Shared scene parts ──

/** The scene's name, small and gold, above its big figure. The bar at the top shows how far along the story is. */
function heading(ctx: Ctx, a: Assets, _s: Scene, _plan: Plan, label: string, lt: number) {
  const p = clamp((lt - 0.15) / 0.5);
  text(ctx, a, label, W / 2, 300, 28, { mono: true, color: GOLD, spacing: 4, alpha: p });
}

function hero(ctx: Ctx, a: Assets, s: string, lt: number, at = 0.2, size = 200, y = 520) {
  pop(ctx, a, s, W / 2, y, size, (lt - at) / 0.6, { weight: 600, spacing: -size * 0.03, maxW: W - 120 });
}

function sub(ctx: Ctx, a: Assets, s: string, lt: number, at = 0.45, y = 600, color = INK2) {
  pop(ctx, a, s, W / 2, y, 42, (lt - at) / 0.6, { weight: 400, color, maxW: W - 140 });
}

/** Odometer-style number: the value at progress p. */
const countTo = (v: number, p: number) => Math.round(v * clamp(p));

// ── The spark: one function of time, so its trail is its own past ──

type SparkFn = (plan: Plan, s: Scene, lt: number) => (P & { r: number }) | null;

function sparkAt(plan: Plan, t: number): (P & { r: number }) | null {
  const s = sceneAt(plan, t);
  const lt = t - s.start;
  const i = plan.scenes.indexOf(s);
  if (i > 0 && lt < plan.pan) {
    const prev = plan.scenes[i - 1];
    const e = inOutCubic(lt / plan.pan);
    const A = SPARK[prev.key](plan, prev, prev.dur) ?? { x: W * 0.8, y: 960, r: 10 };
    const B = SPARK[s.key](plan, s, plan.pan) ?? { x: W * 0.5, y: 960, r: 10 };
    // A goes off to the left with the old scene; the spark arcs across to B.
    return {
      x: lerp(A.x - W * e * 0.3, B.x, e),
      y: lerp(A.y, B.y, e) - Math.sin(Math.PI * e) * 160,
      r: lerp(A.r, B.r, e) + Math.sin(Math.PI * e) * 4,
    };
  }
  return SPARK[s.key](plan, s, lt);
}

function drawSpark(ctx: Ctx, plan: Plan, t: number) {
  const now = sparkAt(plan, t);
  if (!now || now.r <= 0) return;
  // Trail: where the spark was over the last few hundredths of a second.
  for (let j = 14; j >= 1; j--) {
    const p = sparkAt(plan, t - j * 0.014);
    if (!p || p.r <= 0) continue;
    circle(ctx, p.x, p.y, p.r * (1 - j / 16), LIFT, 0.35 * (1 - j / 15));
  }
  glow(ctx, now.x, now.y, now.r * 6, 0.45);
  circle(ctx, now.x, now.y, now.r, "#fff3e8");
  circle(ctx, now.x, now.y, now.r * 0.7, "#ffffff");
}

// ── The frame ──

export function drawFrame(ctx: Ctx, plan: Plan, a: Assets, t: number) {
  t = clamp(t, 0, plan.duration - 1e-3);
  const s = sceneAt(plan, t);
  const i = plan.scenes.indexOf(s);
  const lt = t - s.start;

  ctx.save();
  ctx.globalAlpha = 1;
  // The camera: each scene is one screen further along.
  let cam = i * W;
  let e = 1;
  if (i > 0 && lt < plan.pan) {
    e = inOutCubic(lt / plan.pan);
    cam = (i - 1 + e) * W;
  }
  background(ctx, plan, t, cam, i, e);

  if (e < 1) {
    const prev = plan.scenes[i - 1];
    ctx.save();
    ctx.translate(-W * e, 0);
    SCENES[prev.key](ctx, plan, a, prev, Math.min(prev.dur, prev.dur + lt));
    ctx.restore();
    ctx.save();
    ctx.translate(W * (1 - e), 0);
    SCENES[s.key](ctx, plan, a, s, lt);
    ctx.restore();
  } else SCENES[s.key](ctx, plan, a, s, lt);

  drawSpark(ctx, plan, t);
  chrome(ctx, plan, a, s, t);

  const end = clamp((t - (plan.duration - 0.8)) / 0.8);
  if (end > 0) {
    ctx.globalAlpha = end;
    ctx.fillStyle = "#05020f";
    ctx.fillRect(0, 0, W, H);
  }
  ctx.restore();
}

/** How strongly the beat is felt now: 1 on a kick, falling away over the beat. */
function kickAt(plan: Plan, t: number) {
  const s = sceneAt(plan, t);
  if (s.section === "intro" || s.section === "breakdown") return 0;
  if (s.key === "archetype" && t - s.start < plan.bar) return 0;
  const ph = (t % plan.beat) / plan.beat;
  return Math.exp(-ph * 6);
}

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

function background(ctx: Ctx, plan: Plan, t: number, cam: number, i: number, e: number) {
  // The mood blends from the last scene's to this one's as the camera pans.
  const A = MOODS[plan.scenes[e < 1 ? Math.max(0, i - 1) : i].key];
  const B = MOODS[plan.scenes[i].key];
  const k = e < 1 ? e : 1;
  const wash = ctx.createLinearGradient(0, 0, 0, H);
  wash.addColorStop(0, `rgb(${mix(A.top, B.top, k)})`);
  wash.addColorStop(1, `rgb(${mix(A.bottom, B.bottom, k)})`);
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, W, H);

  // Three clouds of colour, drifting slowly and brightening a touch on the kick.
  const kick = kickAt(plan, t);
  for (let j = 0; j < 3; j++) {
    const c = mix(A.clouds[j], B.clouds[j], k);
    const x = W * (0.5 + 0.46 * Math.sin(t * 0.19 + j * 2.1));
    const y = H * (0.5 + 0.4 * Math.sin(t * 0.14 + j * 1.7 + 1));
    const r = 820 + 160 * Math.sin(t * 0.27 + j * 1.3);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const al = (j === 1 ? 0.5 : 0.62) + kick * 0.06;
    g.addColorStop(0, `rgba(${c},${al})`);
    g.addColorStop(0.55, `rgba(${c},${al * 0.35})`);
    g.addColorStop(1, `rgba(${c},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  // Squares like contribution days float past, nearer ones faster: the sense of travel.
  for (let n = 0; n < 46; n++) {
    const depth = 0.25 + rnd(n + 11) * 0.75;
    const size = 10 + depth * 30;
    const span = W + 200;
    const x = ((((rnd(n) * span * 4 - cam * depth * 0.6 - t * 10 * depth) % span) + span) % span) - 100;
    const y = (((rnd(n + 5) * H - t * 22 * depth) % H) + H) % H;
    ctx.globalAlpha = 0.035 + depth * 0.07;
    ctx.fillStyle = n % 7 === 0 ? GOLD : "#ffffff";
    rrect(ctx, x, y, size, size, size * 0.22);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Film grain, moving every frame, and a soft vignette that keeps text legible.
  const pat = grainPattern(ctx);
  if (pat) {
    const f = Math.floor(t * 30);
    ctx.save();
    ctx.globalAlpha = 0.06;
    ctx.translate(-Math.floor(rnd(f) * 256), -Math.floor(rnd(f + 1) * 256));
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, W + 256, H + 256);
    ctx.restore();
  }
  const v = ctx.createRadialGradient(W / 2, H * 0.45, H * 0.3, W / 2, H / 2, H * 0.78);
  v.addColorStop(0, "rgba(5,2,15,0)");
  v.addColorStop(1, "rgba(5,2,15,0.5)");
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);
}

function chrome(ctx: Ctx, plan: Plan, a: Assets, s: Scene, t: number) {
  const first = plan.scenes.find((x) => x.index === 1);
  if (!first) return;
  const p = clamp((t - first.start) / 0.6);
  if (p <= 0) return;
  const shown = plan.scenes.filter((x) => x.index > 0);
  ctx.save();
  ctx.globalAlpha = p;
  const gap = 8;
  const L = 80;
  const w = (W - L * 2 - gap * (shown.length - 1)) / shown.length;
  shown.forEach((sc, j) => {
    const x = L + j * (w + gap);
    ctx.fillStyle = HAIRLINE_STRONG;
    ctx.fillRect(x, 96, w, 4);
    const f = clamp((t - sc.start) / sc.dur);
    if (f > 0) {
      ctx.fillStyle = sc.index === s.index ? LIFT : INK2;
      ctx.fillRect(x, 96, w * f, 4);
    }
  });
  text(ctx, a, `${TITLE.toUpperCase()} · ${plan.recap.year}`, L, 156, 24, { mono: true, color: INK3, spacing: 2, align: "left" });
  text(ctx, a, `@${a.login}`, W - L, 156, 24, { mono: true, color: INK3, align: "right" });
  ctx.restore();
}

// ── Scenes ──

type Draw = (ctx: Ctx, plan: Plan, a: Assets, s: Scene, lt: number) => void;

// Opening: a flat line, two heartbeats, and the spark that becomes you.
const ECG_Y = 1000;
const openPen = (plan: Plan, lt: number) => lerp(-40, W / 2, clamp(lt / plan.bar));
const AV = { x: W / 2, y: 730, r: 140 };

function ecg(x: number, plan: Plan) {
  // Blips where the pen was on the two heartbeats (beats 1.5 and 3.5 of the first bar).
  let y = 0;
  for (const b of [1.5, 3.5]) {
    const bx = openPen(plan, plan.beat * b);
    const d = x - bx;
    if (d > -60 && d < 60) {
      const u = (d + 60) / 120;
      y += u < 0.25 ? -Math.sin((u / 0.25) * Math.PI) * 30
        : u < 0.5 ? -Math.sin(((u - 0.25) / 0.25) * Math.PI) * -140
        : u < 0.75 ? -Math.sin(((u - 0.5) / 0.25) * Math.PI) * 220
        : -Math.sin(((u - 0.75) / 0.25) * Math.PI) * -50;
    }
  }
  return ECG_Y + y * (x > 0 ? 1 : 0);
}

/**
 * The title: "GitHub" typed like a command, then "Unwrapped" in a heavy face,
 * letter by letter, in the pulse's orange-to-gold with a shine across it. A gold
 * ribbon pulls out under it and the handle sits on it in a chip.
 */
function titleCard(ctx: Ctx, a: Assets, lt: number) {
  const [first, ...rest] = TITLE.split(" ");
  const second = rest.join(" ");
  // Line one: typed, with a block cursor.
  const tsz = 58;
  const typed = Math.floor(clamp((lt - 0.1) / 0.4) * first.length);
  const fullW = measure(ctx, a, first, tsz, 500, 4, true);
  const x0 = W / 2 - (fullW + 40) / 2;
  if (typed > 0) text(ctx, a, first.slice(0, typed), x0, 236, tsz, { mono: true, weight: 500, spacing: 4, align: "left", color: INK2 });
  const blink = typed < first.length || Math.floor((lt - 0.5) * 2.4) % 2 === 0;
  if (lt > 0.05 && blink) {
    const cx = x0 + (typed ? measure(ctx, a, first.slice(0, typed), tsz, 500, 4, true) : 0) + 8;
    ctx.fillStyle = LIFT;
    ctx.globalAlpha = 0.9;
    ctx.fillRect(cx, 236 - 44, 26, 52);
    ctx.globalAlpha = 1;
  }

  // Line two: each letter springs up into place.
  const face = a.display || a.font;
  let size = 164;
  const font = (sz: number) => `800 ${sz}px ${face}`;
  ctx.save();
  ctx.font = font(size);
  if ("letterSpacing" in ctx) (ctx as Ctx & { letterSpacing: string }).letterSpacing = "-5px";
  while (size > 90 && ctx.measureText(second).width > W - 140) {
    size -= 4;
    ctx.font = font(size);
  }
  const ww = ctx.measureText(second).width;
  const left = W / 2 - ww / 2;
  const base = 408;
  const fill = ctx.createLinearGradient(left, 0, left + ww, 0);
  fill.addColorStop(0, ACCENT);
  fill.addColorStop(0.55, LIFT);
  fill.addColorStop(1, GOLD);
  const shineAt = (lt - 1.5) / 0.9;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  for (let i = 0; i < second.length; i++) {
    const p = (lt - (0.5 + i * 0.06)) / 0.5;
    if (p <= 0) continue;
    const k = spring(p * 1.6);
    const lx = left + ctx.measureText(second.slice(0, i)).width;
    const cw = ctx.measureText(second[i]).width;
    ctx.save();
    ctx.globalAlpha = clamp(p * 3);
    ctx.translate(lx + cw / 2, base + (1 - k) * 70);
    ctx.rotate((1 - k) * (i % 2 ? 0.18 : -0.18));
    ctx.scale(0.6 + 0.4 * k, 0.6 + 0.4 * k);
    ctx.translate(-(lx + cw / 2), -base);
    ctx.fillStyle = fill;
    ctx.fillText(second[i], lx, base);
    if (shineAt > 0 && shineAt < 1) {
      const sx = lerp(left - 200, left + ww + 200, shineAt);
      const sh = ctx.createLinearGradient(sx - 120, 0, sx + 120, 0);
      sh.addColorStop(0, "rgba(255,255,255,0)");
      sh.addColorStop(0.5, "rgba(255,255,255,0.85)");
      sh.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = sh;
      ctx.fillText(second[i], lx, base);
    }
    ctx.restore();
  }
  ctx.restore();
  // The glow it gives off once it has landed.
  glow(ctx, W / 2, base - 50, ww * 0.6, 0.16 * clamp((lt - 1.1) / 0.6));

  // The ribbon pulls out from the middle; the handle sits on it.
  const rb = outCubic((lt - 1.1) / 0.5);
  if (rb > 0) {
    const half = (ww / 2) * rb;
    const g = ctx.createLinearGradient(W / 2 - half, 0, W / 2 + half, 0);
    g.addColorStop(0, "rgba(255,209,102,0)");
    g.addColorStop(0.5, GOLD);
    g.addColorStop(1, "rgba(255,209,102,0)");
    ctx.fillStyle = g;
    ctx.fillRect(W / 2 - half, 470, half * 2, 4);
  }
  const cp = (lt - 1.3) / 0.5;
  if (cp > 0) {
    const label = `@${a.login}`;
    let csz = 34;
    while (csz > 20 && measure(ctx, a, label, csz, 500, 0, true) > W - 260) csz -= 2;
    const cw = measure(ctx, a, label, csz, 500, 0, true) + 56;
    const k = spring(cp * 1.6);
    ctx.save();
    ctx.globalAlpha = clamp(cp * 2.5);
    ctx.translate(W / 2, 472 + (1 - k) * 20);
    rrect(ctx, -cw / 2, -32, cw, 64, 32);
    ctx.fillStyle = "#1a0d38";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,209,102,0.7)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
    text(ctx, a, label, W / 2, 472 + (1 - k) * 20 + csz * 0.36, csz, { mono: true, weight: 500, color: GOLD, alpha: clamp(cp * 2.5) });
  }
}

const open: Draw = (ctx, plan, a, _s, lt) => {
  const { bar, beat } = plan;
  // What this is and whose it is, from the first frame.
  titleCard(ctx, a, lt);
  // The trace.
  const fade = 1 - clamp((lt - bar * 1.1) / (beat * 2));
  if (fade > 0) {
    const pen = openPen(plan, lt);
    ctx.save();
    ctx.lineWidth = 6;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    const grad = ctx.createLinearGradient(pen - 700, 0, pen, 0);
    grad.addColorStop(0, "rgba(247,107,21,0)");
    grad.addColorStop(1, `rgba(255,139,62,${fade})`);
    ctx.strokeStyle = grad;
    ctx.beginPath();
    for (let x = Math.max(-40, pen - 900); x <= pen; x += 4) ctx.lineTo(x, ecg(x, plan));
    ctx.stroke();
    ctx.restore();
    // The flat line still to come.
    ctx.fillStyle = HAIRLINE;
    ctx.globalAlpha = fade * clamp(lt / 0.6);
    ctx.fillRect(pen, ECG_Y - 1, W - pen, 2);
    ctx.globalAlpha = 1;
  }
  // You.
  const ap = (lt - bar - beat) / (beat * 2);
  if (ap > 0) {
    glow(ctx, AV.x, AV.y, AV.r * 2.4, 0.22 * clamp(ap * 2));
    avatar(ctx, a, AV.x, AV.y, AV.r * spring(ap * 1.6), ACCENT);
  }
  // The handle is already in the title: under the avatar only a real name adds anything.
  if (a.name && a.name !== a.login) pop(ctx, a, a.name, W / 2, AV.y + 232, 64, (lt - bar - beat * 2) / 0.6, { weight: 600, maxW: W - 140 });
  // The year drops in, a digit a beat.
  const year = String(plan.recap.year);
  const size = 300;
  const tw = measure(ctx, a, year, size, 600, -8);
  let x = W / 2 - tw / 2;
  for (let d = 0; d < year.length; d++) {
    const ch = year[d];
    const cw = measure(ctx, a, ch, size, 600, -8);
    const land = bar * 2 + beat * d;
    const u = lt - (land - 0.32);
    if (u > 0) {
      // A short drop that fades in, so a digit never passes over the name above it.
      const fallY = u < 0.32 ? lerp(-140, 0, (u / 0.32) ** 2) : -bump((u - 0.32) / 0.4) * 40;
      text(ctx, a, ch, x + cw / 2, 1360 + fallY, size, { weight: 600, color: d === year.length - 1 ? LIFT : INK, spacing: -8, alpha: clamp(u / 0.2) });
    }
    x += cw;
  }
  pop(ctx, a, plan.recap.complete ? "Your year on GitHub." : "Your year on GitHub, so far.", W / 2, 1470, 44, (lt - bar * 2 - beat * 2.5) / 0.6, { weight: 400, color: INK2 });
};

const openSpark: SparkFn = (plan, _s, lt) => {
  const { bar, beat } = plan;
  if (lt < bar) {
    const x = openPen(plan, lt);
    return { x, y: ecg(x, plan), r: 10 };
  }
  // Up into the avatar, then hidden behind it, then circling it.
  if (lt < bar + beat) {
    const u = outCubic((lt - bar) / beat);
    return { x: W / 2, y: lerp(ECG_Y, AV.y, u), r: 10 + 8 * Math.sin(Math.PI * u) };
  }
  const ang = (lt - bar - beat) * 2.6 - Math.PI / 2;
  const rr = AV.r + 34;
  return { x: AV.x + Math.cos(ang) * rr, y: AV.y + Math.sin(ang) * rr, r: 9 * clamp((lt - bar - beat * 2) / 0.4) };
};

/** One centred line in mixed colours: [text, colour] parts, rising in like `pop`. */
function rich(ctx: Ctx, a: Assets, parts: [string, string][], y: number, size: number, p: number, weight = 400) {
  if (p <= 0) return;
  const k = spring(p * 1.6);
  const weightOf = (color: string) => (color === INK ? weight : 600);
  // A long name shrinks the whole line until it fits, never below 60%.
  const fit = (sz: number) => parts.reduce((w, [t, color]) => w + measure(ctx, a, t, sz, weightOf(color)), 0);
  const full = fit(size);
  if (full > W - 140) size = Math.max(size * 0.6, Math.floor((size * (W - 140)) / full));
  const widths = parts.map(([t, color]) => measure(ctx, a, t, size, weightOf(color)));
  let x = W / 2 - widths.reduce((s, w) => s + w, 0) / 2;
  parts.forEach(([t, color], i) => {
    text(ctx, a, t, x, y + (1 - k) * 30, size, { align: "left", color, weight: weightOf(color), alpha: clamp(p * 2.5) });
    x += widths[i];
  });
}

// The beginning: everyone on GitHub as 100 dots, in order of arrival. Yours is gold.
const DOTS = { left: W / 2 - 4.5 * 66, top: 770, pitch: 66, r: 23 };
const dotPos = (k: number) => ({ x: DOTS.left + (k % 10) * DOTS.pitch, y: DOTS.top + Math.floor(k / 10) * DOTS.pitch });

const beginning: Draw = (ctx, plan, a, s, lt) => {
  const pl = placeInLine(plan.recap)!;
  const { bar, beat } = plan;
  heading(ctx, a, s, plan, "THE BEGINNING", lt);
  pop(ctx, a, "You were GitHub user", W / 2, 450, 52, (lt - 0.2) / 0.6, { weight: 500 });
  const roll = outQuint((lt - 0.4) / (beat * 3));
  pop(ctx, a, `#${comma(Math.round(pl.id * roll))}`, W / 2, 610, 150, (lt - 0.35) / 0.6, { weight: 700, color: GOLD, spacing: -4, maxW: W - 120 });

  const n = pl.dot;
  for (let k = 0; k < 100; k++) {
    const p = dotPos(k);
    const appear = (lt - (beat * 1.5 + (k / 100) * beat * 2)) / 0.35;
    if (appear <= 0) continue;
    const litAt = beginLit(k, n, beat, bar);
    const lit = k <= n && lt >= litAt;
    const pulse = lit ? bump((lt - litAt) / 0.3) : 0;
    const r = DOTS.r * Math.min(1, spring(appear)) * (1 + pulse * 0.35);
    if (k === n && lit) {
      // You: gold, with rings that go out on every beat.
      const since = lt - litAt;
      for (let j = 0; j < 3; j++) {
        const u = ((since / beat - j * 0.33) % 1 + 1) % 1;
        if (since < j * beat * 0.33) continue;
        ctx.strokeStyle = `rgba(255,209,102,${0.55 * (1 - u)})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(p.x, p.y, DOTS.r + u * 70, 0, Math.PI * 2);
        ctx.stroke();
      }
      glow(ctx, p.x, p.y, 110, 0.5, "255,209,102");
      circle(ctx, p.x, p.y, r * 1.15, GOLD);
    } else circle(ctx, p.x, p.y, r, lit ? "#ffffff" : "rgba(255,255,255,0.2)");
  }

  const after = lt - bar * 2;
  const created = new Date(`${pl.created}T00:00:00Z`);
  const joined = `${MONTHS[created.getUTCMonth()]} ${created.getUTCDate()}, ${created.getUTCFullYear()}`;
  rich(ctx, a, [["You joined on ", INK], [joined, GOLD], [".", INK]], 1520, 44, (after - beat * 0.25) / 0.6);
  rich(ctx, a, [["That was ", INK], [comma(pl.days), GOLD], [pl.days === 1 ? " day ago." : " days ago.", INK]], 1586, 44, (after - beat * 0.75) / 0.6);
  if (pl.before >= 1) rich(ctx, a, [["You got here before ", INK], [`${pl.before}%`, GOLD], [" of GitHub.", INK]], 1652, 44, (after - beat * 1.5) / 0.6);
  else rich(ctx, a, [["One of the ", INK], ["newest", GOLD], [" accounts on GitHub.", INK]], 1652, 44, (after - beat * 1.5) / 0.6);
  const cp = clamp((after - beat * 2.5) / 0.5);
  text(ctx, a, "100 DOTS, ALL OF GITHUB, OLDEST FIRST", W / 2, 1752, 24, { mono: true, color: INK3, spacing: 2, alpha: cp });
  text(ctx, a, "THE GOLD ONE IS YOU", W / 2, 1792, 24, { mono: true, color: GOLD, spacing: 2, alpha: cp });
};

const beginningSpark: SparkFn = (plan, _s, lt) => {
  const pl = placeInLine(plan.recap)!;
  const { bar, beat } = plan;
  const n = pl.dot;
  if (lt < bar) {
    const p = dotPos(0);
    return { x: p.x - 70, y: p.y + Math.sin(lt * 4) * 8, r: 10 };
  }
  if (lt >= bar * 2) {
    const p = dotPos(n);
    return { x: p.x, y: p.y, r: Math.max(0, 10 * (1 - (lt - bar * 2) / 0.15)) };
  }
  // It runs along the dots as they light: everyone who came before you.
  let k = 0;
  while (k < n && beginLit(k + 1, n, beat, bar) <= lt) k++;
  const from = dotPos(k);
  const to = dotPos(Math.min(n, k + 1));
  const t0 = beginLit(k, n, beat, bar);
  const t1 = beginLit(k + 1, n, beat, bar);
  const u = clamp((lt - t0) / Math.max(1e-3, t1 - t0));
  return { x: lerp(from.x, to.x, u), y: lerp(from.y, to.y, u) - 34 * Math.sin(Math.PI * u) * (to.y !== from.y ? 0.3 : 1), r: 10 };
};

// Your hour: a 24-hour clock; the hand sweeps from midnight and each hour grows
// a bar as tall as the commits you made in it.
const DIAL = { x: W / 2, y: 1130, inner: 150, len: 220 };
const hourAng = (h: number) => -Math.PI / 2 + (h / 24) * Math.PI * 2;

function moon(ctx: Ctx, x: number, y: number, r: number, night: boolean) {
  if (night) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.arc(x + r * 0.45, y - r * 0.3, r * 0.85, 0, Math.PI * 2, true);
    ctx.fillStyle = GOLD;
    ctx.fill("evenodd");
    ctx.restore();
    return;
  }
  circle(ctx, x, y, r * 0.6, GOLD);
  ctx.strokeStyle = GOLD;
  ctx.lineWidth = r * 0.14;
  ctx.lineCap = "round";
  for (let i = 0; i < 8; i++) {
    const g = (i / 8) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(g) * r * 0.85, y + Math.sin(g) * r * 0.85);
    ctx.lineTo(x + Math.cos(g) * r * 1.15, y + Math.sin(g) * r * 1.15);
    ctx.stroke();
  }
}

const hours: Draw = (ctx, plan, a, s, lt) => {
  const pk = peakHour(plan.recap)!;
  const { bar, beat } = plan;
  heading(ctx, a, s, plan, "YOUR HOUR", lt);
  hero(ctx, a, hourLabel(pk.hour), lt, 0.1);
  sub(ctx, a, "was when you pushed the most", lt, 0.3);

  const max = Math.max(...pk.hours);
  const show = clamp(lt / 0.5);
  // The face: a faint ring and the four quarter labels.
  ctx.save();
  ctx.globalAlpha = show;
  ctx.strokeStyle = HAIRLINE;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(DIAL.x, DIAL.y, DIAL.inner - 22, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
  [[0, "12 AM"], [6, "6 AM"], [12, "12 PM"], [18, "6 PM"]].forEach(([h, l]) => {
    const g = hourAng(h as number);
    const rr = DIAL.inner + DIAL.len + 52;
    text(ctx, a, l as string, DIAL.x + Math.cos(g) * rr, DIAL.y + Math.sin(g) * rr + 10, 26, { mono: true, color: INK3, alpha: show });
  });

  ctx.lineCap = "round";
  for (let h = 0; h < 24; h++) {
    const v = pk.hours[h] / max;
    const at = hourTime(h, beat);
    const grow = lt < at ? 0 : spring((lt - at) / 0.45);
    const g = hourAng(h);
    const len = (8 + v * DIAL.len) * Math.min(1.05, grow);
    const peak = h === pk.hour;
    ctx.strokeStyle = peak ? GOLD : v > 0 ? `rgba(255,255,255,${0.45 + 0.5 * v})` : "rgba(255,255,255,0.16)";
    ctx.lineWidth = peak ? 26 : 20;
    if (lt < at) {
      ctx.globalAlpha = 0.5 * show;
      ctx.strokeStyle = "rgba(255,255,255,0.16)";
    }
    const l = lt < at ? 8 : len;
    ctx.beginPath();
    ctx.moveTo(DIAL.x + Math.cos(g) * DIAL.inner, DIAL.y + Math.sin(g) * DIAL.inner);
    ctx.lineTo(DIAL.x + Math.cos(g) * (DIAL.inner + l), DIAL.y + Math.sin(g) * (DIAL.inner + l));
    ctx.stroke();
    ctx.globalAlpha = 1;
    if (peak && lt >= at) glow(ctx, DIAL.x + Math.cos(g) * (DIAL.inner + l), DIAL.y + Math.sin(g) * (DIAL.inner + l), 90, 0.5 * grow, "255,209,102");
  }

  // The hand, while it sweeps.
  const sweep = (lt - beat * 2) / (beat * 6);
  if (sweep > 0 && sweep < 1) {
    const g = hourAng(sweep * 24);
    ctx.strokeStyle = "rgba(255,255,255,0.5)";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(DIAL.x, DIAL.y);
    ctx.lineTo(DIAL.x + Math.cos(g) * (DIAL.inner - 34), DIAL.y + Math.sin(g) * (DIAL.inner - 34));
    ctx.stroke();
    circle(ctx, DIAL.x, DIAL.y, 8, INK);
  }
  // Then the verdict in the middle of the clock.
  const vp = (lt - bar * 2) / 0.6;
  if (vp > 0) {
    const night = pk.part === "Night owl" || pk.part === "Evening coder";
    const k = spring(vp * 1.6);
    moon(ctx, DIAL.x, DIAL.y - 34, 38 * k, night);
    text(ctx, a, pk.part.toUpperCase(), DIAL.x, DIAL.y + 52, 24, { mono: true, color: INK, spacing: 2, alpha: clamp(vp * 2), maxW: DIAL.inner * 1.7 });
  }
  rich(ctx, a, [[`${pk.share}%`, GOLD], [` of your commits landed ${pk.when}`, INK]], 1650, 40, (lt - bar * 2 - beat * 0.5) / 0.6);
  text(ctx, a, `${comma(pk.total)} commits, in your own time zone`, W / 2, 1730, 28, { mono: true, color: INK3, alpha: clamp((lt - bar * 2 - beat) / 0.5) });
};

const hoursSpark: SparkFn = (plan, _s, lt) => {
  const pk = peakHour(plan.recap)!;
  const { beat } = plan;
  const sweep = (lt - beat * 2) / (beat * 6);
  const rr = DIAL.inner - 34;
  if (sweep <= 0) return { x: DIAL.x, y: DIAL.y - rr, r: 10 };
  if (sweep < 1) {
    const g = hourAng(sweep * 24);
    return { x: DIAL.x + Math.cos(g) * rr, y: DIAL.y + Math.sin(g) * rr, r: 10 };
  }
  // Done: it settles on top of your hour.
  const g = hourAng(pk.hour);
  const tip = DIAL.inner + DIAL.len * 1.05 + 30;
  const u = outCubic((sweep - 1) * 3);
  const end = sweep >= 1 ? hourAng(24) : g;
  const ang = lerp(end, g + (g < end - Math.PI ? Math.PI * 2 : 0), u);
  const rad = lerp(rr, tip, u);
  return { x: DIAL.x + Math.cos(ang) * rad, y: DIAL.y + Math.sin(ang) * rad, r: 10 };
};

// Rank: zooming in from the whole world to the user's region, one ring a step.
const RANK = { x: W / 2, y: 1130 };
const rankRadii = (n: number) => (n === 3 ? [400, 270, 150] : n === 2 ? [400, 210] : [300]);
// Whole numbers from 1%, one significant digit below that, and never below 0.01%.
const fmtPct = (x: number) => (x >= 1 ? `${Math.round(x)}%` : x < 0.01 ? "0.01%" : `${Number(x.toPrecision(1))}%`);
function crown(ctx: Ctx, x: number, y: number, s: number) {
  ctx.beginPath();
  ctx.moveTo(x - s, y + s * 0.5);
  ctx.lineTo(x - s, y - s * 0.35);
  ctx.lineTo(x - s * 0.5, y + s * 0.1);
  ctx.lineTo(x, y - s * 0.6);
  ctx.lineTo(x + s * 0.5, y + s * 0.1);
  ctx.lineTo(x + s, y - s * 0.35);
  ctx.lineTo(x + s, y + s * 0.5);
  ctx.closePath();
  ctx.fillStyle = GOLD;
  ctx.fill();
}
const rank: Draw = (ctx, plan, a, s, lt) => {
  const steps = rankSteps(plan.recap)!;
  const f = plan.recap.ranks!.followers!;
  const { beat } = plan;
  const n = steps.length;
  const radii = rankRadii(n);
  heading(ctx, a, s, plan, "YOUR RANK", lt);
  let cur = 0;
  for (let i = 0; i < n; i++) if (lt >= rankTime(i, n, beat)) cur = i;
  const t0 = rankTime(cur, n, beat);
  const last = cur === n - 1;
  pop(ctx, a, `#${comma(steps[cur].rank)}`, W / 2, 520, 200, (lt - t0) / 0.45, { weight: 600, spacing: -6, color: last ? GOLD : INK, maxW: W - 120 });
  pop(ctx, a, steps[cur].label, W / 2, 600, 42, (lt - t0 - 0.08) / 0.45, { color: INK2, maxW: W - 140 });

  // A crowd that thins as the rings close in.
  for (let j = 0; j < 90; j++) {
    const ang = rnd(j + 200) * Math.PI * 2;
    const rr = 110 + rnd(j + 300) * (radii[0] - 130);
    let ring = 0;
    while (ring < n - 1 && rr < radii[ring + 1]) ring++;
    const alpha = lt < rankTime(0, n, beat) ? 0 : ring >= cur ? 0.35 : 0.35 * (1 - clamp((lt - t0) / 0.4));
    if (alpha > 0.01) circle(ctx, RANK.x + Math.cos(ang + lt * 0.05) * rr, RANK.y + Math.sin(ang + lt * 0.05) * rr, 5, "#ffffff", alpha);
  }
  for (let i = 0; i < n; i++) {
    const ti = rankTime(i, n, beat);
    if (lt < ti) continue;
    const k = spring((lt - ti) / 0.5);
    const r = radii[i] * Math.min(1.05, k);
    const active = i === cur;
    const gold = active && last;
    circle(ctx, RANK.x, RANK.y, r, gold ? "rgba(255,209,102,0.1)" : "rgba(255,255,255,0.045)");
    ctx.strokeStyle = gold ? GOLD : active ? "rgba(255,255,255,0.8)" : "rgba(255,255,255,0.22)";
    ctx.lineWidth = active ? 4 : 2;
    ctx.beginPath();
    ctx.arc(RANK.x, RANK.y, r, 0, Math.PI * 2);
    ctx.stroke();
    text(ctx, a, steps[i].ring, RANK.x, RANK.y - r - 18, 24, { maxW: radii[i] * 1.6, mono: true, color: gold ? GOLD : active ? INK : INK3, spacing: 3, alpha: clamp((lt - ti) / 0.3) });
  }
  if (last) glow(ctx, RANK.x, RANK.y, 260, 0.35 * clamp((lt - t0) / 0.4), "255,209,102");
  avatar(ctx, a, RANK.x, RANK.y, 78 * spring(lt / 0.5), last ? GOLD : ACCENT);
  if (last && steps[cur].rank === 1) {
    const k = spring((lt - t0 - 0.1) / 0.45);
    if (k > 0) crown(ctx, RANK.x, RANK.y - 118 - (1 - k) * 40, 34 * k);
  }
  const fin = rankTime(n - 1, n, beat) + beat * 0.5;
  rich(ctx, a, [["Top ", INK], [fmtPct((f.world / f.users) * 100), GOLD], [" of everyone on GitHub", INK]], 1660, 42, (lt - fin) / 0.6);
  text(ctx, a, `${comma(f.count)} FOLLOWERS · RANKED WITH GITHUB SEARCH`, W / 2, 1730, 22, { mono: true, color: INK3, spacing: 2, alpha: clamp((lt - fin - beat * 0.5) / 0.5) });
};
const rankSpark: SparkFn = (_p, _s, lt) => {
  const ang = lt * 2.4;
  return { x: RANK.x + Math.cos(ang) * 104, y: RANK.y + Math.sin(ang) * 104, r: 9 };
};

// Quick facts: four tiles, one a beat and a bit.
const FACT = { w: 410, h: 320, gap: 40, top: 700 };
// With three facts the last one sits centred under the first two.
const factPos = (i: number, n = 4) => ({
  x: n % 2 && i === n - 1 ? W / 2 - FACT.w / 2 : W / 2 - FACT.w - FACT.gap / 2 + (i % 2) * (FACT.w + FACT.gap),
  y: FACT.top + Math.floor(i / 2) * (FACT.h + FACT.gap),
});
const facts: Draw = (ctx, plan, a, s, lt) => {
  const list = factList(plan.recap)!;
  heading(ctx, a, s, plan, "QUICK FACTS", lt);
  pop(ctx, a, "A few more things", W / 2, 500, 80, (lt - 0.1) / 0.6, { weight: 600, spacing: -2 });
  list.forEach((f, i) => {
    const t0 = factTime(i, plan.beat);
    if (lt < t0) return;
    const k = spring((lt - t0) / 0.45);
    const b = bump((lt - t0) / 0.3);
    const p = factPos(i, list.length);
    ctx.save();
    ctx.translate(p.x + FACT.w / 2, p.y + FACT.h / 2);
    ctx.scale(k * (1 + b * 0.04), k * (1 + b * 0.04));
    ctx.translate(-FACT.w / 2, -FACT.h / 2);
    rrect(ctx, 0, 0, FACT.w, FACT.h, 32);
    ctx.fillStyle = SURFACE;
    ctx.fill();
    ctx.strokeStyle = b > 0.05 ? `rgba(255,209,102,${0.4 + b * 0.6})` : HAIRLINE_STRONG;
    ctx.lineWidth = 3;
    ctx.stroke();
    text(ctx, a, f.value, 40, 140, 92, { weight: 700, align: "left", color: i === 0 ? GOLD : INK, maxW: FACT.w - 80, spacing: -2 });
    text(ctx, a, f.lines[0], 40, 216, 34, { align: "left", color: INK2, maxW: FACT.w - 80, weight: 400 });
    text(ctx, a, f.lines[1], 40, 262, 34, { align: "left", color: INK, weight: 600, maxW: FACT.w - 80 });
    ctx.restore();
  });
  const c = plan.recap.contributions;
  if (c) text(ctx, a, `FROM ${comma(c.total)} CONTRIBUTIONS IN ${plan.recap.year}`, W / 2, 1560, 24, { mono: true, color: INK3, spacing: 3, alpha: clamp((lt - plan.bar * 1.5) / 0.5) });
};
const factsSpark: SparkFn = (plan, _s, lt) => {
  const n = factList(plan.recap)!.length;
  const corner = (i: number) => {
    const p = factPos(i, n);
    return { x: p.x + FACT.w - 44, y: p.y + 44 };
  };
  let i = 0;
  while (i < n - 1 && lt >= factTime(i + 1, plan.beat) - 0.3) i++;
  const to = corner(i);
  if (i === 0) return { x: lerp(W / 2, to.x, outCubic(lt / factTime(0, plan.beat))), y: lerp(560, to.y, outCubic(lt / factTime(0, plan.beat))), r: 9 };
  const from = corner(i - 1);
  const u = clamp((lt - (factTime(i, plan.beat) - 0.3)) / 0.3);
  return { x: lerp(from.x, to.x, u), y: lerp(from.y, to.y, u) - Math.sin(Math.PI * u) * 80, r: 9 };
};

// Contributions: the spark prints the year, then the days stack into months.
const GRID = { left: 80, pitch: 34, cell: 27, top: [800, 1110] };
const cellPos = (col: number, row: number) => {
  const half = col < 27 ? 0 : 1;
  return { x: GRID.left + (col - half * 27) * GRID.pitch, y: GRID.top[half] + row * GRID.pitch };
};
const sweepX = (plan: Plan, lt: number) => {
  const u = (lt - plan.beat) / plan.bar;
  const half = u < 1 ? 0 : 1;
  return { half, x: GRID.left + clamp(u - half) * 27 * GRID.pitch, active: u >= 0 && u < 2 };
};

function monthStacks(plan: Plan) {
  const per = new Array(12).fill(0);
  const idx = new Map<number, number>();
  for (const d of plan.days) idx.set(d.i, per[d.month]++);
  const maxStack = Math.max(1, ...per);
  const pitch = Math.min(34, 560 / maxStack);
  return { idx, pitch, colW: (W - 160) / 12 };
}

const contributions: Draw = (ctx, plan, a, s, lt) => {
  const c = plan.recap.contributions!;
  const { bar, beat } = plan;
  heading(ctx, a, s, plan, "CONTRIBUTIONS", lt);
  // The count follows the squares as they land, weighted by how busy each day was.
  const totalW = plan.days.reduce((x, d) => x + d.level, 0) || 1;
  const landedW = plan.days.reduce((x, d) => x + (lt >= d.land ? d.level : 0), 0);
  hero(ctx, a, comma(Math.round((c.total * landedW) / totalW)), lt, 0.1);
  sub(ctx, a, `${c.total === 1 ? "contribution" : "contributions"} on ${comma(c.active_days)} ${c.active_days === 1 ? "day" : "days"}`, lt, 0.3);

  const morphAt = bar * 2.5;
  const { idx, pitch, colW } = monthStacks(plan);
  const sw = sweepX(plan, lt);

  // Empty days appear as the spark passes over them, and leave when the months form.
  const gridFade = 1 - clamp((lt - morphAt + 0.4) / 0.5);
  if (gridFade > 0) {
    ctx.fillStyle = LEVELS[0];
    for (let col = 0; col < 54; col++)
      for (let row = 0; row < 7; row++) {
        const p = cellPos(col, row);
        const half = col < 27 ? 0 : 1;
        const passed = sw.half > half || (sw.half === half && sw.x >= p.x) || lt > bar * 2 + beat;
        if (!passed) continue;
        ctx.globalAlpha = gridFade * 0.9;
        rrect(ctx, p.x, p.y, GRID.cell, GRID.cell, 6);
        ctx.fill();
      }
    ctx.globalAlpha = 1;
  }

  // Month letters under the stacks.
  const base = 1560;
  const monthsIn = clamp((lt - morphAt) / 0.6);
  const best = c.best_month ?? -1;
  const highlight = clamp((lt - bar * 3.2) / 0.4);
  for (let m = 0; m < 12; m++) {
    const x = 80 + m * colW + colW / 2;
    text(ctx, a, MONTHS[m].slice(0, 1), x, base + 56, 30, {
      mono: true, alpha: monthsIn, color: m === best && highlight > 0 ? GOLD : INK3, weight: m === best ? 600 : 400,
    });
  }

  for (const d of plan.days) {
    const fallStart = d.land - FALL;
    if (lt < fallStart) continue;
    const target = cellPos(d.col, d.row);
    let x = target.x;
    let y = target.y;
    let sc = 1;
    if (lt < d.land) {
      // Dropping out of the spark.
      const u = (lt - fallStart) / FALL;
      const from = { x: target.x, y: GRID.top[d.col < 27 ? 0 : 1] - 60 };
      y = lerp(from.y, target.y, u * u);
      sc = 0.5 + 0.5 * u;
    } else {
      const k = bump((lt - d.land) / 0.3);
      sc = 1 + k * 0.35;
    }
    // Then off to its month's stack.
    const go = morphAt + d.month * (beat / 4);
    const mu = inOutCubic((lt - (go - 0.42)) / 0.42);
    if (mu > 0) {
      const tx = 80 + d.month * colW + (colW - GRID.cell) / 2;
      const ty = base - (idx.get(d.i)! + 1) * pitch;
      x = lerp(x, tx, mu);
      y = lerp(y, ty, mu) - Math.sin(Math.PI * mu) * 90;
    }
    const dim = highlight > 0 && d.month !== best ? 1 - highlight * 0.55 : 1;
    const color = mu >= 1 ? (d.month === best && highlight > 0 ? GOLD : LEVELS[Math.max(2, d.level)]) : LEVELS[d.level];
    ctx.save();
    ctx.globalAlpha = dim;
    ctx.translate(x + GRID.cell / 2, y + GRID.cell / 2);
    ctx.scale(sc, sc);
    ctx.fillStyle = color;
    const size = mu > 0 ? lerp(GRID.cell, Math.min(GRID.cell, pitch - 4), mu) : GRID.cell;
    rrect(ctx, -GRID.cell / 2, -size / 2, GRID.cell, size, 6);
    ctx.fill();
    ctx.restore();
    // A small ring where it lands.
    const ring = (lt - d.land) / 0.35;
    if (ring > 0 && ring < 1 && mu <= 0) {
      ctx.strokeStyle = `rgba(255,139,62,${0.6 * (1 - ring)})`;
      ctx.lineWidth = 3;
      rrect(ctx, target.x - ring * 14, target.y - ring * 14, GRID.cell + ring * 28, GRID.cell + ring * 28, 8);
      ctx.stroke();
    }
  }

  if (best >= 0 && highlight > 0) {
    const n = plan.days.filter((d) => d.month === best).length;
    const x = 80 + best * colW + colW / 2;
    const top = base - n * pitch - 40;
    pop(ctx, a, `${MONTHS_LONG[best]} · ${comma(c.monthly[best])}`, clamp(x, 220, W - 220), top, 36, highlight * 1.2, { weight: 600, color: GOLD });
  }
};

const contributionsSpark: SparkFn = (plan, _s, lt) => {
  const sw = sweepX(plan, lt);
  if (lt < plan.beat) {
    return { x: GRID.left, y: GRID.top[0] - 60, r: 10 };
  }
  if (sw.active) return { x: sw.x + GRID.cell / 2, y: GRID.top[sw.half] - 60, r: 10 };
  // Done: it rests at the right, above the months.
  const u = outCubic((lt - plan.beat - plan.bar * 2) / 0.6);
  return { x: lerp(GRID.left + 27 * GRID.pitch, W - 100, u), y: lerp(GRID.top[1] - 60, 760, u), r: 10 };
};

// Streak: the days couple up into a train, the spark at the front.
function streakLayout(k: number) {
  const n = Math.min(k, 28);
  const perRow = n <= 7 ? n : 7;
  const size = n <= 7 ? 112 : 92;
  const gap = n <= 7 ? 22 : 18;
  const rows = Math.ceil(n / perRow);
  const top = 1180 - ((rows - 1) * (size + 40)) / 2;
  const left = (W - (perRow * size + (perRow - 1) * gap)) / 2;
  return { n, perRow, size, gap, top, left, rows };
}

const streak: Draw = (ctx, plan, a, s, lt) => {
  const c = plan.recap.contributions!;
  heading(ctx, a, s, plan, "LONGEST STREAK", lt);
  const train = streakBlocks(c.longest_streak, c.longest_start);
  const times = streakTimes(train.blocks.length, plan.beat);
  const coupled = times.filter((x) => lt >= x).length;
  const shown = train.unit !== "day" ? Math.round((coupled / times.length) * c.longest_streak) : coupled;
  hero(ctx, a, `${shown} ${shown === 1 ? "day" : "days"}`, lt, 0.1);
  if (c.longest_start && c.longest_end) sub(ctx, a, `in a row, ${fmtDate(c.longest_start)} to ${fmtDate(c.longest_end)}`, lt, 0.3);

  const L = streakLayout(train.blocks.length);
  for (let i = 0; i < L.n; i++) {
    const row = Math.floor(i / L.perRow);
    const colI = i % L.perRow;
    const tx = L.left + colI * (L.size + L.gap);
    const ty = L.top + row * (L.size + 40);
    const arrive = times[i];
    const u = (lt - (arrive - 0.45)) / 0.45;
    if (u <= 0) continue;
    const x = lerp(-L.size - 40, tx, outQuint(u));
    const settle = bump((lt - arrive) / 0.35);
    // Coupling to the block before it.
    if (colI > 0 && lt >= arrive) {
      ctx.fillStyle = ACCENT;
      ctx.fillRect(tx - L.gap - 2, ty + L.size / 2 - 3, L.gap + 4, 6);
    }
    ctx.save();
    ctx.translate(x + L.size / 2, ty + L.size / 2);
    ctx.rotate(lt < arrive ? -0.05 : settle * 0.06);
    const lit = lt >= arrive;
    rrect(ctx, -L.size / 2, -L.size / 2, L.size, L.size, 18);
    ctx.fillStyle = lit ? ACCENT : ELEVATED;
    ctx.fill();
    const blk = train.blocks[i];
    text(ctx, a, blk.top, 0, -L.size * 0.08, L.size * 0.2, { mono: true, color: lit ? "#2a1405" : INK3, maxW: L.size - 12 });
    text(ctx, a, blk.big, 0, L.size * 0.32, L.size * 0.36, { weight: 600, color: lit ? "#ffffff" : INK2, maxW: L.size - 12 });
    ctx.restore();
  }
  // A glow travels along the finished train, on the beat.
  if (coupled === L.n) {
    const ph = ((lt - times[L.n - 1]) / plan.beat) % 1;
    glow(ctx, W / 2, L.top + (L.rows * (L.size + 40)) / 2 - 20, 500, 0.12 * (1 - ph));
  }
  const foot = clamp((lt - plan.bar * 1.3) / 0.5);
  if (train.unit !== "day")
    text(ctx, a, train.unit === "week" ? "EACH BLOCK IS A WEEK" : "EACH BLOCK IS A MONTH, WITH ITS DAYS", W / 2, L.top + L.rows * (L.size + 40) + 50, 24, {
      mono: true, color: INK3, spacing: 2, alpha: clamp(coupled / L.n) * foot,
    });
  text(ctx, a, `Active on ${comma(c.active_days)} of ${comma(c.days)} days`, W / 2, 1640, 32, { mono: true, color: INK3, alpha: foot });
};

const streakSpark: SparkFn = (plan, _s, lt) => {
  const c = plan.recap.contributions!;
  const L = streakLayout(streakBlocks(c.longest_streak, c.longest_start).blocks.length);
  const times = streakTimes(L.n, plan.beat);
  // The engine: just ahead of the newest block.
  let i = times.filter((x) => lt >= x - 0.45).length - 1;
  if (i < 0) return { x: 60, y: L.top + L.size / 2, r: 12 };
  i = Math.min(i, L.n - 1);
  const row = Math.floor(i / L.perRow);
  const tx = L.left + (i % L.perRow) * (L.size + L.gap);
  const u = outQuint((lt - (times[i] - 0.45)) / 0.45);
  const x = lerp(-L.size - 40, tx, u) + L.size + 26;
  return { x, y: L.top + row * (L.size + 40) + L.size / 2, r: 12 };
};

// Rhythm: the week as seven rows of contribution squares, one row a weekday,
// as long as that day's average; the busiest one lights up gold.
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const WEEK = { top: 720, pitch: 112, cell: 56, gap: 10, left: 240, cells: 10, label: 110, value: W - 100 };
const weekY = (k: number) => WEEK.top + k * WEEK.pitch;
const weekRowAt = (plan: Plan, k: number) => plan.beat * 0.5 + k * plan.beat * 0.5;
const weekLight = (plan: Plan) => plan.beat * 4.5;
function weekCells(plan: Plan, k: number) {
  const avg = plan.recap.contributions!.weekday_avg;
  const v = avg[ORDER[k]];
  const max = Math.max(...avg, 0.01);
  return { v, n: v > 0 ? Math.max(1, Math.round((v / max) * WEEK.cells)) : 0, level: v > 0 ? 1 + Math.round((v / max) * 3) : 0 };
}
const fmtAvg = (v: number) => (v >= 10 ? comma(Math.round(v)) : v.toFixed(1));

const rhythm: Draw = (ctx, plan, a, s, lt) => {
  const c = plan.recap.contributions!;
  const busiest = c.busiest_weekday ?? 0;
  heading(ctx, a, s, plan, "RHYTHM", lt);
  hero(ctx, a, `${WEEKDAYS[busiest]}s`, lt, 0.1);
  sub(ctx, a, "were your busiest day of the week", lt, 0.3);
  const hl = clamp((lt - weekLight(plan)) / 0.4);
  const step = WEEK.cell + WEEK.gap;
  for (let k = 0; k < 7; k++) {
    const y = weekY(k);
    const top = ORDER[k] === busiest;
    const t0 = weekRowAt(plan, k);
    const show = clamp((lt - t0 + 0.25) / 0.3);
    if (show <= 0) continue;
    const { v, n, level } = weekCells(plan, k);
    const dim = hl > 0 && !top ? 1 - hl * 0.45 : 1;
    if (top && hl > 0) {
      ctx.save();
      ctx.globalAlpha = hl;
      rrect(ctx, WEEK.label - 40, y - 16, WEEK.value - WEEK.label + 80, WEEK.cell + 32, 22);
      ctx.fillStyle = "rgba(255,209,102,0.1)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,209,102,0.55)";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }
    text(ctx, a, WEEKDAYS[ORDER[k]].slice(0, 3), WEEK.label, y + WEEK.cell * 0.72, 32, {
      mono: true, align: "left", alpha: show * dim, color: top && hl > 0 ? GOLD : INK2, weight: top ? 600 : 400,
    });
    for (let j = 0; j < WEEK.cells; j++) {
      const x = WEEK.left + j * step;
      ctx.globalAlpha = show * dim;
      ctx.fillStyle = LEVELS[0];
      rrect(ctx, x, y, WEEK.cell, WEEK.cell, 9);
      ctx.fill();
      const at = t0 + j * 0.04;
      if (j < n && lt >= at) {
        const kk = Math.min(1.08, spring((lt - at) / 0.35));
        const sz = WEEK.cell * kk;
        ctx.fillStyle = top && hl > 0 ? GOLD : LEVELS[level];
        rrect(ctx, x + (WEEK.cell - sz) / 2, y + (WEEK.cell - sz) / 2, sz, sz, 9);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    if (top && hl > 0) glow(ctx, WEEK.left + n * step, y + WEEK.cell / 2, 120, 0.4 * hl, "255,209,102");
    text(ctx, a, fmtAvg(v), WEEK.value, y + WEEK.cell * 0.72, 32, {
      mono: true, align: "right", alpha: clamp((lt - t0 - 0.3) / 0.3) * dim, color: top && hl > 0 ? GOLD : INK3, weight: top ? 600 : 400,
    });
  }
  text(ctx, a, "AVERAGE CONTRIBUTIONS A DAY", W / 2, weekY(7) + 10, 24, { mono: true, color: INK3, spacing: 2, alpha: clamp((lt - weekRowAt(plan, 6)) / 0.5) });
  const bd = c.best_day;
  if (bd) rich(ctx, a, [["Biggest day: ", INK], [fmtDate(bd.date, true), GOLD], [`, ${comma(bd.count)} ${bd.count === 1 ? "contribution" : "contributions"}`, INK]], 1640, 36, (lt - weekLight(plan) - 0.3) / 0.6);
};

const rhythmSpark: SparkFn = (plan, _s, lt) => {
  const busiest = plan.recap.contributions!.busiest_weekday ?? 0;
  const step = WEEK.cell + WEEK.gap;
  const end = (k: number) => ({ x: WEEK.left + weekCells(plan, k).n * step + 18, y: weekY(k) + WEEK.cell / 2 });
  if (lt < weekRowAt(plan, 0)) return { x: lerp(W / 2, end(0).x, outCubic(lt / weekRowAt(plan, 0))), y: lerp(760, end(0).y, outCubic(lt / weekRowAt(plan, 0))), r: 10 };
  if (lt < weekLight(plan)) {
    // Runs down the rows as they fill.
    const f = (lt - weekRowAt(plan, 0)) / (plan.beat * 0.5);
    const k = Math.min(6, Math.floor(f));
    const u = outCubic((f - k) * 2);
    const A = end(k);
    const B = end(Math.min(6, k + 1));
    return k >= 6 ? { ...A, r: 10 } : { x: lerp(A.x, B.x, u), y: lerp(A.y, B.y, u), r: 10 };
  }
  // Then it jumps to the busiest day and stays there.
  const A = end(6);
  const B = end(ORDER.indexOf(busiest));
  const u = outCubic((lt - weekLight(plan)) / 0.4);
  return { x: lerp(A.x, B.x, u), y: lerp(A.y, B.y, u) - Math.sin(Math.PI * u) * 80, r: 10 };
};

// Reach: the spark broadcasts; visitors stream in from every side.
const CORE = { x: W / 2, y: 1080 };
const VISITORS = 150;
const visitorStart = (plan: Plan, i: number) => plan.beat * 0.5 + (i / VISITORS) * plan.bar * 1.5 + rnd(i * 7) * 0.2;
const reach: Draw = (ctx, plan, a, s, lt) => {
  const r = plan.recap.reach!;
  const { bar, beat } = plan;
  heading(ctx, a, s, plan, "REACH", lt);
  let arrived = 0;
  for (let i = 0; i < VISITORS; i++) if (lt > visitorStart(plan, i) + 0.9) arrived++;
  hero(ctx, a, comma(countTo(r.views, arrived / VISITORS)), lt, 0.1);
  sub(ctx, a, `repository ${r.views === 1 ? "view" : "views"}, from ${comma(r.visitors)} ${r.visitors === 1 ? "person" : "people"}`, lt, 0.3);

  // Ripples on every beat.
  for (let j = 0; j < 6; j++) {
    const ph = lt / beat - j;
    if (ph < 0 || ph > 3) continue;
    const u = ph / 3;
    ctx.strokeStyle = `rgba(247,107,21,${0.35 * (1 - u)})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(CORE.x, CORE.y, 60 + u * 380, 0, Math.PI * 2);
    ctx.stroke();
  }
  for (let j = 6; j < 4 * 4 + 3; j++) {
    const ph = lt / beat - j;
    if (ph < 0 || ph > 3) continue;
    const u = ph / 3;
    ctx.strokeStyle = `rgba(247,107,21,${0.3 * (1 - u)})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(CORE.x, CORE.y, 60 + u * 380, 0, Math.PI * 2);
    ctx.stroke();
  }
  for (let i = 0; i < VISITORS; i++) {
    const t0 = visitorStart(plan, i);
    const u = (lt - t0) / 0.9;
    if (u <= 0 || u >= 1) continue;
    const ang = rnd(i) * Math.PI * 2;
    const dist = lerp(760 + rnd(i + 3) * 200, 40, inCubic(u) * 0.6 + u * 0.4);
    const x = CORE.x + Math.cos(ang + u * 0.6) * dist;
    const y = CORE.y + Math.sin(ang + u * 0.6) * dist * 0.9;
    circle(ctx, x, y, 5 + rnd(i + 9) * 4, i % 9 === 0 ? LIFT : INK2, clamp(u * 4) * 0.9);
  }
  const k = kickAt(plan, s.start + lt);
  glow(ctx, CORE.x, CORE.y, 200 + 40 * k, 0.35);
  circle(ctx, CORE.x, CORE.y, 46 + 6 * k, ACCENT);
  pulseLine(ctx, CORE.x - 26, CORE.y - 26, 52 / 24, "#ffffff", 2.6);

  // The repository most of them came for, once they have arrived.
  const top = r.top_repos[0];
  if (top) rich(ctx, a, [["Most visited: ", INK], [top.name, GOLD]], 1420, 38, (lt - bar * 1.75) / 0.6, 400);

  const more: string[] = [];
  if (r.clones) more.push(`${comma(r.clones)} ${r.clones === 1 ? "clone" : "clones"}`);
  if (r.peak_day) more.push(`busiest day ${fmtDate(r.peak_day.date, true)}`);
  if (more.length) text(ctx, a, more.join(" · "), W / 2, 1500, 30, { mono: true, color: INK3, alpha: clamp((lt - bar * 2) / 0.5), maxW: W - 160 });
};
const reachSpark: SparkFn = (_p, _s, lt) => ({ x: CORE.x, y: CORE.y, r: lt < 0.8 ? 12 : 0 });

// Audience: followers gather around you; a few drift off.
const AUD = { x: W / 2, y: 1160, r: 120 };
function followerSlot(i: number, n: number) {
  const rings = [22, 34, 46, 64];
  let ring = 0;
  let k = i;
  while (ring < rings.length - 1 && k >= rings[ring]) {
    k -= rings[ring];
    ring++;
  }
  const inRing = Math.min(rings[ring], n - (i - k));
  const rad = AUD.r + 60 + ring * 52;
  return { ang: (k / Math.max(1, inRing)) * Math.PI * 2 + ring * 0.4, rad, ring };
}
const audience: Draw = (ctx, plan, a, s, lt) => {
  const au = plan.recap.audience!;
  const { followers, leavers } = plan.arrivals;
  heading(ctx, a, s, plan, "AUDIENCE", lt);
  const inP = followers.filter((x) => lt >= x + FALL).length / followers.length;
  const outP = leavers.length ? leavers.filter((x) => lt >= x).length / leavers.length : 0;
  const net = Math.round(au.gained * inP - au.lost * outP);
  hero(ctx, a, `${net >= 0 ? "+" : "−"}${comma(Math.abs(net))}`, lt, 0.1);
  sub(ctx, a, `${au.lost ? "net new " : ""}${au.gained - au.lost === 1 ? "follower" : "followers"}. You now have ${comma(au.followers)}.`, lt, 0.3);

  const n = followers.length;
  // Who leaves: spread through the crowd.
  const leaving = new Map<number, number>();
  leavers.forEach((x, j) => leaving.set(Math.floor(((j + 0.5) / leavers.length) * n), x));
  for (let i = 0; i < n; i++) {
    const t0 = followers[i];
    const u = (lt - t0) / FALL;
    if (u <= 0) continue;
    const slot = followerSlot(i, n);
    const spin = lt * (0.22 - slot.ring * 0.04);
    const ang = slot.ang + spin;
    const tx = AUD.x + Math.cos(ang) * slot.rad;
    const ty = AUD.y + Math.sin(ang) * slot.rad;
    const fromAng = rnd(i + 40) * Math.PI * 2;
    const fx = AUD.x + Math.cos(fromAng) * 1100;
    const fy = AUD.y + Math.sin(fromAng) * 1100;
    const e = outCubic(u);
    let x = lerp(fx, tx, e);
    let y = lerp(fy, ty, e);
    let color = LIFT;
    let alpha = 1;
    const lv = leaving.get(i);
    if (lv !== undefined && lt > lv) {
      const v = (lt - lv) / 1.2;
      x = tx + Math.cos(ang) * v * 320;
      y = ty + Math.sin(ang) * v * 320 + v * v * 200;
      color = INK3;
      alpha = 1 - clamp(v);
    }
    const land = bump((lt - t0 - FALL) / 0.3);
    circle(ctx, x, y, 11 + land * 6, color, alpha);
  }
  glow(ctx, AUD.x, AUD.y, AUD.r * 2.2, 0.2);
  avatar(ctx, a, AUD.x, AUD.y, AUD.r * spring(lt / 0.5), ACCENT);
  if (au.profile_views && au.profile_views_since)
    text(ctx, a, `${comma(au.profile_views)} profile views since ${fmtDate(au.profile_views_since)}`, W / 2, 1720, 30, {
      mono: true, color: INK3, alpha: clamp((lt - plan.bar * 2.2) / 0.5),
    });
  if (au.lost) {
    const p = clamp((lt - plan.bar * 2) / 0.5);
    text(ctx, a, `${comma(au.gained)} came, ${comma(au.lost)} drifted off`, W / 2, 1640, 32, { color: INK2, alpha: p });
  }
};
const audienceSpark: SparkFn = (_p, _s, lt) => {
  const ang = lt * 2.2;
  return { x: AUD.x + Math.cos(ang) * (AUD.r + 22), y: AUD.y + Math.sin(ang) * (AUD.r + 22), r: 9 };
};

// Stars: they fall into your top repository, which counts them.
const CARD = { x: 110, y: 1200, w: W - 220, h: 280 };
const stars: Draw = (ctx, plan, a, s, lt) => {
  const st = plan.recap.stars!;
  const rep = topRepo(plan.recap);
  const drops = plan.arrivals.stars;
  heading(ctx, a, s, plan, "STARS", lt);
  const landed = drops.filter((x) => lt >= x + FALL).length;
  hero(ctx, a, `+${comma(countTo(st.gained, landed / drops.length))}`, lt, 0.1);
  sub(ctx, a, `${st.gained === 1 ? "star" : "stars"} this year. ${comma(st.total)} in total.`, lt, 0.3);

  // The card bumps each time a star lands.
  let bumpK = 0;
  for (const x of drops) bumpK = Math.max(bumpK, bump((lt - x - FALL) / 0.25));
  const sc = 1 + bumpK * 0.03;
  ctx.save();
  ctx.translate(CARD.x + CARD.w / 2, CARD.y + CARD.h / 2);
  ctx.scale(sc, sc);
  ctx.translate(-CARD.w / 2, -CARD.h / 2);
  const cardIn = spring(lt / 0.5);
  ctx.globalAlpha = clamp(lt / 0.3);
  glow(ctx, CARD.w / 2, CARD.h / 2, 520, 0.12 + bumpK * 0.15);
  rrect(ctx, 0, (1 - cardIn) * 60, CARD.w, CARD.h, 32);
  ctx.fillStyle = SURFACE;
  ctx.fill();
  ctx.strokeStyle = bumpK > 0.05 ? `rgba(255,139,62,${0.4 + bumpK * 0.6})` : HAIRLINE_STRONG;
  ctx.lineWidth = 3;
  ctx.stroke();
  if (rep) {
    text(ctx, a, "TOP REPOSITORY", 56, 82, 26, { mono: true, color: INK3, align: "left", spacing: 3 });
    text(ctx, a, rep.name, 56, 160, 62, { weight: 600, align: "left", maxW: CARD.w - 112 });
    if (rep.stars !== null) {
      const shown = rep.stars - rep.gained + Math.round((rep.gained * landed) / drops.length);
      star(ctx, 72, 222, 22, 0, LIFT);
      text(ctx, a, comma(shown), 110, 236, 44, { weight: 600, align: "left", color: LIFT });
      text(ctx, a, `+${comma(rep.gained)} this year`, CARD.w - 56, 236, 32, { align: "right", color: INK2, alpha: clamp((lt - plan.bar * 2) / 0.4) });
    }
  }
  ctx.restore();

  // Where the repository stands on all of GitHub.
  const rr = plan.recap.ranks?.repo;
  if (rr && rep && rr.name === rep.name) {
    const at = plan.bar * 2 + plan.beat * 0.5;
    rich(ctx, a, [[`#${comma(rr.world)}`, GOLD], [" of all repos on GitHub", INK]], 1590, 40, (lt - at) / 0.6);
    if (rr.language)
      rich(ctx, a, [[`#${comma(rr.language.rank)}`, GOLD], [` among ${rr.language.name} repos`, INK]], 1656, 40, (lt - at - plan.beat * 0.75) / 0.6);
  }

  drops.forEach((t0, i) => {
    const u = (lt - t0) / FALL;
    if (u <= 0 || u >= 1) return;
    const x0 = 140 + rnd(i * 3) * (W - 280);
    const tx = CARD.x + 72 + rnd(i * 5) * 40;
    const ty = CARD.y + 222;
    const x = lerp(x0, tx, u * u);
    const y = lerp(720, ty, u * u);
    glow(ctx, x, y, 60, 0.3);
    star(ctx, x, y, 20 + rnd(i) * 10, u * 3 + i, i % 4 ? LIFT : "#ffd2ad");
  });
  // Sparkles where they land.
  drops.forEach((t0, i) => {
    const v = (lt - t0 - FALL) / 0.4;
    if (v <= 0 || v >= 1) return;
    for (let j = 0; j < 5; j++) {
      const ang = (j / 5) * Math.PI * 2 + i;
      circle(ctx, CARD.x + 72 + Math.cos(ang) * v * 70, CARD.y + 222 + Math.sin(ang) * v * 70, 4 * (1 - v), LIFT);
    }
  });
};
const starsSpark: SparkFn = (plan, _s, lt) => {
  // It leads the stars down, then rests on the card.
  const u = clamp(lt / (plan.beat * 1.5));
  return { x: lerp(W / 2, CARD.x + CARD.w - 70, u), y: lerp(760, CARD.y - 30, u), r: 10 };
};

// Languages: a ring fills in, one language a beat.
const RING = { x: W / 2, y: 1150, r: 280, w: 80 };
const SHADES = [ACCENT, "rgba(255,255,255,0.88)", "rgba(255,255,255,0.62)", "rgba(255,255,255,0.42)", "rgba(255,255,255,0.26)"];
const languages: Draw = (ctx, plan, a, s, lt) => {
  const langs = plan.recap.repositories.languages.slice(0, 5);
  const sum = langs.reduce((x, l) => x + l.share, 0) || 1;
  heading(ctx, a, s, plan, "LANGUAGES", lt);
  hero(ctx, a, langs[0].name, lt, 0.1, 180);
  sub(ctx, a, "led your repositories", lt, 0.3);
  let from = -Math.PI / 2;
  ctx.lineCap = "butt";
  langs.forEach((l, i) => {
    const span = (l.share / sum) * Math.PI * 2;
    const g = outCubic((lt - (plan.beat * (1 + i) - 0.3)) / 0.3);
    if (g > 0) {
      ctx.strokeStyle = SHADES[i];
      ctx.lineWidth = RING.w * (i === 0 ? 1 : 0.8) + bump((lt - plan.beat * (1 + i)) / 0.3) * 18;
      ctx.beginPath();
      ctx.arc(RING.x, RING.y, RING.r, from + 0.015, from + Math.max(0.02, span * g - 0.015));
      ctx.stroke();
    }
    from += span;
    const ly = 1560 + i * 56;
    const p = clamp((lt - plan.beat * (1 + i)) / 0.4);
    ctx.globalAlpha = p;
    ctx.fillStyle = SHADES[i];
    rrect(ctx, 260, ly - 22, 22, 22, 5);
    ctx.fill();
    ctx.globalAlpha = 1;
    text(ctx, a, l.name, 304, ly, 34, { maxW: W - 260 - 304 - 110, align: "left", alpha: p, color: i ? INK2 : INK, weight: i ? 400 : 600 });
    text(ctx, a, `${Math.round((l.share / sum) * 100)}%`, W - 260, ly, 32, { align: "right", alpha: p, mono: true, color: i ? INK3 : GOLD });
  });
  pop(ctx, a, `${Math.round((langs[0].share / sum) * 100)}%`, RING.x, RING.y + 36, 110, (lt - plan.beat * 1.2) / 0.5, { weight: 600 });
};
const languagesSpark: SparkFn = (plan, _s, lt) => {
  const ang = -Math.PI / 2 + lt * 2.4;
  return { x: RING.x + Math.cos(ang) * (RING.r + 70), y: RING.y + Math.sin(ang) * (RING.r + 70), r: 9 };
};

// Archetype: everything gathers into the spark, then it bursts into your badge.
const CENTER = { x: W / 2, y: 880 };
function emblem(ctx: Ctx, key: string, x: number, y: number, r: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = "#ffffff";
  ctx.fillStyle = "#ffffff";
  ctx.lineWidth = r * 0.08;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const s = r * 0.5;
  if (key === "star_magnet") {
    star(ctx, 0, 0, s, 0, "#ffffff");
  } else if (key === "builder") {
    for (const [dx, dy] of [[-0.5, 0.3], [0.5, 0.3], [0, -0.55]]) {
      rrect(ctx, dx * s - s * 0.45, dy * s - s * 0.45, s * 0.9, s * 0.9, s * 0.12);
      ctx.fill();
    }
  } else if (key === "connector" || key === "collaborator") {
    const pts = [[-0.7, 0.4], [0.7, 0.4], [0, -0.6]];
    ctx.beginPath();
    pts.forEach(([px, py], i) => (i ? ctx.lineTo(px * s, py * s) : ctx.moveTo(px * s, py * s)));
    ctx.closePath();
    ctx.stroke();
    for (const [px, py] of pts) circle(ctx, px * s, py * s, s * 0.24, "#ffffff");
  } else if (key === "crowd_puller") {
    ctx.beginPath();
    ctx.ellipse(0, 0, s, s * 0.55, 0, 0, Math.PI * 2);
    ctx.stroke();
    circle(ctx, 0, 0, s * 0.28, "#ffffff");
  } else {
    pulseLine(ctx, -s, -s, (s * 2) / 24, "#ffffff", 2.4);
  }
  ctx.restore();
}

const GATHER = 90;
const archetype: Draw = (ctx, plan, a, s, lt) => {
  const ar = ARCHETYPES[plan.recap.archetype.key];
  const { bar, beat } = plan;
  // The build: pieces of the year spiral into the centre.
  if (lt < bar + 0.1) {
    const p = clamp(lt / bar);
    text(ctx, a, "ALL OF THAT MAKES YOU…", W / 2, 300, 30, { mono: true, color: INK2, spacing: 4, alpha: clamp((lt - 0.3) / 0.5) });
    for (let i = 0; i < GATHER; i++) {
      const t0 = rnd(i + 200) * bar * 0.55;
      const u = clamp((lt - t0) / (bar - t0));
      if (lt < t0) continue;
      const ang = rnd(i + 300) * Math.PI * 2 + u * 4;
      const d = lerp(500 + rnd(i) * 500, 0, inCubic(u));
      const x = CENTER.x + Math.cos(ang) * d;
      const y = CENTER.y + Math.sin(ang) * d;
      const k = i % 3;
      if (k === 0) {
        ctx.fillStyle = LEVELS[2 + (i % 3)];
        rrect(ctx, x - 12, y - 12, 24, 24, 5);
        ctx.fill();
      } else if (k === 1) star(ctx, x, y, 14, u * 6, LIFT);
      else circle(ctx, x, y, 9, INK2);
    }
    glow(ctx, CENTER.x, CENTER.y, 200 + p * 300, 0.15 + p * 0.45);
  }
  // The drop.
  const d = lt - bar;
  if (d >= 0) {
    // Shockwave and burst.
    const sw = d / 0.9;
    if (sw < 1) {
      ctx.strokeStyle = `rgba(255,139,62,${1 - sw})`;
      ctx.lineWidth = 14 * (1 - sw) + 2;
      ctx.beginPath();
      ctx.arc(CENTER.x, CENTER.y, 180 + outCubic(sw) * 900, 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < 40; i++) {
        const ang = (i / 40) * Math.PI * 2 + rnd(i) * 0.2;
        const dist = 200 + outCubic(sw) * (500 + rnd(i + 1) * 400);
        circle(ctx, CENTER.x + Math.cos(ang) * dist, CENTER.y + Math.sin(ang) * dist, 8 * (1 - sw), i % 2 ? LIFT : INK, 1 - sw);
      }
    }
    const k = kickAt(plan, s.start + lt);
    const r = 190 * spring(d / 0.55);
    glow(ctx, CENTER.x, CENTER.y, r * 2.6 + 30 * k, 0.4);
    // Badge: rotating dashed ring, orange disc, emblem.
    ctx.save();
    ctx.translate(CENTER.x, CENTER.y);
    ctx.rotate(d * 0.4);
    ctx.setLineDash([18, 16]);
    ctx.strokeStyle = "rgba(255,139,62,0.6)";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.22, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    const disc = ctx.createLinearGradient(CENTER.x - r, CENTER.y - r, CENTER.x + r, CENTER.y + r);
    disc.addColorStop(0, LIFT);
    disc.addColorStop(1, "#d94e0a");
    ctx.fillStyle = disc;
    ctx.beginPath();
    ctx.arc(CENTER.x, CENTER.y, r * (1 + k * 0.03), 0, Math.PI * 2);
    ctx.fill();
    emblem(ctx, plan.recap.archetype.key, CENTER.x, CENTER.y, r);
    // Small stars orbit the badge.
    for (let i = 0; i < 6; i++) {
      const ang = d * 0.9 + (i / 6) * Math.PI * 2;
      star(ctx, CENTER.x + Math.cos(ang) * r * 1.55, CENTER.y + Math.sin(ang) * r * 1.55, 12, ang, i % 2 ? LIFT : INK2, clamp((d - 0.3) / 0.4));
    }
    text(ctx, a, "YOUR YEAR, IN ONE LINE", W / 2, 300, 30, { mono: true, color: GOLD, spacing: 4, alpha: clamp(d / 0.4) });
    pop(ctx, a, ar.title, W / 2, 1290, 112, (d - 0.15) / 0.6, { weight: 600, spacing: -3 });
    pop(ctx, a, ar.tagline, W / 2, 1370, 44, (d - beat) / 0.6, { weight: 400, color: INK2 });
    const rp = (d - beat * 2.5) / 0.6;
    if (rp > 0) {
      ctx.save();
      ctx.globalAlpha = clamp(rp * 2);
      const y = 1460 + (1 - spring(rp * 1.6)) * 40;
      rrect(ctx, 110, y, W - 220, 170, 24);
      ctx.fillStyle = SURFACE;
      ctx.fill();
      ctx.strokeStyle = HAIRLINE_STRONG;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = ACCENT;
      ctx.fillRect(W / 2 - 40, y, 80, 5);
      const words = plan.recap.archetype.reason;
      setFont(ctx, a, 38, 400, 0);
      const lines: string[] = [];
      let line = "";
      for (const w of words.split(" ")) {
        const next = line ? `${line} ${w}` : w;
        if (line && ctx.measureText(next).width > W - 300) {
          lines.push(line);
          line = w;
        } else line = next;
      }
      lines.push(line);
      lines.slice(0, 2).forEach((l, i) => text(ctx, a, l, W / 2, y + 74 + i * 50 + (lines.length === 1 ? 24 : 0), 38, { color: INK }));
      ctx.restore();
    }
  }
};
const archetypeSpark: SparkFn = (plan, _s, lt) => {
  if (lt >= plan.bar) return null;
  const p = clamp(lt / plan.bar);
  return { x: CENTER.x, y: CENTER.y, r: 12 + p * p * 40 };
};

// Outro: your year on one card, then the mark. Laid out like the other scenes:
// the label at the heading line, then the avatar and title, the tiles, the mark.
const OUT = { avatar: 460, title: 690, name: 750, tiles: 830, mark: 1500 };
const outro: Draw = (ctx, plan, a, _s, lt) => {
  const { beat, bar } = plan;
  const r = plan.recap;
  text(ctx, a, `YOUR ${r.year}`, W / 2, 300, 28, { mono: true, color: GOLD, spacing: 4, alpha: clamp((lt - 0.15) / 0.5) });
  avatar(ctx, a, W / 2, OUT.avatar, 80 * spring(lt / 0.5), ACCENT);
  pop(ctx, a, `That was your ${r.year}.`, W / 2, OUT.title, 76, (lt - 0.3) / 0.6, { weight: 600 });
  const who = a.name && a.name !== a.login && measure(ctx, a, `${a.name} · @${a.login}`, 32, 500) <= W - 160 ? `${a.name} · @${a.login}` : `@${a.login}`;
  pop(ctx, a, who, W / 2, OUT.name, 32, (lt - 0.5) / 0.6, { color: INK3, maxW: W - 160 });
  const stats = cardStats(r);
  const tw = (W - 160 - 24) / 2;
  const th = 170;
  stats.forEach((st, i) => {
    const p = (lt - beat * (2 + i)) / 0.6;
    if (p <= 0) return;
    // An odd last tile sits in the middle.
    const x = stats.length % 2 && i === stats.length - 1 ? W / 2 - tw / 2 : 80 + (i % 2) * (tw + 24);
    const y = OUT.tiles + Math.floor(i / 2) * (th + 24);
    const k = spring(p * 1.6);
    ctx.save();
    ctx.globalAlpha = clamp(p * 2.5);
    ctx.translate(x + tw / 2, y + th / 2 + (1 - k) * 50);
    ctx.scale(0.9 + 0.1 * k, 0.9 + 0.1 * k);
    rrect(ctx, -tw / 2, -th / 2, tw, th, 24);
    ctx.fillStyle = SURFACE;
    ctx.fill();
    ctx.strokeStyle = HAIRLINE_STRONG;
    ctx.lineWidth = 2;
    ctx.stroke();
    text(ctx, a, st.label.toUpperCase(), -tw / 2 + 36, -th / 2 + 58, 22, { mono: true, color: INK3, align: "left", spacing: 2 });
    text(ctx, a, st.value, -tw / 2 + 36, -th / 2 + 132, 62, { weight: 600, align: "left", color: i === 0 ? GOLD : INK, maxW: tw - 72 });
    ctx.restore();
  });
  // The mark: a line runs across and beats once, and GitPulse appears.
  const m = (lt - bar * 2.5) / (beat * 2);
  if (m > 0) {
    const y = OUT.mark;
    ctx.save();
    ctx.strokeStyle = LIFT;
    ctx.lineWidth = 5;
    ctx.lineJoin = "round";
    ctx.beginPath();
    const end = lerp(80, W - 80, outCubic(m));
    for (let x = 80; x <= end; x += 4) {
      const d = (x - W / 2) / 70;
      const yy = Math.abs(d) < 1 ? y - Math.sin(d * Math.PI * 2) * 70 * (1 - Math.abs(d)) : y;
      x === 80 ? ctx.moveTo(x, yy) : ctx.lineTo(x, yy);
    }
    ctx.stroke();
    ctx.restore();
    const lp = (lt - bar * 3) / 0.6;
    if (lp > 0) {
      const k = spring(lp * 1.6);
      const size = 96 * k;
      // The logo and the name centred together as one mark.
      const gap = 28;
      const wordW = measure(ctx, a, "GitPulse", 66, 600);
      const left = W / 2 - (96 + gap + wordW) / 2;
      logo(ctx, left + (96 - size) / 2, 1610 + (96 - size) / 2, size);
      text(ctx, a, "GitPulse", left + 96 + gap, 1680, 66, { weight: 600, align: "left", alpha: clamp(lp * 2) });
      text(ctx, a, "Your GitHub, remembered.", W / 2, 1770, 36, { color: INK2, alpha: clamp(lp * 2 - 0.4) });
      text(ctx, a, `Get yours at ${a.site}`, W / 2, 1835, 30, { mono: true, color: GOLD, alpha: clamp(lp * 2 - 0.8) });
    }
  }
};
const outroSpark: SparkFn = (plan, _s, lt) => {
  const m = (lt - plan.bar * 2.5) / (plan.beat * 2);
  if (m <= 0) {
    const ang = lt * 2.4 - Math.PI / 2;
    return { x: W / 2 + Math.cos(ang) * 104, y: OUT.avatar + Math.sin(ang) * 104, r: 8 };
  }
  if (m >= 1) return null;
  const x = lerp(80, W - 80, outCubic(m));
  const d = (x - W / 2) / 70;
  const y = Math.abs(d) < 1 ? OUT.mark - Math.sin(d * Math.PI * 2) * 70 * (1 - Math.abs(d)) : OUT.mark;
  return { x, y, r: 10 };
};

const SCENES: Record<SceneKey, Draw> = { open, beginning, hours, contributions, streak, rhythm, reach, audience, stars, languages, archetype, outro, rank, facts };
const SPARK: Record<SceneKey, SparkFn> = {
  open: openSpark, beginning: beginningSpark, hours: hoursSpark, contributions: contributionsSpark, streak: streakSpark, rhythm: rhythmSpark, reach: reachSpark,
  rank: rankSpark, facts: factsSpark,
  audience: audienceSpark, stars: starsSpark, languages: languagesSpark, archetype: archetypeSpark, outro: outroSpark,
};
