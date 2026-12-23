import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * What a panel shows when it has no data yet: a small moving picture of what will
 * be there, a title and a line saying when. `kept` and `clear` are the good kind of
 * empty (nobody left, nothing waiting) and are green.
 *
 * The motion is CSS (globals.css, `.ea-*`). Every picture is complete when still, so
 * it also works with motion turned off.
 */
export type EmptyArtName = "stars" | "kept" | "clear" | "chart" | "people" | "search" | "list" | "locked" | "clock";

const STAR = "M0-15 4.4-4.9 15.3-4 7 3.2 9.6 14 0 8.2-9.6 14-7 3.2-15.3-4-4.4-4.9Z";
const DOTS = [
  [-38, -14], [-27, -27], [-6, -34], [18, -30], [35, -18], [40, 6], [-42, 8], [28, 25], [-29, 25],
] as const;

function Burst() {
  return DOTS.map(([x, y], i) => (
    <g key={i} transform={`translate(${x} ${y})`}>
      <g className="ea-burst" style={{ "--ea-x": `${-x}px`, "--ea-y": `${-y}px`, animationDelay: `${i * 35}ms` } as CSSProperties}>
        {i % 3 === 0 ? (
          <rect x="-1.8" y="-1.8" width="3.6" height="3.6" rx="0.8" transform="rotate(25)" className="fill-indigo-lift" />
        ) : (
          <circle r={i % 2 ? 1.6 : 2.1} className={i % 2 ? "fill-positive" : "fill-warning"} />
        )}
      </g>
    </g>
  ));
}

function Person({ x, delay, faint }: { x: number; delay: number; faint?: boolean }) {
  return (
    <g transform={`translate(${x} 0)`}>
      <g className="ea-bob" style={{ animationDelay: `${delay}ms` }}>
        <circle r="15" className={cn("fill-elevated", faint ? "stroke-hairline-strong" : "stroke-indigo-lift")} />
        <circle cy="-3.5" r="4.2" className={faint ? "fill-ink-3/60" : "fill-indigo-lift"} />
        <path d="M-7.5 8.5a7.5 6.2 0 0 1 15 0" className={faint ? "fill-ink-3/60" : "fill-indigo-lift"} />
      </g>
    </g>
  );
}

