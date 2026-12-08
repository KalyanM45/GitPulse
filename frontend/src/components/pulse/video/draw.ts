/**
 * The pictures of the Year in Pulse video. `drawFrame(ctx, plan, assets, t)`
 * is a pure function of time: the live player and the MP4 encoder both call it,
 * so the preview and the file are the same frames.
 */

import { comma, compact, languageColor } from "@/lib/format";
import { ARCHETYPES, MONTHS, MONTHS_LONG, WEEKDAYS } from "../archetypes";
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
const lerp = (a: number, b: number, x: number) => a + (b - a) * x;
const outCubic = (x: number) => 1 - (1 - clamp(x)) ** 3;
const outBack = (x: number) => {
  const c = 1.7;
  const y = clamp(x) - 1;
  return 1 + (c + 1) * y ** 3 + c * y ** 2;
};
const inCubic = (x: number) => clamp(x) ** 3;
/** 0 → 1 as an element arrives at `at` seconds into its scene. */
const enter = (lt: number, at: number, d = 0.5) => outCubic((lt - at) / d);
/** The count-up value at scene time lt; the score's ticks follow the same curve. */
const counted = (s: Scene, lt: number, value: number) =>
  Math.round(value * outCubic((lt - (s.countAt ?? 0)) / COUNT_LEN));

// Fixed pseudo-random numbers, so every render is identical.
const rand = (() => {
  let x = 1234567;
  return Array.from({ length: 512 }, () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648;
  });
})();

// ── Drawing helpers ──
function font(ctx: Ctx, a: Assets, size: number, weight = 700, spacing = 0) {
  ctx.font = `${weight} ${size}px ${a.font}`;
  if ("letterSpacing" in ctx) (ctx as Ctx & { letterSpacing: string }).letterSpacing = `${spacing}px`;
}

function text(
  ctx: Ctx, a: Assets, s: string, x: number, y: number, size: number,
  o: { weight?: number; color?: string | CanvasGradient; align?: CanvasTextAlign; alpha?: number; spacing?: number; maxW?: number; minScale?: number } = {},
) {
  if ((o.alpha ?? 1) <= 0) return;
  ctx.save();
  ctx.globalAlpha *= o.alpha ?? 1;
  let sz = size;
  font(ctx, a, sz, o.weight ?? 700, o.spacing ?? 0);
  if (o.maxW) {
    // Shrink a little, then shorten with an ellipsis rather than become unreadable.
    while (sz > size * (o.minScale ?? 0.72) && ctx.measureText(s).width > o.maxW) {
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
function rise(ctx: Ctx, a: Assets, s: string, x: number, y: number, size: number, p: number, o: Parameters<typeof text>[6] = {}) {
  text(ctx, a, s, x, y + (1 - p) * 46, size, { ...o, alpha: (o.alpha ?? 1) * p });
}

function rrect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, Math.max(0, h), Math.min(r, w / 2, Math.max(0, h) / 2));
}

function grad(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, from: string, to: string) {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  g.addColorStop(0, from);
  g.addColorStop(1, to);
  return g;
}

function glass(ctx: Ctx, x: number, y: number, w: number, h: number, alpha = 1) {
  ctx.save();
  ctx.globalAlpha *= alpha;
  rrect(ctx, x, y, w, h, 36);
  ctx.fillStyle = "rgba(255,255,255,0.07)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.12)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

function glow(ctx: Ctx, x: number, y: number, r: number, color: string, alpha: number) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color);
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.save();
  ctx.globalAlpha = clamp(alpha);
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
  ctx.restore();
}

function star(ctx: Ctx, x: number, y: number, r: number, rot = 0) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rr = i % 2 ? r * 0.45 : r;
    const ang = rot - Math.PI / 2 + (i * Math.PI) / 5;
    ctx.lineTo(x + Math.cos(ang) * rr, y + Math.sin(ang) * rr);
  }
  ctx.closePath();
}

const hexAlpha = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

/** How hard the kick just hit: 1 on the beat, falling away before the next. */
function kick(plan: Plan, s: Scene, t: number): number {
  if (s.section !== "groove" && s.section !== "drop") return 0;
  const step = plan.halfTime ? plan.beat * 2 : plan.beat;
  return Math.exp(-(((t - s.start) % step) / plan.beat) * 6);
}

