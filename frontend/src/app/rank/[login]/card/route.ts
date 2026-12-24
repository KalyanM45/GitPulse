import { join } from "node:path";
import { createCanvas, GlobalFonts, loadImage, type Image } from "@napi-rs/canvas";
import { SETTLED, SIZES, TEXT, draw, tint, type Art, type ColorName, type Ctx, type Pic } from "@/lib/rank-art/draw";
import { numberFile, readLogin, readLook, toArt, type RankCard } from "@/lib/rank-card";

export const runtime = "nodejs";

const API = (process.env.API_ORIGIN ?? "http://localhost:8000").replace(/\/$/, "");
const SECRET = process.env.API_PROXY_SECRET ?? "";

GlobalFonts.registerFromPath(join(process.cwd(), "src/assets/fonts/IBMPlexSans-Medium.ttf"), TEXT[500]);
GlobalFonts.registerFromPath(join(process.cwd(), "src/assets/fonts/IBMPlexSans-SemiBold.ttf"), TEXT[600]);

/** Shown when there's no card: GitHub is busy, or nobody has this name. */
const INVITATION: Art = {
  login: "you", lead: "Top", big: "?%", over: "By followers, in GitHub's top", under: "of GitHub, by followers", avatar: null,
  stats: [{ value: "gitpulse.hemakalyan.dev/rank", label: "type any GitHub username, no sign-up", rank: true }],
};

async function readCard(login: string, req: Request): Promise<RankCard | null> {
  const headers: Record<string, string> = {};
  const ip = req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  // The API counts new cards per visitor: tell it who is asking, as middleware.ts does.
  if (SECRET && ip) Object.assign(headers, { "x-proxy-secret": SECRET, "x-client-ip": ip });
  try {
    const res = await fetch(`${API}/api/rank-card/${login}`, { headers, cache: "no-store", signal: AbortSignal.timeout(20_000) });
    return res.ok ? ((await res.json()) as RankCard) : null;
  } catch {
    return null;
  }
}

/** A slow or missing picture never breaks the card. */
async function readFace(url: string): Promise<Image | null> {
  try {
    const res = await fetch(`${url}&s=460`, { signal: AbortSignal.timeout(4_000) });
    return res.ok ? await loadImage(Buffer.from(await res.arrayBuffer())) : null;
  } catch {
    return null;
  }
}

/** One of the grey pictures, in a colour. The files come with the function: see next.config.ts. */
async function picture(file: string, color: ColorName): Promise<Pic | null> {
  try {
    const img = await loadImage(join(process.cwd(), "public/rank-art", `${file}.webp`));
    const canvas = createCanvas(img.width, img.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, img.width, img.height);
    tint(px.data, color);
    ctx.putImageData(px, 0, 0);
    return canvas as unknown as Pic;
  } catch {
    return null;
  }
}

/** The card as X and other apps show it under a link. */
export async function GET(req: Request, { params }: { params: Promise<{ login: string }> }) {
  const login = readLogin((await params).login);
  const query = new URL(req.url).searchParams;
  const card = login ? await readCard(login, req) : null;
  const art = card ? toArt(card, (await readFace(card.avatar_url)) as unknown as Pic | null) : INVITATION;
  const look = card ? readLook(query.get("style"), query.get("color")) : readLook();
  const { w, h } = SIZES.wide;
  const canvas = createCanvas(w, h);
  const pics =
    look.style === "number"
      ? { number: await picture(numberFile(art.big), look.color) }
      : { smoke: await picture("smoke", look.color), coin: await picture("coin", look.color) };
  draw(canvas.getContext("2d") as unknown as Ctx, art, pics, { ...look, size: "wide" }, SETTLED);
  return new Response(new Uint8Array(await canvas.encode("png")), {
    headers: {
      "Content-Type": "image/png",
      // A day, like the figures; an invitation isn't kept, so the card can still come.
      "Cache-Control": card ? "public, max-age=3600, s-maxage=86400" : "no-store",
    },
  });
}
