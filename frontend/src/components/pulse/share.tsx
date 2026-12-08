"use client";

import { Check, Copy, Download, Share2 } from "lucide-react";
import { useState } from "react";

import { PROD_URL } from "@/lib/app-env";
import type { PulseRecap } from "@/lib/types";
import { cn } from "@/lib/utils";
import { shareText, svgDataUrl } from "./share-card";

const LINK = `${PROD_URL}?utm_source=pulse`;

export function ShareCardPreview({ svg, className }: { svg: string | null; className?: string }) {
  return (
    <div className={cn("aspect-[4/5] w-full overflow-hidden rounded-2xl bg-white/[0.04]", className)}>
      {svg ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={svgDataUrl(svg)} alt="Your Year in Pulse card" className="size-full" draggable={false} />
      ) : (
        <div className="size-full animate-pulse" />
      )}
    </div>
  );
}

function XLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d="M18.9 2H22l-7.6 8.7L23 22h-6.8l-5.3-6.9L4.8 22H1.7l8.1-9.3L1 2h7l4.8 6.3L18.9 2Zm-1.2 18h1.9L7.2 3.9H5.2L17.7 20Z" />
    </svg>
  );
}

function LinkedInLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d="M4.98 3.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5ZM3 9.75h4V21H3V9.75Zm6.5 0h3.8v1.55h.05c.53-1 1.84-2.05 3.78-2.05 4.04 0 4.79 2.66 4.79 6.12V21h-4v-5.02c0-1.2-.02-2.74-1.67-2.74-1.67 0-1.93 1.3-1.93 2.65V21h-4V9.75Z" />
    </svg>
  );
}

/**
 * Download, share and copy. The PNG is drawn in the browser from the same SVG
 * as the preview, so sharing needs no image server.
 */
export function ShareActions({ recap, png, compact }: { recap: PulseRecap; png: () => Promise<Blob>; compact?: boolean }) {
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const text = shareText(recap);
  const file = `year-in-pulse-${recap.year}.png`;

  const flash = (s: string) => {
    setStatus(s);
    window.setTimeout(() => setStatus(null), 2200);
  };

  const download = async () => {
    setBusy(true);
    try {
      const url = URL.createObjectURL(await png());
      const a = Object.assign(document.createElement("a"), { href: url, download: file });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      flash("Saved");
    } catch {
      flash("Couldn't create the image");
    } finally {
      setBusy(false);
    }
  };

  const share = async () => {
    setBusy(true);
    try {
      const blob = await png();
      const f = new File([blob], file, { type: "image/png" });
      const data: ShareData = { text, url: LINK, files: [f] };
      if (navigator.canShare?.(data)) await navigator.share(data);
      else if (navigator.share) await navigator.share({ text, url: LINK });
      else await download();
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") flash("Sharing isn't available here");
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${text} ${LINK}`);
      flash("Copied");
    } catch {
      flash("Couldn't copy");
    }
  };

  const x = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(LINK)}`;
  const li = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(LINK)}`;
  const round =
    "flex items-center justify-center rounded-full border border-white/15 bg-white/[0.07] text-white transition hover:bg-white/15 disabled:opacity-50";

  return (
    <div className={cn("flex flex-col items-center gap-3", compact ? "" : "sm:items-start")}>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={share}
          disabled={busy}
          className="flex h-10 items-center gap-2 rounded-full bg-white px-4 text-[13.5px] font-semibold text-[#0a0b10] transition hover:bg-white/90 disabled:opacity-60"
        >
          <Share2 className="size-4" /> Share
        </button>
        <button type="button" onClick={download} disabled={busy} className={cn(round, "size-10")} aria-label="Download image">
          <Download className="size-4" />
        </button>
        <button type="button" onClick={copy} className={cn(round, "size-10")} aria-label="Copy text">
          {status === "Copied" ? <Check className="size-4" /> : <Copy className="size-4" />}
        </button>
        <a href={x} target="_blank" rel="noopener noreferrer" className={cn(round, "size-10")} aria-label="Post on X">
          <XLogo className="size-3.5" />
        </a>
        <a href={li} target="_blank" rel="noopener noreferrer" className={cn(round, "size-10")} aria-label="Share on LinkedIn">
          <LinkedInLogo className="size-4" />
        </a>
      </div>
      <p className="h-4 text-[12px] text-white/60" aria-live="polite">
        {status ?? (busy ? "Preparing image…" : "")}
      </p>
    </div>
  );
}
