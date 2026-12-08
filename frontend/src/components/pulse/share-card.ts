/**
 * The Year in Pulse share card: one SVG (1080×1350, the 4:5 size feeds show
 * largest), drawn from the recap. The preview on the page and the downloaded PNG
 * are the same SVG, so what people see is what they post. Built in the browser:
 * no server rendering, no image service, nothing leaves the device until the
 * person shares it themselves.
 */
import { comma } from "@/lib/format";
import type { PulseRecap } from "@/lib/types";
import { ARCHETYPES } from "./archetypes";

export const CARD_W = 1080;
export const CARD_H = 1350;
const FONT = "Inter, 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif";
const LEVELS = ["#161b22", "#1e2a5a", "#3b3fb8", "#6366f1", "#a5b4fc"];

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface CardStat {
  label: string;
  value: string;
}

/** The figures worth showing, strongest first; the card takes the first six. */
export function cardStats(r: PulseRecap): CardStat[] {
  const out: CardStat[] = [];
  const c = r.contributions;
  if (c && c.total) out.push({ label: "Contributions", value: comma(c.total) });
  if (c && c.longest_streak) out.push({ label: "Longest streak", value: `${c.longest_streak} days` });
  if (r.reach) out.push({ label: "Repository views", value: comma(r.reach.views) });
  if (r.stars && r.stars.gained > 0) out.push({ label: "Stars gained", value: `+${comma(r.stars.gained)}` });
  if (r.audience && r.audience.gained > 0) out.push({ label: "New followers", value: `+${comma(r.audience.gained)}` });
  if (c && c.active_days) out.push({ label: "Active days", value: comma(c.active_days) });
  if (r.reach && r.reach.clones) out.push({ label: "Clones", value: comma(r.reach.clones) });
  if (c && c.prs) out.push({ label: "Pull requests", value: comma(c.prs) });
  if (r.repositories.created) out.push({ label: "New repositories", value: comma(r.repositories.created) });
  if (c && c.commits) out.push({ label: "Commits", value: comma(c.commits) });
  return out.slice(0, 6);
}

export function shareCardSvg(r: PulseRecap, who: { name: string; login: string }, avatar: string | null): string {
  const a = ARCHETYPES[r.archetype.key];
  const stats = cardStats(r);
  const pad = 80;

  // Stat tiles: two columns, up to three rows.
  const tileW = (CARD_W - pad * 2 - 24) / 2;
  const tileH = 132;
  const tilesTop = 616;
  const tiles = stats
    .map((s, i) => {
      const x = pad + (i % 2) * (tileW + 24);
      const y = tilesTop + Math.floor(i / 2) * (tileH + 16);
      return `<rect x="${x}" y="${y}" width="${tileW}" height="${tileH}" rx="28" fill="#ffffff" fill-opacity="0.045" stroke="#ffffff" stroke-opacity="0.09"/>
<text x="${x + 32}" y="${y + 48}" font-size="24" font-weight="500" fill="#8b96a8">${esc(s.label)}</text>
<text x="${x + 32}" y="${y + 106}" font-size="52" font-weight="700" fill="#ffffff" letter-spacing="-1.5">${esc(s.value)}</text>`;
    })
    .join("");

  // The year's calendar, GitHub style, along the bottom.
  let calendar = "";
  const cal = r.contributions?.calendar;
  if (cal) {
    const cols = Math.ceil((cal.offset + cal.levels.length) / 7);
    const step = (CARD_W - pad * 2) / cols;
    const size = step - 3;
    const top = tilesTop + 3 * (tileH + 16) + 20;
    calendar = cal.levels
      .map((lv, i) => {
        const k = i + cal.offset;
        const x = pad + Math.floor(k / 7) * step;
        const y = top + (k % 7) * step;
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${size.toFixed(1)}" height="${size.toFixed(1)}" rx="3" fill="${LEVELS[lv]}"/>`;
      })
      .join("");
  }

  const initials = (who.name || who.login).slice(0, 1).toUpperCase();
  const avatarNode = avatar
    ? `<image href="${avatar}" x="${pad}" y="236" width="88" height="88" clip-path="url(#av)" preserveAspectRatio="xMidYMid slice"/>`
    : `<circle cx="${pad + 44}" cy="280" r="44" fill="url(#ga)"/><text x="${pad + 44}" y="296" text-anchor="middle" font-size="42" font-weight="700" fill="#fff">${esc(initials)}</text>`;
  const through = r.complete ? `${r.year}` : `${r.year} so far`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_W}" height="${CARD_H}" viewBox="0 0 ${CARD_W} ${CARD_H}" font-family="${FONT}">
