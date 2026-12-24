/**
 * The rank card's pictures. One drawing for the page, the PNG, the video and the
 * link preview: `draw` paints any style, colour and size at any moment `t`.
 * After SETTLED seconds everything has arrived; that moment is the still picture.
 *
 * The metal and the smoke are rendered pictures (public/rank-art), kept in grey:
 * `tint` gives them a colour, so one file serves every colour.
 */

export type Ctx = CanvasRenderingContext2D;
export type Pic = CanvasImageSource;
export type Style = "number" | "coin";
export type Size = "wide" | "square" | "story";

export interface Art {
  login: string;
  /** "Top" or "Since". */
  lead: string;
  /** "0.01%" or, without followers, "2021". */
  big: string;
  /** Over the number card's number, which ends the sentence. */
  over: string;
  /** Under the coin card's words. */
  under: string;
  /** The row of figures. The first ones are ranks, in colour. */
  stats: { value: string; label: string; rank?: boolean }[];
  avatar: Pic | null;
}

/** Pictures already in the card's colour. A missing one is drawn without. */
export interface Pics {
  number?: Pic | null;
  smoke?: Pic | null;
  coin?: Pic | null;
}

export interface Colors {
  /** From shadow to highlight, evenly spaced. The first is the background. */
  metal: string[];
  /** Ranks and the coin card's words. */
  pop: string;
}

export const COLORS = {
  copper: { metal: ["#0a0909", "#4c1a06", "#b95f27", "#f4b081", "#ffeadb"], pop: "#ff9a57" },
  gold: { metal: ["#0a0906", "#3f2703", "#9a6a12", "#e8bd58", "#fff4d2"], pop: "#f8c652" },
  silver: { metal: ["#08090b", "#1f2730", "#5f6d7c", "#b9c4cf", "#ffffff"], pop: "#dbe5ef" },
  green: { metal: ["#060a08", "#04331d", "#0f8045", "#5cdc8f", "#e2ffec"], pop: "#4fe08a" },
  blue: { metal: ["#06080d", "#07235a", "#1f5fd0", "#7db4ff", "#e8f3ff"], pop: "#6eacff" },
  violet: { metal: ["#09070d", "#2c1160", "#6f3bd1", "#b896ff", "#f3ecff"], pop: "#b08cff" },
  rose: { metal: ["#0c0709", "#560d2a", "#c23461", "#ff93ae", "#ffeaf0"], pop: "#ff80a2" },
} satisfies Record<string, Colors>;
export type ColorName = keyof typeof COLORS;

export const SIZES: Record<Size, { w: number; h: number }> = {
  wide: { w: 1600, h: 900 },
  square: { w: 1200, h: 1200 },
  story: { w: 1080, h: 1920 },
};

export const DURATION = 6;
export const SETTLED = 5;
/** One name for each weight: a server picks the wrong one from a shared name. */
export const TEXT = { 500: "RankText", 600: "RankTextBold" } as const;

const INK = "#f5f2ef";
const QUIET = "#b3aba5";

const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
/** 0 to 1 from `at`, over `d` seconds, fast then settling. */
const ease = (t: number, at: number, d: number) => 1 - Math.pow(1 - clamp((t - at) / d), 4);
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** Gives a grey picture a colour, in place: its shades become `metal`'s. */
export function tint(px: Uint8ClampedArray, color: ColorName) {
  const stops = COLORS[color].metal.map(rgb);
  const table = Array.from({ length: 256 }, (_, v) => {
    const at = (v / 255) * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(at));
    return stops[i].map((a, ch) => Math.round(a + (stops[i + 1][ch] - a) * (at - i)));
  });
  for (let i = 0; i < px.length; i += 4) [px[i], px[i + 1], px[i + 2]] = table[px[i]];
}

type Weight = 500 | 600;
const font = (c: Ctx, px: number, weight: Weight = 500) => void (c.font = `${px}px ${TEXT[weight]}`);

