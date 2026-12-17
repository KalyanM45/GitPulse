"use client";

import { motion, useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";

/**
 * The hero's product preview, drawn in the app's own style. It is an
 * illustration of the interface, not a live view: the figures are
 * representative. The traffic chart carries the pitch: GitHub's 14-day window
 * on the right, the history GitPulse keeps on the left.
 */

const ease = [0.16, 1, 0.3, 1] as const;

/** Small seeded generator, so the server and the browser draw the same bars. */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

const DAYS = 56;
const WINDOW = 14;
const TRAFFIC = (() => {
  const rand = seeded(7);
  return Array.from({ length: DAYS }, (_, i) => {
    const trend = 0.35 + (i / DAYS) * 0.4;
    const weekly = i % 7 === 5 || i % 7 === 6 ? 0.7 : 1;
    const spike = i === 23 ? 1.9 : i === 41 ? 1.5 : 1;
    return Math.min(1, trend * weekly * spike * (0.75 + rand() * 0.5));
  });
})();

function Spark({ points, delay }: { points: number[]; delay: number }) {
  const max = Math.max(...points);
  const min = Math.min(...points);
  const d = points
    .map((v, i) => `${(i / (points.length - 1)) * 100},${28 - ((v - min) / (max - min || 1)) * 24}`)
    .join(" ");
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="h-6 w-full">
      <motion.polyline
        points={d}
        fill="none"
        stroke="#ff8b3e"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
        initial={{ pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 1.4, delay, ease }}
      />
    </svg>
  );
}

function Kpi({
  label,
  value,
  change,
  points,
  delay,
}: {
  label: string;
  value: string;
  change: string;
  points: number[];
  delay: number;
}) {
  return (
    <div className="min-w-0 px-4 py-3">
      <p className="text-[11px] text-ink-3">{label}</p>
      <p className="figure mt-1 text-[20px] leading-none font-medium text-ink">{value}</p>
      <p className="mt-1 font-mono text-[10px] text-positive">{change}</p>
      <div className="mt-2">
        <Spark points={points} delay={delay} />
      </div>
    </div>
  );
}

function TrafficChart({ reduce }: { reduce: boolean | null }) {
  const split = DAYS - WINDOW;
  return (
    <div className="px-4 pt-3 pb-4">
      <div className="flex items-baseline justify-between">
        <p className="text-[12px] font-medium text-ink">Repository views</p>
        <p className="font-mono text-[10px] text-ink-3">last 8 weeks</p>
      </div>

      <div className="relative mt-3">
        {/* The window GitHub itself shows. */}
        <div
          className="absolute inset-y-0 right-0 rounded-[4px] border border-dashed border-hairline-strong bg-white/[0.015]"
          style={{ width: `${(WINDOW / DAYS) * 100}%` }}
        />
        <div className="relative flex h-36 items-end gap-[2px] px-[2px]">
          {TRAFFIC.map((v, i) => (
            <motion.span
              key={i}
              className={cn("flex-1 origin-bottom rounded-t-[1.5px]", i < split ? "bg-indigo-2" : "bg-ink-3/70")}
              style={{ height: `${Math.max(6, v * 100)}%` }}
              initial={reduce ? false : { scaleY: 0 }}
              animate={{ scaleY: 1 }}
              transition={{ duration: 0.6, delay: 0.5 + i * 0.012, ease }}
            />
          ))}
        </div>
      </div>

      <div className="mt-2 flex font-mono text-[9.5px] text-ink-3">
        <span className="flex items-center gap-1.5" style={{ width: `${(split / DAYS) * 100}%` }}>
          <span className="size-1.5 rounded-[2px] bg-indigo-2" />
          Only in GitPulse
        </span>
        <span className="flex flex-1 items-center justify-end gap-1.5 whitespace-nowrap">
          <span className="size-1.5 rounded-[2px] bg-ink-3/70" />
          GitHub&apos;s 14 days
        </span>
      </div>
    </div>
  );
}

