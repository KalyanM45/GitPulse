/** The card in the browser: its type, the face on it, and the files people save. */

import { BASE_PATH } from "../base-path";
import { numberFile } from "../rank-card";
import { DURATION, SETTLED, SIZES, TEXT, draw, tint, type Art, type ColorName, type Pics, type Size, type Style } from "./draw";

export interface Look {
  style: Style;
  color: ColorName;
  size: Size;
}

let type: Promise<void> | null = null;
export function loadType(): Promise<void> {
  type ??= Promise.all(
    [
      new FontFace(TEXT[500], `url(${new URL("../../assets/fonts/IBMPlexSans-Medium.ttf", import.meta.url).href})`),
      new FontFace(TEXT[600], `url(${new URL("../../assets/fonts/IBMPlexSans-SemiBold.ttf", import.meta.url).href})`),
    ].map(async (f) => void document.fonts.add(await f.load())),
  ).then(
    () => undefined,
    (e) => {
      type = null;
      throw e;
    },
  );
  return type;
}

/** The profile picture, or null: the card has an initial for that. */
export function loadFace(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    // Without this the canvas couldn't be saved.
    img.crossOrigin = "anonymous";
    const late = setTimeout(() => resolve(null), 8000);
    img.onload = () => (clearTimeout(late), resolve(img));
    img.onerror = () => (clearTimeout(late), resolve(null));
    img.src = `${url}&s=460`;
  });
}

/** Pictures in their colour, the last few kept: going back to one is instant. */
const kept = new Map<string, Promise<HTMLCanvasElement | null>>();

async function colored(file: string, color: ColorName): Promise<HTMLCanvasElement | null> {
  try {
    const img = new Image();
    img.src = `${BASE_PATH}/rank-art/${file}.webp`;
    await img.decode();
    const el = document.createElement("canvas");
    el.width = img.naturalWidth;
    el.height = img.naturalHeight;
    const ctx = el.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, el.width, el.height);
    tint(px.data, color);
    ctx.putImageData(px, 0, 0);
    return el;
  } catch {
    return null; // the card is drawn without it
  }
}

function picture(file: string, color: ColorName) {
  const id = `${file} ${color}`;
  let pic = kept.get(id);
  if (!pic) {
    pic = colored(file, color);
    // One that failed gets another chance.
    void pic.then((el) => el || kept.delete(id));
  }
  kept.delete(id);
  kept.set(id, pic);
  if (kept.size > 8) kept.delete(kept.keys().next().value!);
  return pic;
}

/** The pictures a look needs; `large` for files people save. */
export async function loadPics(art: Art, { style, color }: Look, large = false): Promise<Pics> {
  const get = (file: string) => (large ? colored(`${file}-l`, color) : picture(file, color));
  if (style === "number") return { number: await get(numberFile(art.big)) };
  const [smoke, coin] = await Promise.all([get("smoke"), get("coin")]);
  return { smoke, coin };
}

/** 4K across, or down for a story. */
const PNG_SCALE: Record<Size, number> = { wide: 2.4, square: 2.4, story: 2 };

function canvas(size: Size, scale: number) {
  const el = document.createElement("canvas");
  // Even numbers: H.264 has no odd sizes.
  el.width = Math.round((SIZES[size].w * scale) / 2) * 2;
  el.height = Math.round((SIZES[size].h * scale) / 2) * 2;
  const ctx = el.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("no canvas");
  return { el, ctx };
}

export const pngSize = (size: Size) => `${SIZES[size].w * PNG_SCALE[size]} × ${SIZES[size].h * PNG_SCALE[size]}`;

export async function savePng(art: Art, look: Look): Promise<Blob> {
  const { el, ctx } = canvas(look.size, PNG_SCALE[look.size]);
  draw(ctx, art, await loadPics(art, look, true), look, SETTLED, PNG_SCALE[look.size]);
  const blob = await new Promise<Blob | null>((r) => el.toBlob(r, "image/png"));
  if (!blob) throw new Error("no picture");
  return blob;
}

const FPS = 30;
const BITRATE = 16_000_000;

/** The moving card as an MP4, made on this device; a sharp one where it can, else 1080p. */
export async function saveVideo(art: Art, look: Look, onProgress: (p: number) => void, signal: AbortSignal): Promise<{ blob: Blob; ext: string }> {
  const small = 1080 / Math.min(SIZES[look.size].w, SIZES[look.size].h);
  const pics = await loadPics(art, look);
  const frame = (ctx: CanvasRenderingContext2D, scale: number, t: number) => draw(ctx, art, pics, look, t, scale);
  if (typeof VideoEncoder !== "undefined") {
    const mb = await import("mediabunny");
    for (const scale of [small * (4 / 3), small]) {
      const { el, ctx } = canvas(look.size, scale);
      // X takes H.264; the others are for browsers that can't make it.
      const codec = await mb.getFirstEncodableVideoCodec(scale === small ? ["avc", "hevc", "vp9", "av1"] : ["avc"], { width: el.width, height: el.height, bitrate: BITRATE });
      if (!codec) continue;
      const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }), target: new mb.BufferTarget() });
      const video = new mb.CanvasSource(el, { codec, bitrate: BITRATE, keyFrameInterval: 2 });
      output.addVideoTrack(video, { frameRate: FPS });
      await output.start();
      try {
        const frames = DURATION * FPS;
        for (let f = 0; f < frames; f++) {
          signal.throwIfAborted();
          // The finished card first: apps show that frame before the video plays.
          frame(ctx, scale, f === 0 ? SETTLED : f / FPS);
          await video.add(f / FPS, 1 / FPS);
          if (f % 5 === 0) {
            onProgress(f / frames);
            await new Promise((r) => setTimeout(r, 0));
          }
        }
        await output.finalize();
      } catch (e) {
        await output.cancel().catch(() => {});
        throw e;
      }
      const buffer = (output.target as InstanceType<typeof mb.BufferTarget>).buffer;
      if (!buffer) throw new Error("no video");
      return { blob: new Blob([buffer], { type: "video/mp4" }), ext: "mp4" };
    }
  }
  if (typeof MediaRecorder === "undefined") throw new Error("no recorder");
  // Older browsers: play it once into a recorder.
  const { el, ctx } = canvas(look.size, small);
  frame(ctx, small, 0);
  const type = MediaRecorder.isTypeSupported("video/mp4") ? "video/mp4" : "video/webm";
  const rec = new MediaRecorder(el.captureStream(FPS), { mimeType: type, videoBitsPerSecond: BITRATE });
  const parts: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
  const done = new Promise<void>((r) => (rec.onstop = () => r()));
  rec.start(500);
  const t0 = performance.now();
  try {
    for (let t = 0; t < DURATION; t = (performance.now() - t0) / 1000) {
      signal.throwIfAborted();
      frame(ctx, small, t);
      onProgress(t / DURATION);
      await new Promise((r) => requestAnimationFrame(r));
    }
  } finally {
    rec.stop();
  }
  await done;
  return { blob: new Blob(parts, { type }), ext: type.slice(6) };
}

export function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