const ART: Record<EmptyArtName, ReactNode> = {
  stars: (
    <>
      <ellipse rx="42" ry="17" transform="rotate(-14)" className="fill-none stroke-hairline-strong" strokeDasharray="2 5" />
      <g className="ea-float">
        <path d={STAR} className="fill-indigo-lift/15 stroke-indigo-lift" strokeWidth="1.6" strokeLinejoin="round" />
      </g>
      {[[-37, -15, 0.3], [34, -22, 0.36], [39, 13, 0.22], [-28, 22, 0.24]].map(([x, y, s], i) => (
        <g key={i} transform={`translate(${x} ${y}) scale(${s})`}>
          <path d={STAR} className="ea-twinkle fill-indigo-lift" style={{ animationDelay: `${i * 550}ms` }} />
        </g>
      ))}
    </>
  ),
  kept: (
    <>
      <circle r="22" className="ea-ring fill-none stroke-positive" />
      <Burst />
      <g className="ea-pop">
        <circle r="22" className="fill-positive/12 stroke-positive/50" />
        <path d={STAR} transform="scale(0.86)" className="fill-positive" />
      </g>
    </>
  ),
  clear: (
    <>
      <circle r="22" className="ea-ring fill-none stroke-positive" />
      <g className="ea-pop">
        <circle r="22" className="fill-positive/12 stroke-positive/50" />
        <path d="M-8.5 0.5-2.5 6.5 9-6" pathLength={1} className="ea-draw fill-none stroke-positive" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </>
  ),
  chart: (
    <>
      {[14, 22, 17, 30, 25, 38, 46].map((h, i) => (
        <rect
          key={i}
          x={-42 + i * 12.5}
          y={24 - h}
          width="8"
          height={h}
          rx="2"
          className={cn("ea-grow", i > 4 ? "fill-indigo-lift" : "fill-ink-3/35")}
          style={{ animationDelay: `${i * 130}ms` }}
        />
      ))}
      <path d="M-46 28H46" className="stroke-hairline-strong" strokeLinecap="round" />
    </>
  ),
  people: (
    <>
      <Person x={-27} delay={300} faint />
      <Person x={27} delay={600} faint />
      <Person x={0} delay={0} />
    </>
  ),
  search: (
    <>
      {[-17, 0, 17].map((y, i) => (
        <g key={y}>
          <circle cx="-36" cy={y} r="4.5" className="fill-ink-3/35" />
          <rect x="-26" y={y - 3} width={[58, 44, 52][i]} height="6" rx="3" className="fill-ink-3/25" />
        </g>
      ))}
      <g className="ea-sweep">
        <circle r="12" className="fill-surface/80 stroke-indigo-lift" strokeWidth="2.4" />
        <path d="m8.8 8.8 8 8" className="stroke-indigo-lift" strokeWidth="3" strokeLinecap="round" />
      </g>
    </>
  ),
  list: (
    <>
      {[-20, 0, 20].map((y, i) => (
        <g key={y} className="ea-slide" style={{ animationDelay: `${i * 220}ms` }}>
          <rect x="-42" y={y - 8} width="84" height="16" rx="4" className="fill-elevated stroke-hairline-strong" />
          <circle cx="-33" cy={y} r="3" className={i === 0 ? "fill-indigo-lift" : "fill-ink-3/50"} />
          <rect x="-25" y={y - 2} width={[46, 34, 40][i]} height="4" rx="2" className="fill-ink-3/35" />
        </g>
      ))}
    </>
  ),
  locked: (
    <>
      <circle r="22" className="ea-ring fill-none stroke-indigo-lift" />
      <path d="M-7-3v-6a7 7 0 0 1 14 0v6" className="fill-none stroke-indigo-lift" strokeWidth="2.4" />
      <rect x="-13" y="-4" width="26" height="20" rx="4" className="fill-elevated stroke-indigo-lift" strokeWidth="1.6" />
      <circle cy="6" r="2.6" className="fill-indigo-lift" />
    </>
  ),
  clock: (
    <>
      <circle r="22" className="ea-ring fill-none stroke-indigo-lift" />
      <circle r="22" className="fill-elevated stroke-hairline-strong" />
      {[0, 90, 180, 270].map((a) => (
        <path key={a} d="M0-18v3" transform={`rotate(${a})`} className="stroke-ink-3" strokeLinecap="round" />
      ))}
      <path d="M0 0 7 5" className="stroke-ink-2" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M0 0V-13" className="ea-spin stroke-indigo-lift" strokeWidth="2.4" strokeLinecap="round" />
      <circle r="2.4" className="fill-indigo-lift" />
    </>
  ),
};

export function EmptyArt({ name, className }: { name: EmptyArtName; className?: string }) {
  return (
    <svg viewBox="-50 -40 100 80" aria-hidden className={cn("h-20 w-[100px] shrink-0 overflow-visible", className)}>
      {ART[name]}
    </svg>
  );
}

/** Fills a panel's body, under its header. */
export function Empty({
  art = "chart",
  title,
  children,
  compact,
  className,
}: {
  art?: EmptyArtName;
  title: string;
  children?: ReactNode;
  /** Picture beside the text, for short panels. */
  compact?: boolean;
  className?: string;
}) {
  const good = art === "kept" || art === "clear";
  return (
    <div
      className={cn(
        "mx-6 mb-6 flex flex-1 items-center justify-center rounded-[8px] px-6 py-7",
        good
          ? "bg-[radial-gradient(closest-side,color-mix(in_srgb,var(--color-positive)_9%,transparent),transparent)]"
          : "bg-[radial-gradient(closest-side,color-mix(in_srgb,var(--color-indigo-lift)_6%,transparent),transparent)]",
        compact ? "gap-6 max-sm:flex-col max-sm:gap-4 max-sm:text-center" : "min-h-56 flex-col gap-4 text-center",
        className,
      )}
    >
      <EmptyArt name={art} />
      <div className="max-w-sm">
        <p className="text-[14px] font-medium text-ink">{title}</p>
        {children && <div className="mt-1 text-[13px] leading-relaxed text-ink-3">{children}</div>}
      </div>
    </div>
  );
}