/** Running text, shrunk to fit `max`. Returns how wide it came out. */
function line(c: Ctx, s: string, x: number, y: number, px: number, color: string, max: number, o: { align?: CanvasTextAlign; weight?: Weight; tight?: number } = {}) {
  c.letterSpacing = "0px";
  font(c, px, o.weight);
  const spacing = -(o.tight ?? 0.015);
  const w = c.measureText(s).width + spacing * px * s.length;
  const k = Math.min(1, max / w);
  font(c, px * k, o.weight);
  c.letterSpacing = `${spacing * px * k}px`;
  c.fillStyle = color;
  c.textAlign = "left";
  c.textBaseline = "alphabetic";
  c.fillText(s, x - (o.align === "center" ? (w * k) / 2 : o.align === "right" ? w * k : 0), y);
  c.letterSpacing = "0px";
  return w * k;
}

function face(c: Ctx, a: Art, x: number, y: number, r: number, k: Colors) {
  c.save();
  c.beginPath();
  c.arc(x, y, r, 0, 7);
  c.clip();
  if (a.avatar) {
    c.imageSmoothingQuality = "high";
    c.drawImage(a.avatar, x - r, y - r, 2 * r, 2 * r);
  } else {
    c.fillStyle = k.metal[1];
    c.fillRect(x - r, y - r, 2 * r, 2 * r);
    line(c, a.login[0].toUpperCase(), x, y + r * 0.36, r, k.pop, r * 2, { align: "center" });
  }
  c.restore();
}

/** GitPulse's name, ending at `x`. Returns where it starts. */
function brand(c: Ctx, x: number, y: number, px: number, k: Colors) {
  const w = line(c, "GitPulse", x, y, px, INK, 1e4, { align: "right", weight: 600 });
  const s = px * 1.12, left = x - w - s * 1.3;
  c.save();
  c.translate(left, y - px * 0.92);
  c.scale(s / 24, s / 24);
  c.strokeStyle = k.pop;
  c.lineWidth = 2.6;
  c.lineCap = c.lineJoin = "round";
  c.beginPath();
  c.moveTo(3, 12);
  for (const [px2, py] of [[7.4, 12], [9.8, 5], [14.2, 19], [16.7, 12], [21, 12]]) c.lineTo(px2, py);
  c.stroke();
  c.restore();
  return left;
}

/** Darkens from `y0` to `y1`. `rest` keeps the last shade on to the bottom, in the
 *  same fill: two fills would leave a line where they meet. */
function fade(c: Ctx, W: number, y0: number, y1: number, from: string, to: string, rest = false) {
  const g = c.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(0, from);
  g.addColorStop(1, to);
  c.fillStyle = g;
  c.fillRect(0, y0, W + 2, rest ? 3000 : y1 - y0);
}

/** Sparks drifting up. Always in the same places, so a still is always the same. */
function sparks(c: Ctx, W: number, H: number, t: number, k: Colors) {
  c.save();
  c.globalCompositeOperation = "lighter";
  c.fillStyle = k.pop;
  const u = Math.min(W, H) / 900;
  for (let i = 0; i < 34; i++) {
    const a = (i * 0.6180339) % 1, b = (i * 0.7548777) % 1, d = (i * 0.5698403) % 1;
    const life = (b + t * (0.03 + 0.05 * d)) % 1;
    const x = (a + 0.012 * Math.sin(t * 0.9 + i)) * W, y = H * (0.86 - 0.74 * life);
    c.globalAlpha = Math.sin(life * Math.PI) * (0.18 + 0.5 * d);
    c.beginPath();
    c.arc(x, y, (0.8 + 1.7 * d) * u, 0, 7);
    c.fill();
  }
  c.restore();
}

/** Figures as they count up: "#4,781" on its way from "#0". */
function counting(value: string, p: number) {
  if (p >= 1) return value;
  return value.replace(/[\d,]+/, (n) => Math.round(Number(n.replace(/,/g, "")) * p).toLocaleString("en-US"));
}

