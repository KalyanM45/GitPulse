"use client";

import { Clapperboard, Download, Link2, RotateCcw } from "lucide-react";
import { siX } from "simple-icons";
import { useEffect, useMemo, useRef, useState } from "react";
import { GetStartedButton } from "@/components/access/get-started";
import { Button } from "@/components/ui/button";
import { BASE_PATH } from "@/lib/base-path";
import { download, loadFace, loadType, pngSize, savePng, saveVideo, type Look } from "@/lib/rank-art/browser";
import { COLORS, type ColorName, type Size, type Style } from "@/lib/rank-art/draw";
import { COLOR_NAMES, STYLES, count, shareText, toArt, type RankCard } from "@/lib/rank-card";
import { cn } from "@/lib/utils";
import { LiveCard } from "./live-card";
import { RankForm } from "./rank-form";

const SIZE_NAMES: { id: Size; label: string }[] = [
  { id: "wide", label: "Post" },
  { id: "square", label: "Square" },
  { id: "story", label: "Story" },
];

export function Card({ card, mine, first }: { card: RankCard; mine: boolean; first: { style: Style; color: ColorName } }) {
  const [look, setLook] = useState<Look>({ ...first, size: "wide" });
  const [face, setFace] = useState<HTMLImageElement | null | undefined>();
  const [replay, setReplay] = useState(0);
  const [making, setMaking] = useState<{ kind: "png" | "video"; p: number } | null>(null);
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState(false);
  const stop = useRef<AbortController | null>(null);

  useEffect(() => {
    let gone = false;
    void loadFace(card.avatar_url).then((f) => !gone && setFace(f));
    return () => {
      gone = true;
      stop.current?.abort();
    };
  }, [card.avatar_url]);

  const art = useMemo(() => (face === undefined ? null : toArt(card, face)), [card, face]);
  const page = `${window.location.origin}${BASE_PATH}/rank/${card.login}?style=${look.style}&color=${look.color}`;
  const post = `https://x.com/intent/post?text=${encodeURIComponent(shareText(card, mine))}&url=${encodeURIComponent(page)}`;
  const about = card.world?.top != null ? `Top ${card.world.top}% of GitHub by followers` : `On GitHub since ${card.since}`;

  function pick(part: Partial<Look>) {
    setNote("");
    setLook((l) => ({ ...l, ...part }));
  }

  async function save(kind: "png" | "video") {
    if (!art || making) return;
    setNote("");
    setMaking({ kind, p: 0 });
    stop.current = new AbortController();
    const name = `${card.login}-github-rank-${look.style}`;
    try {
      await loadType();
      if (kind === "png") download(await savePng(art, look), `${name}.png`);
      else {
        const v = await saveVideo(art, look, (p) => setMaking({ kind, p }), stop.current.signal);
        download(v.blob, `${name}.${v.ext}`);
      }
      setNote(kind === "png" ? "Picture saved. Attach it to your post." : "Video saved. Attach it to your post and it plays by itself.");
    } catch {
      if (!stop.current.signal.aborted)
        setNote(kind === "png" ? "The picture couldn't be made. Try again." : "This browser couldn't make the video. Try Chrome, or save the picture.");
    } finally {
      setMaking(null);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(page);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy this link", page);
    }
  }

  const seg = "h-9 flex-1 rounded-control px-3.5 text-[13px] font-medium transition-colors sm:flex-none";
  return (
    <>
      <h1 className="sr-only">
        @{card.login}: {about}
      </h1>
      <div className={cn("mx-auto", look.size === "square" && "max-w-lg", look.size === "story" && "max-w-xs")}>
        {art ? (
          <LiveCard art={art} look={look} replay={replay} label={`${card.login}. ${about}${card.country ? `, number ${count(card.country.rank)} in ${card.country.name}` : ""}.`} />
        ) : (
          <div className="aspect-video w-full rounded-panel" style={{ background: COLORS[look.color].metal[0] }} />
        )}
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div role="group" aria-label="Style" className="flex w-full gap-1 rounded-panel bg-surface p-1 sm:w-auto">
          {STYLES.map((s) => (
            <button key={s.id} type="button" aria-pressed={look.style === s.id} onClick={() => pick({ style: s.id })} className={cn(seg, "whitespace-nowrap", look.style === s.id ? "bg-elevated text-ink" : "text-ink-3 hover:text-ink")}>
              {s.label}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Colour" className="flex flex-wrap gap-2.5">
          {COLOR_NAMES.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              aria-pressed={look.color === c}
              onClick={() => pick({ color: c })}
              className={cn("size-8 rounded-full border border-hairline-strong outline-offset-2", look.color === c && "outline-2 outline-ink")}
              style={{ background: `linear-gradient(135deg, ${COLORS[c].metal.slice(1).join(", ")})` }}
            />
          ))}
        </div>
        <div role="group" aria-label="Size" className="flex w-full gap-1 rounded-panel bg-surface p-1 sm:w-auto">
          {SIZE_NAMES.map((s) => (
            <button key={s.id} type="button" aria-pressed={look.size === s.id} onClick={() => pick({ size: s.id })} className={cn(seg, look.size === s.id ? "bg-elevated text-ink" : "text-ink-3 hover:text-ink")}>
              {s.label}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-5 grid grid-cols-2 gap-2.5 sm:flex sm:flex-wrap">
        <Button asChild variant="primary" size="lg" className="col-span-2">
          <a href={post} target="_blank" rel="noopener noreferrer">
            <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden>
              <path d={siX.path} />
            </svg>
            Post on X
          </a>
        </Button>
        <Button size="lg" onClick={() => save("png")} disabled={!art || !!making} loading={making?.kind === "png"}>
          {making?.kind !== "png" && <Download className="size-4" />}
          Save picture
        </Button>
        <Button size="lg" onClick={() => save("video")} disabled={!art || !!making} loading={making?.kind === "video"}>
          {making?.kind !== "video" && <Clapperboard className="size-4" />}
          {making?.kind === "video" ? `Making it ${Math.round(making.p * 100)}%` : "Save video"}
        </Button>
        <Button size="lg" onClick={copy} className="col-span-2">
          <Link2 className="size-4" />
          <span aria-live="polite">{copied ? "Copied" : "Copy link"}</span>
        </Button>
      </div>
      <div className="mt-2 flex items-center justify-between gap-6 text-[13px] text-ink-3">
        <p role="status">{note || `Picture in ${pngSize(look.size)}, or a six-second video that plays by itself on X.`}</p>
        <button type="button" onClick={() => setReplay((n) => n + 1)} className="flex h-9 shrink-0 items-center gap-1.5 hover:text-ink">
          <RotateCcw className="size-3.5" aria-hidden />
          Play again
        </button>
      </div>

      {!mine && (
        <section className="mt-10">
          <h2 className="mb-4 text-[20px] font-semibold tracking-[-0.02em] text-ink">Where do you stand?</h2>
          <RankForm />
        </section>
      )}

      <section className="mt-10 border-t border-hairline pt-10">
        <h2 className="max-w-xl text-[26px] leading-tight font-semibold tracking-[-0.03em] text-ink sm:text-[32px]">
          That&apos;s what GitHub shows everyone. The rest, it forgets.
        </h2>
        <p className="mt-4 max-w-xl text-[15px] leading-relaxed text-ink-2">
          Repository traffic is gone after 14 days, and nobody tells you who unfollowed. Connect GitPulse once and it keeps
          track from that day on, while you get on with building.
        </p>
        <div className="mt-6">
          <GetStartedButton size="lg" label="Start keeping mine" />
        </div>
        <p className="mt-4 text-[13px] text-ink-3">Free and open source. GitPulse only reads your GitHub.</p>
      </section>
    </>
  );
}
