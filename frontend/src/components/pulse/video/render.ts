/**
 * Turns the video into a file on the viewer's own device: frames from
 * draw.ts, sound from score.ts, encoded with WebCodecs into an MP4 (H.264 and
 * AAC where the browser has them). Nothing is uploaded and no server renders it.
 * Browsers without WebCodecs record the canvas in real time instead.
 */

import type { Assets, FrameFn } from "./kit/canvas";
import { FPS, H, W, type Plan } from "./timeline";

export interface VideoFile {
  blob: Blob;
  ext: "mp4" | "webm";
}

export async function renderVideo(
  plan: Plan,
  assets: Assets,
  drawFrame: FrameFn,
  audio: AudioBuffer,
  onProgress: (p: number) => void,
  signal?: AbortSignal,
): Promise<VideoFile> {
  if (typeof VideoEncoder !== "undefined") {
    const file = await encode(plan, assets, drawFrame, audio, onProgress, signal);
    if (file) return file;
  }
  return record(plan, assets, drawFrame, audio, onProgress, signal);
}

async function encode(plan: Plan, assets: Assets, drawFrame: FrameFn, audio: AudioBuffer, onProgress: (p: number) => void, signal?: AbortSignal) {
  const mb = await import("mediabunny");
  const videoCodec = await mb.getFirstEncodableVideoCodec(["avc", "hevc", "vp9", "av1"], { width: W, height: H });
  const audioCodec = await mb.getFirstEncodableAudioCodec(["aac", "opus"], {
    numberOfChannels: audio.numberOfChannels,
    sampleRate: audio.sampleRate,
  });
  if (!videoCodec) return null;

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return null;

  const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }), target: new mb.BufferTarget() });
  const video = new mb.CanvasSource(canvas, { codec: videoCodec, bitrate: 6_000_000, keyFrameInterval: 2 });
  output.addVideoTrack(video, { frameRate: FPS });
  let sound: InstanceType<typeof mb.AudioBufferSource> | null = null;
  if (audioCodec) {
    sound = new mb.AudioBufferSource({ codec: audioCodec, bitrate: 192_000 });
    output.addAudioTrack(sound);
  }
  await output.start();

  try {
    if (sound) await sound.add(audio);
    const frames = Math.round(plan.duration * FPS);
    for (let f = 0; f < frames; f++) {
      if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
      drawFrame(ctx, plan, assets, f / FPS);
      await video.add(f / FPS, 1 / FPS);
      if (f % 6 === 0) {
        onProgress(f / frames);
        // Let the page breathe so the progress bar moves.
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  onProgress(1);
  const buffer = (output.target as InstanceType<typeof mb.BufferTarget>).buffer;
  if (!buffer) throw new Error("The video came out empty.");
  return { blob: new Blob([buffer], { type: "video/mp4" }), ext: "mp4" as const };
}

/** Plays the video into a MediaRecorder: takes as long as the video itself. */
async function record(plan: Plan, assets: Assets, drawFrame: FrameFn, audio: AudioBuffer, onProgress: (p: number) => void, signal?: AbortSignal): Promise<VideoFile> {
  if (typeof MediaRecorder === "undefined") throw new Error("This browser can't make videos. Try Chrome, Edge or Safari.");
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { alpha: false })!;
  drawFrame(ctx, plan, assets, 0);

  const ac = new AudioContext();
  const dest = ac.createMediaStreamDestination();
  const src = ac.createBufferSource();
  src.buffer = audio;
  src.connect(dest);
  const stream = new MediaStream([...canvas.captureStream(FPS).getVideoTracks(), ...dest.stream.getAudioTracks()]);
  const mp4 = MediaRecorder.isTypeSupported("video/mp4");
  const rec = new MediaRecorder(stream, { mimeType: mp4 ? "video/mp4" : "video/webm", videoBitsPerSecond: 6_000_000 });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise<void>((r) => (rec.onstop = () => r()));

  rec.start(500);
  const t0 = ac.currentTime + 0.1;
  src.start(t0);
  await new Promise<void>((resolve, reject) => {
    const tick = () => {
      if (signal?.aborted) {
        src.stop();
        return reject(new DOMException("Cancelled", "AbortError"));
      }
      const t = ac.currentTime - t0;
      drawFrame(ctx, plan, assets, Math.max(0, Math.min(t, plan.duration - 1e-3)));
      onProgress(Math.max(0, t / plan.duration));
      if (t >= plan.duration) resolve();
      else requestAnimationFrame(tick);
    };
    tick();
  }).finally(() => {
    rec.stop();
    void ac.close();
  });
  await done;
  return { blob: new Blob(chunks, { type: mp4 ? "video/mp4" : "video/webm" }), ext: mp4 ? "mp4" : "webm" };
}