// ── The frame ──
export function drawFrame(ctx: Ctx, plan: Plan, a: Assets, t: number) {
  const s = sceneAt(plan, t);
  const lt = t - s.start;
  const i = plan.scenes.indexOf(s);
  const prev = plan.scenes[i - 1];
  const k = kick(plan, s, t);

  ctx.save();
  background(ctx, plan, s, prev, lt, t, k);

  // The scene itself, with a small push on each kick and a quick fade at the cut.
  const out = s.key === "outro" ? 1 : clamp((s.dur - lt) / 0.22);
  const zoom = 1 + k * 0.012 + (1 - out) * 0.05;
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.scale(zoom, zoom);
  ctx.translate(-W / 2, -H / 2);
  ctx.globalAlpha = out;
  SCENES[s.key](ctx, plan, a, s, lt);
  ctx.restore();

  chrome(ctx, plan, a, s, t);

  // Cuts: a soft flash into the intro, a hard white one on the reveal.
  if (s.key === "archetype") {
    ctx.fillStyle = "#fff";
    ctx.globalAlpha = clamp(1 - lt / 0.5) ** 2;
    ctx.fillRect(0, 0, W, H);
  } else if (s.key !== "open" && lt < 0.18) {
    ctx.fillStyle = "#fff";
    ctx.globalAlpha = (1 - lt / 0.18) * (s.key === "intro" ? 0.5 : 0.12);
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

function background(ctx: Ctx, plan: Plan, s: Scene, prev: Scene | undefined, lt: number, t: number, k: number) {
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#06060b";
  ctx.fillRect(0, 0, W, H);

  // Two drifting glows in the scene's colours, crossfading from the last scene's.
  const mix = prev ? clamp(lt / 0.45) : 1;
  const strength = s.key === "open" ? 0.35 + clamp(lt / (plan.bar * 2)) * 0.4 : s.key === "build" ? 0.25 : 0.85;
  const layers: [Scene, number][] = prev && mix < 1 ? [[prev, 1 - mix], [s, mix]] : [[s, 1]];
  for (const [sc, w] of layers) {
    glow(ctx, W * (0.2 + 0.1 * Math.sin(t * 0.4)), H * (0.22 + 0.04 * Math.cos(t * 0.3)), 1000, sc.glow[0], w * strength * (0.75 + k * 0.25));
    glow(ctx, W * (0.85 + 0.08 * Math.cos(t * 0.35)), H * (0.8 + 0.05 * Math.sin(t * 0.5)), 1100, sc.glow[1], w * strength * 0.8);
  }

  // Dust drifting upwards.
  ctx.fillStyle = "#fff";
  for (let j = 0; j < 70; j++) {
    const x = rand[j * 3] * W + Math.sin(t * 0.5 + j) * 20;
    const y = (((rand[j * 3 + 1] * H - t * (20 + rand[j * 3 + 2] * 50)) % H) + H) % H;
    ctx.globalAlpha = 0.05 + rand[j * 3 + 2] * 0.14 + k * 0.08;
    ctx.beginPath();
    ctx.arc(x, y, 1.5 + rand[j * 3 + 2] * 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // A vignette to hold the eye in the middle.
  const v = ctx.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, H * 0.75);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, "rgba(0,0,0,0.55)");
  ctx.globalAlpha = 1;
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);
}

/** Story-style progress at the top and the brand line. */
function chrome(ctx: Ctx, plan: Plan, a: Assets, s: Scene, t: number) {
  if (s.key === "open") return;
  const shown = plan.scenes.filter((x) => x.key !== "open" && x.key !== "build");
  const alpha = s.key === "intro" ? clamp((t - s.start) / 0.5) : 1;
  ctx.save();
  ctx.globalAlpha = alpha;
  const gap = 10;
  const x0 = 64;
  const w = (W - x0 * 2 - gap * (shown.length - 1)) / shown.length;
  shown.forEach((sc, j) => {
    const x = x0 + j * (w + gap);
    rrect(ctx, x, 70, w, 8, 4);
    ctx.fillStyle = "rgba(255,255,255,0.18)";
    ctx.fill();
    const end = sc.key === "archetype" ? sc.start + sc.dur : sc.start + sc.dur;
    const start = sc.key === "archetype" ? sc.start - plan.bar : sc.start; // the build-up belongs to the reveal
    const p = clamp((t - start) / (end - start));
    if (p > 0) {
      rrect(ctx, x, 70, w * p, 8, 4);
      ctx.fillStyle = "#fff";
      ctx.fill();
    }
  });
  // The brand waits for the end; up here, only the year.
  text(ctx, a, `YEAR IN PULSE · ${plan.recap.year}`, W / 2, 140, 26, { weight: 600, spacing: 8, color: "rgba(255,255,255,0.5)" });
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

// ── Scenes ──
type Draw = (ctx: Ctx, plan: Plan, a: Assets, s: Scene, lt: number) => void;

/** The heartbeat line: flat, with a beat where each thump of the score lands. */
function ecg(ctx: Ctx, plan: Plan, lt: number, y0: number, alpha: number) {
  const span = plan.bar;
  const head = clamp(lt / span) * W;
  const beats = [plan.beat * 1.5, plan.beat * 3.5].map((b) => (b / span) * W);
  const yAt = (x: number) => {
    let y = 0;
    for (const bx of beats) {
      const d = x - bx;
      for (const [off, amp, wd] of [[0, -260, 14], [26, 180, 16], [-30, 30, 18], [200, 0, 1]] as const) {
        const z = (d - off) / wd;
        y += amp * Math.exp(-z * z);
      }
      // the second, softer beat ("dub")
      const z2 = (d - 118) / 16;
      y += -120 * Math.exp(-z2 * z2);
    }
    return y0 + y;
  };
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineWidth = 7;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = grad(ctx, 0, 0, W, 0, "#6366f1", "#e879f9");
  ctx.shadowColor = "#a78bfa";
  ctx.shadowBlur = 30;
  ctx.beginPath();
  for (let x = 0; x <= Math.min(head, W); x += 4) (x === 0 ? ctx.moveTo : ctx.lineTo).call(ctx, x, yAt(x));
  ctx.stroke();
  ctx.shadowBlur = 0;
  if (head < W) {
    glow(ctx, head, yAt(head), 120, "#e9d5ff", alpha);
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(head, yAt(head), 10, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

const open: Draw = (ctx, plan, a, s, lt) => {
  const r = plan.recap;
  const bar = plan.bar;
  if (lt < bar) {
    ecg(ctx, plan, lt, H / 2, 1);
    text(ctx, a, "Listen.", W / 2, H / 2 + 300, 40, { weight: 500, color: "rgba(255,255,255,0.5)", alpha: enter(lt, 0.2, 0.8) * clamp((bar - lt) / 0.3), spacing: 8 });
    return;
  }
  const lb = lt - bar;
  ecg(ctx, plan, bar, H / 2 - 520, 0.35 * (1 - enter(lb, 0, 1.5)));
  const p = outBack(lb / 0.6);
  ctx.save();
  ctx.translate(W / 2, H / 2 + 40);
  const sc = lerp(1.5, 1, outCubic(lb / 0.7));
  ctx.scale(sc, sc);
  text(ctx, a, String(r.year), 0, 0, 330, {
    weight: 800, spacing: -12, alpha: clamp(p),
    color: grad(ctx, -300, -250, 300, 0, "#ffffff", "#c4b5fd"),
  });
  ctx.restore();
  rise(ctx, a, "YEAR IN PULSE", W / 2, H / 2 + 170, 46, enter(lb, 0.35), { weight: 600, spacing: 18, color: "rgba(255,255,255,0.75)" });
  rise(ctx, a, r.complete ? "Your year on GitHub, set to music." : `Your year on GitHub so far, set to music.`, W / 2, H / 2 + 250, 36, enter(lb, 0.6), { weight: 400, color: "rgba(255,255,255,0.5)" });
};

const intro: Draw = (ctx, plan, a, s, lt) => {
  const p = outBack(lt / 0.7);
  const cy = 760;
  const R = 190;
  // Turning gradient ring.
  ctx.save();
  ctx.translate(W / 2, cy);
  ctx.scale(clamp(p, 0, 1.2), clamp(p, 0, 1.2));
  ctx.rotate(lt * 0.8);
  ctx.lineWidth = 14;
  ctx.strokeStyle = grad(ctx, -R, -R, R, R, "#818cf8", "#f472b6");
  ctx.beginPath();
  ctx.arc(0, 0, R + 26, 0, Math.PI * 2);
  ctx.stroke();
  ctx.rotate(-lt * 0.8);
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, Math.PI * 2);
  ctx.clip();
  if (a.avatar) ctx.drawImage(a.avatar, -R, -R, R * 2, R * 2);
  else {
    ctx.fillStyle = grad(ctx, -R, -R, R, R, "#6366f1", "#a855f7");
    ctx.fillRect(-R, -R, R * 2, R * 2);
    text(ctx, a, (a.name[0] || "?").toUpperCase(), 0, 60, 170, { weight: 800 });
  }
  ctx.restore();
  ctx.restore();
  glow(ctx, W / 2, cy, 420, "#a78bfa", 0.25 * clamp(p));

  rise(ctx, a, a.name, W / 2, 1100, 92, enter(lt, 0.35), { weight: 800, spacing: -2, maxW: W - 140 });
  rise(ctx, a, `@${a.login}`, W / 2, 1170, 42, enter(lt, 0.5), { weight: 500, color: "rgba(255,255,255,0.6)" });
  const line = plan.recap.complete ? `This was your ${plan.recap.year}.` : `This is your ${plan.recap.year} so far.`;
  rise(ctx, a, line, W / 2, 1330, 54, enter(lt, plan.beat * 2), { weight: 600, color: "rgba(255,255,255,0.9)" });
};

const contributions: Draw = (ctx, plan, a, s, lt) => {
  const c = plan.recap.contributions!;
  rise(ctx, a, "YOU MADE", W / 2, 390, 40, enter(lt, 0.1), { weight: 600, spacing: 12, color: "rgba(255,255,255,0.65)" });
  const n = counted(s, lt, c.total);
  const pop = 1 + 0.06 * Math.exp(-Math.max(0, lt - (s.countAt! + COUNT_LEN)) * 6) * (lt > s.countAt! + COUNT_LEN ? 1 : 0);
  ctx.save();
  ctx.translate(W / 2, 640);
  ctx.scale(pop, pop);
  text(ctx, a, comma(n), 0, 0, 250, { weight: 800, spacing: -8, color: grad(ctx, -300, -200, 300, 0, "#fff", "#a5b4fc"), alpha: enter(lt, 0.2), maxW: W - 120 });
  ctx.restore();
  rise(ctx, a, "contributions", W / 2, 740, 64, enter(lt, 0.35), { weight: 600, color: "rgba(255,255,255,0.85)" });

  // What they were made of.
  const chips = [
    ["commits", c.commits], ["pull requests", c.prs], ["reviews", c.reviews], ["issues", c.issues],
  ].filter(([, v]) => (v as number) > 0) as [string, number][];
  font(ctx, a, 34, 600);
  const widths = chips.map(([l, v]) => ctx.measureText(`${comma(v)} ${l}`).width + 60);
  let x = W / 2 - (widths.reduce((m, w) => m + w, 0) + 16 * (chips.length - 1)) / 2;
  chips.forEach(([l, v], j) => {
    const p = enter(lt, s.countAt! + COUNT_LEN * 0.6 + j * 0.12, 0.4);
    glass(ctx, x, 820 + (1 - p) * 30, widths[j], 74, p);
    text(ctx, a, `${comma(v)} ${l}`, x + widths[j] / 2, 870 + (1 - p) * 30, 34, { weight: 600, alpha: p });
    x += widths[j] + 16;
  });

  // Month by month.
  const top = 1060;
  const bottom = 1560;
  const max = Math.max(1, ...c.monthly);
  const bw = 58;
  const gap = (W - 120 - bw * 12) / 11;
  c.monthly.forEach((v, m) => {
    const p = outBack((lt - plan.beat * 2 - m * 0.06) / 0.5);
    const h = Math.max(8, ((bottom - top) * v) / max) * clamp(p, 0, 1.1);
    const bx = 60 + m * (bw + gap);
    const best = m === c.best_month;
    ctx.fillStyle = best ? grad(ctx, 0, bottom - h, 0, bottom, "#f0abfc", "#6366f1") : "rgba(165,180,252,0.35)";
    rrect(ctx, bx, bottom - h, bw, h, 14);
    ctx.fill();
    text(ctx, a, MONTHS[m][0], bx + bw / 2, bottom + 54, 30, { weight: 600, color: best ? "#fff" : "rgba(255,255,255,0.45)", alpha: clamp(p) });
    if (best) {
      const q = enter(lt, plan.beat * 2 + 0.9);
      text(ctx, a, comma(v), bx + bw / 2, bottom - h - 22, 32, { weight: 700, alpha: q });
    }
  });
  if (c.best_month !== null)
    rise(ctx, a, `${MONTHS_LONG[c.best_month]} was your biggest month.`, W / 2, 1740, 42, enter(lt, plan.beat * 3.2), { weight: 500, color: "rgba(255,255,255,0.7)" });
};

const LEVELS = ["rgba(255,255,255,0.07)", "#312e81", "#4338ca", "#6366f1", "#c7d2fe"];

const calendar: Draw = (ctx, plan, a, s, lt) => {
  const c = plan.recap.contributions!;
  const year = plan.recap.year;
  rise(ctx, a, comma(counted(s, lt, c.active_days)), W / 2, 470, 210, enter(lt, 0.15), { weight: 800, spacing: -6, color: grad(ctx, 300, 300, 800, 480, "#fff", "#86efac") });
  rise(ctx, a, `active days out of ${c.days}`, W / 2, 560, 48, enter(lt, 0.3), { weight: 600, color: "rgba(255,255,255,0.8)" });

  // A year of tiny months, filling in day by day.
  const cols = 3;
  const cell = 34;
  const g = 6;
  const mw = cell * 7 + g * 6;
  const mh = cell * 6 + g * 5 + 50;
  const gx = (W - cols * mw) / (cols + 1);
  const top = 650;
  const fillP = clamp((lt - s.countAt!) / (COUNT_LEN * 1.4));
  const total = c.calendar.levels.length;
  const shownDays = fillP * total;
  for (let m = 0; m < 12; m++) {
    const mx = gx + (m % cols) * (mw + gx);
    const my = top + Math.floor(m / cols) * (mh + 24);
    const p = enter(lt, 0.2 + m * 0.03, 0.4);
    text(ctx, a, MONTHS[m], mx, my + 30, 28, { align: "left", weight: 600, color: "rgba(255,255,255,0.55)", alpha: p });
    const first = new Date(Date.UTC(year, m, 1));
    const doy0 = Math.round((first.getTime() - Date.UTC(year, 0, 1)) / 864e5);
    const daysIn = new Date(Date.UTC(year, m + 1, 0)).getUTCDate();
    for (let d = 0; d < daysIn; d++) {
      const doy = doy0 + d;
      const wd = (first.getUTCDay() + d) % 7;
      const row = Math.floor((first.getUTCDay() + d) / 7);
      const x = mx + wd * (cell + g);
      const y = my + 48 + row * (cell + g);
      const lv = doy < total ? c.calendar.levels[doy] : -1;
      const lit = doy < shownDays;
      ctx.globalAlpha = p * (lv < 0 ? 0.35 : 1);
      ctx.fillStyle = lit && lv > 0 ? LEVELS[lv] : LEVELS[0];
      rrect(ctx, x, y, cell, cell, 8);
      ctx.fill();
      // The leading edge sparkles.
      if (lit && lv > 0 && shownDays - doy < 6) {
        ctx.globalAlpha = (1 - (shownDays - doy) / 6) * 0.9;
        ctx.fillStyle = "#fff";
        ctx.fill();
      }
    }
  }
  ctx.globalAlpha = 1;
  if (c.longest_streak > 0) {
    const p = enter(lt, s.countAt! + COUNT_LEN * 1.4);
    glass(ctx, 120, 1680 + (1 - p) * 30, W - 240, 120, p);
    text(ctx, a, `Longest streak: ${c.longest_streak} day${c.longest_streak === 1 ? "" : "s"}`, W / 2, 1755 + (1 - p) * 30, 44, { weight: 700, alpha: p });
  }
};

const rhythm: Draw = (ctx, plan, a, s, lt) => {
  const c = plan.recap.contributions!;
  const busy = c.busiest_weekday!;
  rise(ctx, a, "YOUR RHYTHM", W / 2, 420, 40, enter(lt, 0.1), { weight: 600, spacing: 12, color: "rgba(255,255,255,0.65)" });
  rise(ctx, a, `You came alive on`, W / 2, 540, 62, enter(lt, 0.2), { weight: 600 });
  rise(ctx, a, `${WEEKDAYS[busy]}s`, W / 2, 680, 140, enter(lt, 0.35), { weight: 800, spacing: -4, color: grad(ctx, 200, 560, 880, 700, "#f0abfc", "#fb7185") });
  const max = Math.max(0.01, ...c.weekday_avg);
  const order = [1, 2, 3, 4, 5, 6, 0];
  order.forEach((d, j) => {
    const y = 820 + j * 130;
    const p = enter(lt, plan.beat * 1 + j * 0.08, 0.6);
    const w = ((W - 440) * c.weekday_avg[d]) / max;
    const hot = d === busy;
    text(ctx, a, WEEKDAYS[d].slice(0, 3), 100, y + 58, 40, { align: "left", weight: 600, color: hot ? "#fff" : "rgba(255,255,255,0.55)", alpha: p });
    rrect(ctx, 220, y + 14, Math.max(16, w * p), 64, 32);
    ctx.fillStyle = hot ? grad(ctx, 220, 0, 220 + w, 0, "#f472b6", "#c084fc") : "rgba(255,255,255,0.16)";
    ctx.fill();
    if (hot) glow(ctx, 220 + w * p, y + 46, 120, "#f472b6", 0.5 * p);
    text(ctx, a, c.weekday_avg[d].toFixed(1), W - 100, y + 60, 34, { align: "right", weight: 600, color: "rgba(255,255,255,0.7)", alpha: enter(lt, plan.beat * 2 + j * 0.05) });
  });
  rise(ctx, a, "contributions per day, on average", W / 2, 1780, 34, enter(lt, plan.beat * 3), { weight: 500, color: "rgba(255,255,255,0.5)" });
};

const reach: Draw = (ctx, plan, a, s, lt) => {
  const r = plan.recap.reach!;
  rise(ctx, a, "PEOPLE CAME TO SEE YOUR WORK", W / 2, 380, 38, enter(lt, 0.1), { weight: 600, spacing: 8, color: "rgba(255,255,255,0.65)" });
  ctx.save();
  text(ctx, a, comma(counted(s, lt, r.views)), W / 2, 610, 220, { weight: 800, spacing: -8, alpha: enter(lt, 0.2), maxW: W - 100, color: grad(ctx, 200, 420, 900, 620, "#fff", "#7dd3fc") });
  ctx.restore();
  rise(ctx, a, "repository views", W / 2, 700, 56, enter(lt, 0.35), { weight: 600 });

  const tiles: [string, number][] = [["visitors", r.visitors], ["clones", r.clones]];
  tiles.forEach(([l, v], j) => {
    const p = enter(lt, s.countAt! + COUNT_LEN * 0.7 + j * 0.15);
    const x = 100 + j * ((W - 220) / 2 + 20);
    const w = (W - 220) / 2;
    glass(ctx, x, 780 + (1 - p) * 30, w, 170, p);
    text(ctx, a, compact(Math.round(v * outCubic((lt - s.countAt!) / COUNT_LEN))), x + w / 2, 870 + (1 - p) * 30, 72, { weight: 800, alpha: p });
    text(ctx, a, l, x + w / 2, 925 + (1 - p) * 30, 32, { weight: 500, color: "rgba(255,255,255,0.6)", alpha: p });
  });

  // Monthly views drawn as a line.
  const vals = r.monthly.map((v) => v ?? 0);
  const max = Math.max(1, ...vals);
  const top = 1060;
  const bottom = 1370;
  const p = clamp((lt - plan.beat * 3) / (plan.bar * 0.8));
  const pts = vals.map((v, m) => [100 + (m * (W - 200)) / 11, bottom - ((bottom - top) * v) / max] as const);
  const firstIdx = r.monthly.findIndex((v) => v !== null);
  if (firstIdx >= 0 && p > 0) {
    const used = pts.slice(firstIdx);
    const upto = 1 + p * (used.length - 1);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, used[0][0] + ((W - 200) / 11) * (upto - 1) + 2, H);
    ctx.clip();
    ctx.beginPath();
    ctx.moveTo(used[0][0], bottom);
    used.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.lineTo(used[used.length - 1][0], bottom);
    ctx.closePath();
    ctx.fillStyle = grad(ctx, 0, top, 0, bottom, "rgba(56,189,248,0.45)", "rgba(56,189,248,0)");
    ctx.fill();
    ctx.beginPath();
    used.forEach(([x, y], j) => (j ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.strokeStyle = "#7dd3fc";
    ctx.lineWidth = 7;
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.restore();
  }
  MONTHS.forEach((m, j) => text(ctx, a, m[0], pts[j][0], bottom + 50, 28, { weight: 600, color: "rgba(255,255,255,0.45)", alpha: enter(lt, plan.beat * 3) }));

  // What GitHub forgets.
  const q = enter(lt, plan.bar * 2 + plan.beat);
  glass(ctx, 80, 1500 + (1 - q) * 30, W - 160, 150, q);
  text(ctx, a, "GitHub keeps traffic for only 14 days.", W / 2, 1562 + (1 - q) * 30, 36, { weight: 600, alpha: q, maxW: W - 220 });
  text(ctx, a, `GitPulse kept all ${comma(r.recorded_days)} of yours.`, W / 2, 1616 + (1 - q) * 30, 36, { weight: 700, alpha: q, color: "#7dd3fc", maxW: W - 220 });
  const top1 = r.top_repos[0];
  if (top1)
    rise(ctx, a, `Most visited: ${top1.name}`, W / 2, 1760, 38, enter(lt, plan.bar * 2 + plan.beat * 2.5), { weight: 600, color: "rgba(255,255,255,0.75)", maxW: W - 160 });
};

const stars: Draw = (ctx, plan, a, s, lt) => {
  const st = plan.recap.stars!;
  // A big star that spins in, with smaller ones bursting out on each chime.
  const p = outBack(lt / 0.8);
  ctx.save();
  ctx.translate(W / 2, 560);
  ctx.rotate((1 - clamp(p)) * -1.2 + Math.sin(lt * 1.5) * 0.04);
  ctx.scale(clamp(p, 0, 1.2), clamp(p, 0, 1.2));
  glow(ctx, 0, 0, 380, "#fbbf24", 0.45);
  star(ctx, 0, 0, 200);
  ctx.fillStyle = grad(ctx, -200, -200, 200, 200, "#fde68a", "#f59e0b");
  ctx.fill();
  ctx.restore();
  for (let j = 0; j < 6; j++) {
    const at = plan.beat * (2 + j * 0.5);
    const q = clamp((lt - at) / 1.2);
    if (q <= 0) continue;
    for (let n = 0; n < 5; n++) {
      const ang = rand[j * 5 + n] * Math.PI * 2;
      const dist = 200 + outCubic(q) * (220 + rand[j * 5 + n + 40] * 200);
      ctx.globalAlpha = 1 - q;
      star(ctx, W / 2 + Math.cos(ang) * dist, 560 + Math.sin(ang) * dist, 22 + rand[n + j] * 16, q * 3);
      ctx.fillStyle = "#fde68a";
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
  rise(ctx, a, `+${comma(counted(s, lt, st.gained))}`, W / 2, 1000, 200, enter(lt, 0.25), { weight: 800, spacing: -6, color: grad(ctx, 300, 850, 800, 1000, "#fff", "#fcd34d") });
  rise(ctx, a, "new stars", W / 2, 1090, 56, enter(lt, 0.4), { weight: 600 });
  st.top_repos.slice(0, 3).forEach((rep, j) => {
    const q = enter(lt, plan.beat * 3 + j * 0.15);
    const y = 1200 + j * 150;
    glass(ctx, 100, y + (1 - q) * 30, W - 200, 124, q);
    text(ctx, a, rep.name, 150, y + 78 + (1 - q) * 30, 40, { align: "left", weight: 600, alpha: q, maxW: W - 500, minScale: 1 });
    text(ctx, a, `+${comma(rep.gained)} ★`, W - 150, y + 78 + (1 - q) * 30, 42, { align: "right", weight: 800, alpha: q, color: "#fcd34d" });
  });
};

const audience: Draw = (ctx, plan, a, s, lt) => {
  const au = plan.recap.audience!;
  rise(ctx, a, "YOUR PEOPLE", W / 2, 420, 40, enter(lt, 0.1), { weight: 600, spacing: 12, color: "rgba(255,255,255,0.65)" });
  rise(ctx, a, `+${comma(counted(s, lt, au.gained))}`, W / 2, 690, 230, enter(lt, 0.2), { weight: 800, spacing: -8, color: grad(ctx, 300, 500, 800, 690, "#fff", "#f9a8d4") });
  rise(ctx, a, "new followers", W / 2, 790, 60, enter(lt, 0.35), { weight: 600 });

  // A ring of little people orbiting.
  const n = Math.min(24, Math.max(6, Math.round(au.gained / 20)));
  for (let j = 0; j < n; j++) {
    const q = enter(lt, s.countAt! + j * 0.04, 0.5);
    const ang = (j / n) * Math.PI * 2 + lt * 0.25;
    const x = W / 2 + Math.cos(ang) * 400;
    const y = 610 + Math.sin(ang) * 330;
    ctx.globalAlpha = q * 0.85;
    ctx.fillStyle = j % 3 ? "#f9a8d4" : "#c4b5fd";
    ctx.beginPath();
    ctx.arc(x, y - 12, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y + 22, 20, Math.PI, 0);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  const rows: [string, string, string][] = [
    ["Followers now", comma(au.followers), "#fff"],
    ["Net growth", `${au.net >= 0 ? "+" : "−"}${comma(Math.abs(au.net))}`, au.net >= 0 ? "#86efac" : "#fda4af"],
  ];
  if (au.lost > 0) rows.push(["Unfollowed", `−${comma(au.lost)}`, "rgba(255,255,255,0.6)"]);
  if (au.profile_views) rows.push(["Profile views", comma(au.profile_views), "#c4b5fd"]);
  rows.forEach(([l, v, col], j) => {
    const q = enter(lt, plan.beat * 3 + j * 0.15);
    const y = 1020 + j * 150;
    glass(ctx, 100, y + (1 - q) * 30, W - 200, 124, q);
    text(ctx, a, l, 150, y + 78 + (1 - q) * 30, 40, { align: "left", weight: 500, alpha: q, color: "rgba(255,255,255,0.75)" });
    text(ctx, a, v, W - 150, y + 80 + (1 - q) * 30, 50, { align: "right", weight: 800, alpha: q, color: col });
  });
};

const languages: Draw = (ctx, plan, a, s, lt) => {
  const langs = plan.recap.repositories.languages.slice(0, 5);
  const top = langs[0];
  rise(ctx, a, "MOSTLY WRITTEN IN", W / 2, 470, 40, enter(lt, 0.1), { weight: 600, spacing: 12, color: "rgba(255,255,255,0.65)" });
  rise(ctx, a, top.name, W / 2, 640, 170, enter(lt, 0.2), { weight: 800, spacing: -4, color: grad(ctx, 200, 500, 880, 660, "#fff", languageColor(top.name)), maxW: W - 120 });
  // One bar, split by language, sweeping in.
  const p = outCubic((lt - plan.beat) / 0.9);
  let x = 100;
  const bw = W - 200;
  ctx.save();
  rrect(ctx, 100, 780, bw * p, 70, 35);
  ctx.clip();
  const sum = langs.reduce((m, l) => m + l.share, 0) || 1;
  langs.forEach((l) => {
    const w = (bw * l.share) / sum;
    ctx.fillStyle = languageColor(l.name);
    ctx.fillRect(x, 780, w + 1, 70);
    x += w;
  });
  ctx.restore();
  langs.forEach((l, j) => {
    const q = enter(lt, plan.beat * 1.5 + j * 0.1);
    const y = 960 + j * 120;
    ctx.globalAlpha = q;
    ctx.fillStyle = languageColor(l.name);
    ctx.beginPath();
    ctx.arc(150, y + 30 - (1 - q) * -30, 18, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    text(ctx, a, l.name, 200, y + 44 + (1 - q) * 30, 46, { align: "left", weight: 600, alpha: q });
    text(ctx, a, `${Math.round(l.share * 100)}%`, W - 132, y + 44 + (1 - q) * 30, 46, { align: "right", weight: 700, alpha: q, color: "rgba(255,255,255,0.7)" });
  });
  const created = plan.recap.repositories.created;
  if (created)
    rise(ctx, a, `and ${created} new repositor${created === 1 ? "y" : "ies"} started`, W / 2, 1640, 42, enter(lt, plan.beat * 3), { weight: 500, color: "rgba(255,255,255,0.7)" });
};

const build: Draw = (ctx, plan, a, s, lt) => {
  const p = lt / s.dur;
  // Rings closing in, faster and brighter towards the drop.
  for (let j = 0; j < 7; j++) {
    const phase = (p * 2.2 + j / 7) % 1;
    const r = lerp(900, 40, inCubic(phase));
    ctx.globalAlpha = Math.sin(phase * Math.PI) * (0.25 + p * 0.5);
    ctx.strokeStyle = j % 2 ? "#a78bfa" : "#f0abfc";
    ctx.lineWidth = 3 + p * 6;
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  glow(ctx, W / 2, H / 2, 300 + p * 500, "#e9d5ff", inCubic(p) * 0.9);
  const shake = inCubic(p) * 10;
  ctx.save();
  ctx.translate(Math.sin(lt * 90) * shake, Math.cos(lt * 70) * shake);
  rise(ctx, a, "Every year has a pattern.", W / 2, H / 2 - 60, 56, enter(lt, 0.05, 0.4), { weight: 600, color: "rgba(255,255,255,0.8)" });
  rise(ctx, a, "Yours is…", W / 2, H / 2 + 60, 80, enter(lt, plan.beat * 2, 0.4), { weight: 800 });
  ctx.restore();
};

const archetype: Draw = (ctx, plan, a, s, lt) => {
  const arch = ARCHETYPES[plan.recap.archetype.key];
  // Light rays turning behind the title.
  ctx.save();
  ctx.translate(W / 2, 760);
  ctx.rotate(lt * 0.15);
  for (let j = 0; j < 16; j++) {
    ctx.rotate((Math.PI * 2) / 16);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-60, -1400);
    ctx.lineTo(60, -1400);
    ctx.closePath();
    ctx.fillStyle = j % 2 ? hexAlpha(arch.from, 0.12) : hexAlpha(arch.to, 0.08);
    ctx.fill();
  }
  ctx.restore();
  glow(ctx, W / 2, 760, 600, arch.from, 0.6);

  // Confetti falling.
  for (let j = 0; j < 60; j++) {
    const q = lt - rand[j + 100] * 0.4;
    if (q < 0) continue;
    const x = rand[j + 200] * W + Math.sin(q * 2 + j) * 40;
    const y = -40 + q * (300 + rand[j + 300] * 400) + (rand[j + 400] - 0.5) * 200;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(q * (2 + rand[j] * 4));
    ctx.fillStyle = [arch.from, arch.to, "#fff"][j % 3];
    ctx.globalAlpha = 0.85;
    ctx.fillRect(-9, -5, 18, 10);
    ctx.restore();
  }

  const name = arch.title.replace(/^The /, "");
  const p = outBack(lt / 0.6);
  rise(ctx, a, "YOU'RE", W / 2, 560, 46, enter(lt, 0.15), { weight: 600, spacing: 14, color: "rgba(255,255,255,0.8)" });
  ctx.save();
  ctx.translate(W / 2, 760);
  ctx.scale(lerp(0.6, 1, clamp(p, 0, 1.1)), lerp(0.6, 1, clamp(p, 0, 1.1)));
  text(ctx, a, "The", 0, -60, 70, { weight: 600, alpha: clamp(p) });
  text(ctx, a, name, 0, 90, 150, { weight: 800, spacing: -4, alpha: clamp(p), maxW: W - 100, color: grad(ctx, -400, 0, 400, 100, "#fff", hexAlpha(arch.from, 1)) });
  ctx.restore();
  rise(ctx, a, arch.tagline, W / 2, 1000, 48, enter(lt, plan.beat * 2), { weight: 600, maxW: W - 140 });
  // Why, wrapped over a few lines.
  const q = enter(lt, plan.beat * 4);
  glass(ctx, 90, 1130 + (1 - q) * 30, W - 180, 300, q);
  font(ctx, a, 40, 500);
  const words = plan.recap.archetype.reason.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const tryLine = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(tryLine).width > W - 300 && cur) {
      lines.push(cur);
      cur = w;
    } else cur = tryLine;
  }
  if (cur) lines.push(cur);
  lines.slice(0, 4).forEach((l, j) =>
    text(ctx, a, l, W / 2, 1130 + 300 / 2 - (Math.min(4, lines.length) - 1) * 28 + j * 56 + 14 + (1 - q) * 30, 40, { weight: 500, alpha: q, color: "rgba(255,255,255,0.9)" }),
  );
};

const outro: Draw = (ctx, plan, a, s, lt) => {
  const arch = ARCHETYPES[plan.recap.archetype.key];
  const stats = cardStats(plan.recap).slice(0, 4);
  rise(ctx, a, `That was ${plan.recap.year}.`, W / 2, 400, 80, enter(lt, 0.1), { weight: 800, spacing: -2 });
  rise(ctx, a, arch.title, W / 2, 480, 46, enter(lt, 0.25), { weight: 600, color: hexAlpha(arch.from, 1) });
  stats.forEach((st, j) => {
    const q = enter(lt, 0.4 + j * 0.12);
    const col = j % 2;
    const row = Math.floor(j / 2);
    const w = (W - 240) / 2;
    const x = 100 + col * (w + 40);
    const y = 600 + row * 290;
    glass(ctx, x, y + (1 - q) * 40, w, 250, q);
    text(ctx, a, st.value, x + w / 2, y + 140 + (1 - q) * 40, 84, { weight: 800, alpha: q, maxW: w - 40 });
    text(ctx, a, st.label, x + w / 2, y + 200 + (1 - q) * 40, 34, { weight: 500, alpha: q, color: "rgba(255,255,255,0.6)" });
  });
  const q = enter(lt, plan.beat * 4);
  // GitPulse, once, at the end: the mark and the name as one centred lockup.
  font(ctx, a, 76, 800, -1);
  const word = ctx.measureText("GitPulse").width;
  const mark = 92;
  const lx = W / 2 - (mark + 28 + word) / 2;
  ctx.save();
  ctx.globalAlpha = q;
  logo(ctx, lx + mark / 2, 1270 + (1 - q) * 30, mark);
  ctx.restore();
  text(ctx, a, "GitPulse", lx + mark + 28, 1297 + (1 - q) * 30, 76, { align: "left", weight: 800, spacing: -1, alpha: q });
  text(ctx, a, "Make your own Year in Pulse", W / 2, 1410 + (1 - q) * 30, 40, { weight: 500, alpha: q, color: "rgba(255,255,255,0.7)" });
  rrect(ctx, W / 2 - 360, 1460 + (1 - q) * 30, 720, 100, 50);
  ctx.globalAlpha = q;
  ctx.fillStyle = grad(ctx, W / 2 - 360, 0, W / 2 + 360, 0, "#6366f1", "#a855f7");
  ctx.fill();
  ctx.globalAlpha = 1;
  text(ctx, a, a.site, W / 2, 1524 + (1 - q) * 30, 38, { weight: 600, alpha: q, maxW: 660 });
  rise(ctx, a, `@${a.login}`, W / 2, 1720, 38, enter(lt, plan.beat * 5), { weight: 500, color: "rgba(255,255,255,0.55)" });
};

const SCENES: Record<Scene["key"], Draw> = {
  open, intro, contributions, calendar, rhythm, reach, stars, audience, languages, build, archetype, outro,
};
