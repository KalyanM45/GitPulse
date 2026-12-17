"use client";

import { Download, Loader2, Pause, Play, RotateCcw, Share2, Volume2, VolumeX, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { PROD_URL } from "@/lib/app-env";
import { sizedAvatar } from "@/lib/format";
import type { Profile, PulseRecap } from "@/lib/types";
import { cn } from "@/lib/utils";
import { avatarDataUrl, shareText } from "../share-card";
import { drawFrame, type Assets } from "./draw";
import { renderVideo, type VideoFile } from "./render";
import { renderScore } from "./score";
import { SocialRow, type Social } from "./socials";
import { buildPlan, H, W } from "./timeline";

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/**
 * The Year in Pulse video: a 9:16 film with its own soundtrack, played live in
 * the page and saved as an MP4 made on this device.
 */
export function PulseVideo({ recap, profile }: { recap: PulseRecap; profile?: Profile }) {
  const plan = useMemo(() => buildPlan(recap), [recap]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [assets, setAssets] = useState<Assets | null>(null);
  const [audio, setAudio] = useState<AudioBuffer | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [muted, setMuted] = useState(false);
  const [exporting, setExporting] = useState<number | null>(null);
  const [file, setFile] = useState<VideoFile | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [pending, setPending] = useState<{ name: string; url: string } | null>(null);

  const ac = useRef<AudioContext | null>(null);
  const src = useRef<AudioBufferSourceNode | null>(null);
  const gain = useRef<GainNode | null>(null);
  const origin = useRef(0);
  const raf = useRef(0);
  const abort = useRef<AbortController | null>(null);

  // Fonts and the avatar, so the canvas can draw them.
  useEffect(() => {
    let live = true;
    const fontFamily = getComputedStyle(document.body).fontFamily || "system-ui, sans-serif";
    // The app's monospace font, read off a probe element so it matches the theme.
    const probe = document.createElement("span");
    probe.className = "font-mono";
    document.body.appendChild(probe);
    const mono = getComputedStyle(probe).fontFamily || "ui-monospace, monospace";
    probe.remove();
    const base: Assets = {
      font: fontFamily,
      mono,
      avatar: null,
      name: profile?.name || recap.login,
      login: profile?.login || recap.login,
      site: PROD_URL.replace(/^https?:\/\//, ""),
    };
    (async () => {
      await Promise.all([document.fonts?.ready, document.fonts?.load(`400 24px ${mono}`), document.fonts?.load(`600 24px ${mono}`)]).catch(() => {});
      let avatar: HTMLImageElement | null = null;
      const url = await avatarDataUrl(profile?.avatar_url ? sizedAvatar(profile.avatar_url, 400) : undefined);
      if (url) {
        avatar = new Image();
        avatar.src = url;
        await avatar.decode().catch(() => (avatar = null));
      }
      if (live) setAssets({ ...base, avatar });
    })();
    return () => {
      live = false;
    };
  }, [recap.login, profile?.name, profile?.login, profile?.avatar_url]);

  // The soundtrack, composed for this recap.
  useEffect(() => {
    let live = true;
    setAudio(null);
    setFile(null);
    renderScore(plan)
      .then((b) => live && setAudio(b))
      .catch(() => live && setStatus("Couldn't make the soundtrack in this browser."));
    return () => {
      live = false;
    };
  }, [plan]);

  // Paint one frame at a lower resolution for the screen.
  const paint = useCallback(
    (t: number) => {
      const c = canvas.current;
      if (!c || !assets) return;
      const ctx = c.getContext("2d", { alpha: false });
      if (!ctx) return;
      const scale = c.width / W;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      drawFrame(ctx, plan, assets, t);
    },
    [plan, assets],
  );

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const scale = Math.min(1, (400 * (window.devicePixelRatio || 1)) / W);
    c.width = Math.round(W * scale);
    c.height = Math.round(H * scale);
  }, []);

  // Before anyone presses play, show a frame from the intro.
  const poster = plan.scenes[1].start + plan.beat * 3;
  useEffect(() => {
    if (!playing) paint(started ? time : poster);
  }, [paint, playing, started, time, poster]);

  const stop = useCallback(() => {
    cancelAnimationFrame(raf.current);
    try {
      src.current?.stop();
    } catch {}
    src.current?.disconnect();
    src.current = null;
  }, []);

  const playFrom = useCallback(
    async (from: number) => {
      if (!audio) return;
      stop();
      if (!ac.current) {
        ac.current = new AudioContext();
        gain.current = ac.current.createGain();
        gain.current.connect(ac.current.destination);
      }
      const ctx = ac.current;
      await ctx.resume();
      gain.current!.gain.value = muted ? 0 : 1;
      const s = ctx.createBufferSource();
      s.buffer = audio;
      s.connect(gain.current!);
      const at = ctx.currentTime + 0.05;
      s.start(at, from);
      src.current = s;
      origin.current = at - from;
      setStarted(true);
      setPlaying(true);
      const tick = () => {
        const t = Math.max(from, ctx.currentTime - origin.current);
        if (t >= plan.duration) {
          stop();
          setPlaying(false);
          setTime(plan.duration);
          paint(plan.duration - 1 / 30);
          return;
        }
        paint(t);
        setTime(t);
        raf.current = requestAnimationFrame(tick);
      };
      tick();
    },
    [audio, muted, paint, plan.duration, stop],
  );

  const pause = useCallback(() => {
    stop();
    setPlaying(false);
  }, [stop]);

  const toggle = () => {
    if (playing) pause();
    else void playFrom(time >= plan.duration - 0.05 ? 0 : time);
  };

  const seek = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const t = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * plan.duration;
    setStarted(true);
    setTime(t);
    if (playing) void playFrom(t);
  };

  useEffect(() => {
    if (gain.current) gain.current.gain.value = muted ? 0 : 1;
  }, [muted]);

  // Stop the music when leaving the page or switching year.
  useEffect(
    () => () => {
      stop();
      abort.current?.abort();
      void ac.current?.close();
    },
    [stop],
  );

  const make = async (): Promise<VideoFile | null> => {
    if (file) return file;
    if (!audio || !assets) return null;
    pause();
    const ctl = new AbortController();
    abort.current = ctl;
    setExporting(0);
    setStatus(null);
    try {
      const f = await renderVideo(plan, assets, audio, setExporting, ctl.signal);
      setFile(f);
      return f;
    } catch (e) {
      if ((e as Error).name !== "AbortError") setStatus((e as Error).message || "Couldn't make the video.");
      return null;
    } finally {
      setExporting(null);
      abort.current = null;
    }
  };

  const name = (f: VideoFile) => `year-in-pulse-${recap.year}.${f.ext}`;

  const save = (f: VideoFile) => {
    const url = URL.createObjectURL(f.blob);
    const a = Object.assign(document.createElement("a"), { href: url, download: name(f) });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const download = async () => {
    const f = await make();
    if (!f) return;
    save(f);
    setPending(null);
    setStatus("Saved. Post it anywhere from the buttons below.");
  };

  /** The system share sheet with the video attached; false where it can't take files. */
  const nativeShare = async (f: VideoFile) => {
    const data: ShareData = { files: [new File([f.blob], name(f), { type: f.blob.type })], text: shareText(recap) };
    if (!navigator.canShare?.(data)) return false;
    try {
      await navigator.share(data);
    } catch {}
    return true;
  };

  const share = async () => {
    const f = await make();
    if (f && !(await nativeShare(f))) await download();
  };

  // Sites can't take a video through a link, so on phones the share sheet hands
  // the file to the app; on a computer the video is saved, the caption copied
  // and the site's composer opened.
  const post = async (s: Social) => {
    const f = await make();
    if (!f) return;
    const touch = window.matchMedia("(pointer: coarse)").matches;
    if (touch && (await nativeShare(f))) return;
    const text = shareText(recap);
    const link = `${PROD_URL}?utm_source=pulse_${s.key}`;
    save(f);
    let copied = false;
    try {
      await navigator.clipboard.writeText(`${text} ${link}`);
      copied = true;
    } catch {}
    const url = s.url(text, link);
    // No "noopener" feature here: with it window.open returns null even when the tab opens.
    const tab = window.open(url, "_blank");
    if (tab) tab.opener = null;
    const tip = `Video saved${copied ? " and caption copied" : ""}. Attach the video in your ${s.name} post.`;
    setStatus(tip);
    // Opening a tab after a long export can be blocked: offer the link instead.
    setPending(tab ? null : { name: s.name, url });
  };

  const ready = !!audio && !!assets;
  const busy = exporting !== null;

  return (
    <div className="mx-auto w-full max-w-[380px] space-y-3">
      <div className="relative overflow-hidden rounded-[28px] border border-hairline bg-black shadow-2xl shadow-indigo-950/40">
        <canvas
          ref={canvas}
          onClick={() => ready && !busy && toggle()}
          className={cn("block aspect-[9/16] w-full", ready && !busy && "cursor-pointer")}
          aria-label={`Year in Pulse ${recap.year} video`}
        />

        {!playing && !busy && (
          <button
            onClick={toggle}
            disabled={!ready}
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/25 text-white transition-colors hover:bg-black/15"
            aria-label={ready ? "Play" : "Composing your soundtrack"}
          >
            {ready ? (
              <span className="flex size-20 items-center justify-center rounded-full bg-white/90 text-black shadow-xl">
                {time >= plan.duration - 0.05 ? <RotateCcw className="size-8" /> : <Play className="ml-1 size-9 fill-current" />}
              </span>
            ) : (
              <>
                <Loader2 className="size-8 animate-spin" />
                <span className="text-[13px] font-medium text-white/80">Composing your soundtrack…</span>
              </>
            )}
            {ready && !started && <span className="text-[13px] font-medium text-white/85">Sound on · {fmt(plan.duration)}</span>}
          </button>
        )}

        {busy && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/70 px-10 text-center text-white">
            <p className="text-[15px] font-semibold">Making your video</p>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/15">
              <div className="h-full rounded-full bg-gradient-to-r from-indigo-400 to-fuchsia-400" style={{ width: `${Math.round(exporting! * 100)}%` }} />
            </div>
            <p className="text-[12.5px] text-white/65">{Math.round(exporting! * 100)}% · made on your device, nothing is uploaded</p>
            <button onClick={() => abort.current?.abort()} className="flex items-center gap-1 text-[12.5px] text-white/70 hover:text-white">
              <X className="size-3.5" /> Cancel
            </button>
          </div>
        )}
      </div>

      {/* Transport */}
      <div className="flex items-center gap-3 px-1">
        <button onClick={toggle} disabled={!ready || busy} className="text-ink-2 hover:text-ink disabled:opacity-40" aria-label={playing ? "Pause" : "Play"}>
          {playing ? <Pause className="size-4.5" /> : <Play className="size-4.5" />}
        </button>
        <div className="group relative h-5 flex-1 cursor-pointer" onPointerDown={seek} role="slider" aria-label="Seek" aria-valuemin={0} aria-valuemax={Math.round(plan.duration)} aria-valuenow={Math.round(time)}>
          <div className="absolute top-1/2 h-1 w-full -translate-y-1/2 rounded-full bg-white/10" />
          <div className="absolute top-1/2 h-1 -translate-y-1/2 rounded-full bg-gradient-to-r from-indigo-400 to-fuchsia-400" style={{ width: `${(time / plan.duration) * 100}%` }} />
        </div>
        <span className="w-[74px] text-right text-[12px] tabular-nums text-ink-3">
          {fmt(time)} / {fmt(plan.duration)}
        </span>
        <button onClick={() => setMuted((m) => !m)} className="text-ink-2 hover:text-ink" aria-label={muted ? "Unmute" : "Mute"}>
          {muted ? <VolumeX className="size-4.5" /> : <Volume2 className="size-4.5" />}
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <button
          onClick={download}
          disabled={!ready || busy}
          className="flex h-10 items-center justify-center gap-2 rounded-full bg-gradient-to-r from-indigo-500 to-fuchsia-500 text-[13.5px] font-semibold text-white shadow-lg shadow-indigo-900/30 transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          <Download className="size-4" /> Download video
        </button>
        <button
          onClick={share}
          disabled={!ready || busy}
          className="flex h-10 items-center justify-center gap-2 rounded-full border border-hairline bg-glass text-[13.5px] font-semibold text-ink transition-colors hover:bg-white/10 disabled:opacity-50"
        >
          <Share2 className="size-4" /> Share video
        </button>
      </div>
      <SocialRow onPick={(s) => void post(s)} disabled={!ready || busy} />
      {status && (
        <p className="px-1 text-center text-[12.5px] text-ink-3" aria-live="polite">
          {status}
          {pending && (
            <>
              {" "}
              <a href={pending.url} target="_blank" rel="noopener noreferrer" className="font-medium text-ink underline underline-offset-2">
                Open {pending.name}
              </a>
            </>
          )}
        </p>
      )}
    </div>
  );
}
