"use client";

import { useEffect, useRef } from "react";
import { loadPics, loadType, type Look } from "@/lib/rank-art/browser";
import { COLORS, SETTLED, SIZES, draw, type Art, type Pics } from "@/lib/rank-art/draw";
import { cn } from "@/lib/utils";

/** The card, moving. A new colour carries on where it was; anything else plays from
 *  the start. Still for people who prefer less motion. */
export function LiveCard({ art, look, label, className, replay = 0 }: { art: Art; look: Look; label: string; className?: string; replay?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { style, color, size } = look;
  const run = useRef<{ of: string; art: Art; start: number }>(null);

  useEffect(() => {
    const el = ref.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let pics: Pics = {};
    let ready = false;
    const of = `${style} ${size} ${replay}`;
    let seen = true;
    let gone = false;
    const paint = (now: number) => {
      if (gone) return;
      if (run.current?.of !== of || run.current.art !== art) run.current = { of, art, start: now };
      const start = run.current.start;
      // As sharp as the screen, no sharper.
      const w = Math.round(Math.min(el.clientWidth * Math.min(devicePixelRatio || 1, 2), 2400));
      if (w && el.width !== w) {
        el.width = w;
        el.height = Math.round((w * SIZES[size].h) / SIZES[size].w);
      }
      if (w) draw(ctx, art, pics, { style, color, size }, still ? SETTLED : (now - start) / 1000, el.width / SIZES[size].w);
      if (!still && seen) raf = requestAnimationFrame(paint);
    };
    const watch = new IntersectionObserver(([e]) => {
      const back = e.isIntersecting && !seen;
      seen = e.isIntersecting;
      if (back && !still && ready) raf = requestAnimationFrame(paint);
    });
    const resize = new ResizeObserver(() => still && ready && paint(performance.now()));
    const begin = () => {
      if (gone) return;
      ready = true;
      watch.observe(el);
      resize.observe(el);
      raf = requestAnimationFrame(paint);
    };
    // Without its own type the card still shows, in the browser's.
    void Promise.all([loadPics(art, { style, color, size }).then((p) => (pics = p)), loadType().catch(() => {})]).then(begin);
    return () => {
      gone = true;
      cancelAnimationFrame(raf);
      watch.disconnect();
      resize.disconnect();
    };
  }, [art, style, color, size, replay]);

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label={label}
      className={cn("block w-full rounded-panel", className)}
      style={{ background: COLORS[color].metal[0], aspectRatio: `${SIZES[size].w} / ${SIZES[size].h}` }}
    />
  );
}