/** One row of figures between `m` and `W - m`. */
function row(c: Ctx, list: Art["stats"], W: number, m: number, y: number, px: number, t: number, k: Colors) {
  if (!list.length) return;
  const small = px * 0.5;
  // No column may take more than its share: a long country's name shrinks instead.
  const most = (W - 2 * m) / list.length - (list.length > 1 ? px * 0.35 : 0);
  const widths = list.map((s) => {
    font(c, px);
    const v = c.measureText(s.value).width * 0.97;
    font(c, small);
    return Math.min(most, Math.max(v, c.measureText(s.label).width));
  });
  const used = widths.reduce((a, b) => a + b, 0);
  const gap = list.length > 1 ? Math.min((W - 2 * m - used) / (list.length - 1), px * 5) : 0;
  let x = (W - used - gap * (list.length - 1)) / 2;
  list.forEach((s, i) => {
    const on = ease(t, 0.7 + i * 0.09, 0.7);
    c.save();
    c.globalAlpha = on;
    const up = (1 - on) * px * 0.5;
    line(c, counting(s.value, ease(t, 0.7 + i * 0.09, 1.5)), x, y + up, px, s.rank ? k.pop : INK, widths[i] + 1, { tight: 0.03 });
    line(c, s.label, x, y + up + small * 1.55, small, QUIET, widths[i] + 1, { tight: 0 });
    c.restore();
    x += widths[i] + gap;
  });
}

/** Everything but the picture: who, GitPulse, and the figures. */
function words(c: Ctx, a: Art, k: Colors, W: number, H: number, size: Size, t: number) {
  if (size === "wide") {
    const m = 64;
    const left = brand(c, W - m, 94, 30, k);
    face(c, a, m + 31, 83, 31, k);
    line(c, `@${a.login}`, m + 80, 94, 30, INK, left - m - 130);
    return row(c, a.stats, W, m, 812, 46, t, k);
  }
  const ranks = a.stats.filter((s) => s.rank), rest = a.stats.filter((s) => !s.rank);
  const rows = [ranks, rest].filter((r) => r.length);
  if (size === "square") {
    const m = 72;
    const left = brand(c, W - m, 108, 34, k);
    face(c, a, m + 36, 96, 36, k);
    line(c, `@${a.login}`, m + 92, 108, 34, INK, left - m - 140);
    rows.forEach((r, i) => row(c, r, W, m, 1106 - (rows.length - 1 - i) * 136, 54, t, k));
    return;
  }
  const m = 84;
  face(c, a, W / 2, 330, 96, k);
  line(c, `@${a.login}`, W / 2, 494, 44, INK, W - 2 * m, { align: "center" });
  rows.forEach((r, i) => row(c, r, W, m, 1450 + i * 164, 64, t, k));
  c.save();
  c.globalAlpha = 1;
  line(c, "gitpulse.hemakalyan.dev/rank", m, 1780, 30, QUIET, 560, { tight: 0 });
  brand(c, W - m, 1780, 34, k);
  c.restore();
}

/** Draws `pic` again, only where a slanted band of light is passing over it. */
let spare: { canvas: HTMLCanvasElement; ctx: Ctx } | null = null;
function gleam(c: Ctx, pic: Pic, x: number, y: number, w: number, h: number, t: number) {
  const p = (t - 1.5) / 1.7;
  if (p <= 0 || p >= 1 || typeof document === "undefined") return;
  if (!spare) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    spare = { canvas, ctx };
  }
  const W = 960, H = Math.round((W * h) / w);
  const { canvas, ctx } = spare;
  canvas.width = W;
  canvas.height = H;
  const at = (p * 1.5 - 0.25) * W;
  const g = ctx.createLinearGradient(at - 120, 0, at + 120, 60);
  g.addColorStop(0, "#fff0");
  g.addColorStop(0.5, "#fff");
  g.addColorStop(1, "#fff0");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = "source-in";
  ctx.drawImage(pic, 0, 0, W, H);
  c.save();
  c.globalCompositeOperation = "lighter";
  c.globalAlpha = 0.45 * Math.sin(p * Math.PI);
  c.drawImage(canvas, x, y, w, h);
  c.restore();
}