const FEED: { who: string; what: string; when: string; tone: "pos" | "neg" | "star" }[] = [
  { who: "lindqvist", what: "followed you", when: "2h", tone: "pos" },
  { who: "mkaur-dev", what: "starred pulse-cli", when: "5h", tone: "star" },
  { who: "tobiasr", what: "unfollowed you", when: "1d", tone: "neg" },
  { who: "anaya.s", what: "followed you again", when: "2d", tone: "pos" },
  { who: "j-okafor", what: "forked pulse-cli", when: "3d", tone: "star" },
  { who: "hsuzuki", what: "followed you", when: "4d", tone: "pos" },
];

function Feed() {
  return (
    <div className="px-4 pt-3 pb-3">
      <p className="text-[12px] font-medium text-ink">Audience</p>
      <ul className="mt-2 divide-y divide-hairline">
        {FEED.map((f, i) => (
          <motion.li
            key={f.who}
            initial={{ opacity: 0, x: -6 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.5, delay: 1.1 + i * 0.12, ease }}
            className="flex items-center gap-2.5 py-2"
          >
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                f.tone === "pos" ? "bg-positive" : f.tone === "neg" ? "bg-negative" : "bg-indigo-lift",
              )}
            />
            <span className="truncate text-[11.5px] text-ink-2">
              <span className="text-ink">@{f.who}</span> {f.what}
            </span>
            <span className="ml-auto font-mono text-[10px] text-ink-3">{f.when}</span>
          </motion.li>
        ))}
      </ul>
    </div>
  );
}

export function DashboardMockup({ className }: { className?: string }) {
  const reduce = useReducedMotion();

  return (
    <motion.div
      initial={reduce ? false : { opacity: 0, y: 24 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 1, ease, delay: 0.15 }}
      className={cn(
        "relative overflow-hidden rounded-[12px] border border-hairline-strong bg-surface",
        "shadow-[0_40px_120px_-40px_rgba(0,0,0,0.9)]",
        className,
      )}
      aria-label="Preview of the GitPulse dashboard"
      role="img"
    >
      {/* Window bar */}
      <div className="flex items-center gap-3 border-b border-hairline bg-base/60 px-4 py-2.5">
        <div className="flex gap-1.5">
          <span className="size-2.5 rounded-full bg-hairline-strong" />
          <span className="size-2.5 rounded-full bg-hairline-strong" />
          <span className="size-2.5 rounded-full bg-hairline-strong" />
        </div>
        <div className="flex gap-4 text-[11.5px]">
          <span className="text-ink">Overview</span>
          <span className="text-ink-3">Audience</span>
          <span className="hidden text-ink-3 sm:inline">Repositories</span>
        </div>
        <span className="ml-auto flex items-center gap-1.5 font-mono text-[10px] text-ink-3">
          <span className="size-1.5 rounded-full bg-positive" />
          synced 4 min ago
        </span>
      </div>

      {/* KPI strip, ruled like the app's */}
      <div className="grid grid-cols-3 divide-x divide-hairline border-b border-hairline">
        <Kpi label="Followers" value="1,217" change="+24 this month" points={[3, 4, 4, 5, 6, 6, 7, 8, 8, 9]} delay={0.4} />
        <Kpi label="Stars" value="3,482" change="+112 this month" points={[2, 3, 3, 4, 6, 7, 7, 8, 9, 10]} delay={0.5} />
        <Kpi label="Repo views" value="18.9K" change="+31% vs prior" points={[4, 3, 5, 4, 6, 5, 7, 6, 9, 8]} delay={0.6} />
      </div>

      <div className="grid sm:grid-cols-[1.45fr_1fr] sm:divide-x sm:divide-hairline">
        <TrafficChart reduce={reduce} />
        <div className="border-t border-hairline sm:border-t-0">
          <Feed />
        </div>
      </div>
    </motion.div>
  );
}