<defs>
<linearGradient id="ga" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a.from}"/><stop offset="1" stop-color="${a.to}"/></linearGradient>
<linearGradient id="gl" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6366f1"/><stop offset="1" stop-color="#4f46e5"/></linearGradient>
<filter id="blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="110"/></filter>
<clipPath id="av"><circle cx="${pad + 44}" cy="280" r="44"/></clipPath>
<clipPath id="card"><rect width="${CARD_W}" height="${CARD_H}" rx="56"/></clipPath>
</defs>
<g clip-path="url(#card)">
<rect width="${CARD_W}" height="${CARD_H}" fill="#06070b"/>
<circle cx="180" cy="160" r="330" fill="${a.from}" opacity="0.34" filter="url(#blur)"/>
<circle cx="980" cy="620" r="300" fill="${a.to}" opacity="0.26" filter="url(#blur)"/>
<circle cx="420" cy="1340" r="300" fill="#6366f1" opacity="0.22" filter="url(#blur)"/>
<g transform="translate(${pad},96)"><rect width="64" height="64" rx="17" fill="url(#gl)"/><path d="M10 32h8.4l6.2-16.8 9.2 33.6 6.4-16.8h13.6" fill="none" stroke="#fff" stroke-width="4.8" stroke-linecap="round" stroke-linejoin="round"/></g>
<text x="${pad + 88}" y="128" font-size="30" font-weight="700" fill="#ffffff" letter-spacing="-0.5">GitPulse</text>
<text x="${pad + 88}" y="160" font-size="22" font-weight="500" fill="#8b96a8" letter-spacing="3">YEAR IN PULSE</text>
<text x="${CARD_W - pad}" y="150" text-anchor="end" font-size="76" font-weight="800" fill="#ffffff" fill-opacity="0.92" letter-spacing="-3">${r.year}</text>
${avatarNode}
<circle cx="${pad + 44}" cy="280" r="45" fill="none" stroke="url(#ga)" stroke-width="3"/>
<text x="${pad + 116}" y="274" font-size="36" font-weight="700" fill="#ffffff">${esc(who.name || who.login)}</text>
<text x="${pad + 116}" y="312" font-size="24" fill="#8b96a8">@${esc(who.login)} · ${esc(through)}</text>
<text x="${pad}" y="420" font-size="26" font-weight="600" fill="#b8c0cc" letter-spacing="3">MY GITHUB PERSONALITY</text>
<text x="${pad - 3}" y="500" font-size="78" font-weight="800" fill="url(#ga)" letter-spacing="-2.5">${esc(a.title)}</text>
<text x="${pad}" y="560" font-size="29" fill="#b8c0cc">${esc(r.archetype.reason)}</text>
${tiles}
${calendar}
<text x="${pad}" y="1290" font-size="23" fill="#8b96a8">Made with GitPulse · GitHub forgets. GitPulse doesn't.</text>
<text x="${CARD_W - pad}" y="1290" text-anchor="end" font-size="23" font-weight="600" fill="#b8c0cc">app.hemakalyan.dev/gitpulse</text>
</g>
<rect x="1" y="1" width="${CARD_W - 2}" height="${CARD_H - 2}" rx="55" fill="none" stroke="#ffffff" stroke-opacity="0.1" stroke-width="2"/>
</svg>`;
}

export const svgDataUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

/** The avatar as a data URL, so it survives being drawn onto a canvas. GitHub's
 * avatar host allows cross-origin reads; if it doesn't answer, the card uses initials. */
export async function avatarDataUrl(url: string | undefined): Promise<string | null> {
  if (!url) return null;
  try {
    const res = await fetch(url, { mode: "cors" });
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/** The card as a PNG, at its full 1080×1350. */
export async function cardPng(svg: string): Promise<Blob> {
  const img = new Image();
  img.decoding = "async";
  img.src = svgDataUrl(svg);
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas isn't available in this browser.");
  ctx.drawImage(img, 0, 0, CARD_W, CARD_H);
  return await new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't create the image."))), "image/png"),
  );
}

export function shareText(r: PulseRecap): string {
  const a = ARCHETYPES[r.archetype.key];
  const bits = cardStats(r)
    .slice(0, 4)
    .map((s) => `${s.value} ${s.label.toLowerCase()}`);
  return `My ${r.year} on GitHub: ${bits.join(", ")}. I'm ${a.title}. Made with GitPulse`;
}
