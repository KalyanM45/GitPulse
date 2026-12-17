"use client";

import { siFacebook, siInstagram, siReddit, siThreads, siTiktok, siWhatsapp, siX, siYoutube } from "simple-icons";

import { cn } from "@/lib/utils";

// Simple Icons no longer ships LinkedIn, so its mark is drawn here.
const LINKEDIN =
  "M4.98 3.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5ZM3 9.75h4V21H3V9.75Zm6.5 0h3.8v1.55h.05c.53-1 1.84-2.05 3.78-2.05 4.04 0 4.79 2.66 4.79 6.12V21h-4v-5.02c0-1.2-.02-2.74-1.67-2.74-1.67 0-1.93 1.3-1.93 2.65V21h-4V9.75Z";

export interface Social {
  key: string;
  name: string;
  path: string;
  /** Where to post, with the caption filled in when the site allows it. */
  url: (text: string, link: string) => string;
}

const e = encodeURIComponent;

export const SOCIALS: Social[] = [
  { key: "x", name: "X", path: siX.path, url: (t, l) => `https://x.com/intent/post?text=${e(t)}&url=${e(l)}` },
  { key: "linkedin", name: "LinkedIn", path: LINKEDIN, url: (t, l) => `https://www.linkedin.com/feed/?shareActive=true&text=${e(`${t} ${l}`)}` },
  { key: "instagram", name: "Instagram", path: siInstagram.path, url: () => "https://www.instagram.com/" },
  { key: "tiktok", name: "TikTok", path: siTiktok.path, url: () => "https://www.tiktok.com/upload" },
  { key: "youtube", name: "YouTube Shorts", path: siYoutube.path, url: () => "https://www.youtube.com/upload" },
  { key: "facebook", name: "Facebook", path: siFacebook.path, url: (_t, l) => `https://www.facebook.com/sharer/sharer.php?u=${e(l)}` },
  { key: "threads", name: "Threads", path: siThreads.path, url: (t, l) => `https://www.threads.net/intent/post?text=${e(`${t} ${l}`)}` },
  { key: "reddit", name: "Reddit", path: siReddit.path, url: (t) => `https://www.reddit.com/submit?title=${e(t)}` },
  { key: "whatsapp", name: "WhatsApp", path: siWhatsapp.path, url: (t, l) => `https://wa.me/?text=${e(`${t} ${l}`)}` },
];

export function SocialRow({ onPick, disabled, className }: { onPick: (s: Social) => void; disabled?: boolean; className?: string }) {
  return (
    <div className={cn("flex flex-wrap justify-center gap-2", className)}>
      {SOCIALS.map((s) => (
        <button
          key={s.key}
          type="button"
          onClick={() => onPick(s)}
          disabled={disabled}
          title={`Share on ${s.name}`}
          aria-label={`Share on ${s.name}`}
          className={cn(
            "flex size-9 items-center justify-center rounded-full border border-hairline bg-glass text-ink-2 transition-colors",
            "hover:bg-white/10 hover:text-ink disabled:opacity-40",
          )}
        >
          <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden>
            <path d={s.path} />
          </svg>
        </button>
      ))}
    </div>
  );
}