/** 1. The number itself, in metal on black glass. The picture is 1600 by 1200. */
function number(c: Ctx, a: Art, p: Pics, k: Colors, W: number, H: number, size: Size, t: number) {
  // Where the middle of the number goes, and how large the picture is.
  const [cx, cy, s] = size === "wide" ? [800, 492, 1] : size === "square" ? [600, 560, 0.82] : [540, 900, 0.73];
  const z = s * (1 + 0.09 * (1 - ease(t, 0, 5)));
  const x = cx - 807 * z, y = cy - 640 * z, w = 1600 * z, h = 1200 * z;
  const bg = k.metal[0];
  if (p.number) {
    c.save();
    c.globalAlpha = ease(t, 0, 0.7);
    c.drawImage(p.number, x, y, w, h);
    c.restore();
    gleam(c, p.number, x, y, w, h, t);
  } else line(c, a.big, cx, cy + 150 * s, 420 * s, k.pop, W * 0.8, { align: "center", tight: 0.05 });
  if (size === "wide") {
    fade(c, W, 0, 330, `${bg}cc`, `${bg}00`);
    fade(c, W, 600, 770, `${bg}00`, `${bg}e6`, true);
  } else {
    const top = Math.max(0, y);
    if (top) c.fillStyle = bg, c.fillRect(0, 0, W, top + 1);
    fade(c, W, top, top + 260, size === "story" ? bg : `${bg}cc`, `${bg}00`);
    const from = cy + 215 * s;
    fade(c, W, from, Math.min(y + h, from + 170), `${bg}00`, bg, true);
  }
  sparks(c, W, H, t, k);
  const [oy, px] = size === "wide" ? [200, 44] : size === "square" ? [270, 48] : [650, 50];
  c.save();
  c.globalAlpha = ease(t, 0.25, 0.8);
  line(c, a.over, W / 2, oy, px, INK, W - 140, { align: "center", tight: 0.02 });
  c.restore();
  words(c, a, k, W, H, size, t);
}

/** 2. GitPulse's coin under the words, smoke behind. */
function coin(c: Ctx, a: Art, p: Pics, k: Colors, W: number, H: number, size: Size, t: number) {
  const bg = k.metal[0];
  if (p.smoke) {
    // The smoke breathes: two of it, sliding apart and back.
    const z = Math.max(W / 1600, H / 1200) * 1.12;
    const w = 1600 * z, h = 1200 * z, sway = Math.sin(t * 0.42) * 0.02 * w;
    c.save();
    c.globalAlpha = 0.72 * ease(t, 0, 1.2);
    c.drawImage(p.smoke, (W - w) / 2 + sway, (H - h) / 2, w, h);
    c.globalCompositeOperation = "lighter";
    c.globalAlpha *= 0.3;
    c.drawImage(p.smoke, (W - w) / 2 - sway * 1.6, (H - h) / 2 - sway * 0.5, w, h);
    c.restore();
  }
  const [wy, wpx, uy, upx, cy, cw] =
    size === "wide" ? [240, 164, 298, 32, 546, 740] : size === "square" ? [318, 180, 380, 36, 622, 740] : [720, 196, 796, 40, 1085, 860];
  fade(c, W, 0, uy, `${bg}b0`, `${bg}00`);
  const low = cy + cw * 0.2;
  if (p.coin) {
    const on = ease(t, 0.1, 1.1);
    const z = cw * (0.86 + 0.14 * on), bob = Math.sin(t * 1.25 + 0.3) * cw * 0.008;
    c.save();
    c.globalAlpha = on;
    // The coin sits in a square picture, a little below the middle.
    c.drawImage(p.coin, W / 2 - z / 2, cy - z * 0.53 + bob, z, z);
    c.restore();
    gleam(c, p.coin, W / 2 - z / 2, cy - z * 0.53 + bob, z, z, t);
  }
  fade(c, W, low, low + 130, `${bg}00`, `${bg}e6`, true);
  sparks(c, W, H, t, k);
  c.save();
  const on = ease(t, 0.15, 0.8);
  c.globalAlpha = on;
  line(c, `${a.lead} ${a.big}`, W / 2, wy + (1 - on) * 40, wpx, k.pop, W * 0.86, { align: "center", tight: 0.05 });
  c.globalAlpha = ease(t, 0.4, 0.8);
  line(c, a.under, W / 2, uy, upx, INK, W * 0.8, { align: "center" });
  c.restore();
  words(c, a, k, W, H, size, t);
}

/** Paints the card over a canvas of `scale` times its size. */
export function draw(c: Ctx, art: Art, pics: Pics, look: { style: Style; color: ColorName; size: Size }, t: number, scale = 1) {
  const { w, h } = SIZES[look.size];
  const k = COLORS[look.color];
  c.save();
  c.setTransform(scale, 0, 0, scale, 0, 0);
  c.globalAlpha = 1;
  c.imageSmoothingQuality = "high";
  c.fillStyle = k.metal[0];
  c.fillRect(0, 0, w + 2, h + 2);
  (look.style === "coin" ? coin : number)(c, art, pics, k, w, h, look.size, t);
  c.restore();
}
