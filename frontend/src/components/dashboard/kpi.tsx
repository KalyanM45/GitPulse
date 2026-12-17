"use client";

import { type LucideIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/primitives";
import { Tooltip } from "@/components/ui/overlays";
import { compact, comma } from "@/lib/format";
import { usePrefs } from "@/lib/prefs";
import { cn } from "@/lib/utils";

export interface Kpi {
  label: string;
  value: number | undefined;
  /** Kept for callers; the strip no longer draws icons. */
  icon?: LucideIcon;
  hint?: string;
  /** Rendered under the value — must be a real, derived figure, never a guess. */
  sub?: string;
  /** The change itself ("+413", "−12%"), drawn in front of `sub` in green or red. */
  change?: string;
  /** Recorded points over the range, oldest first. Drawn only with 2+ points. */
  spark?: number[];
  tone?: "brand" | "positive" | "negative";
}

function changeTone(change: string) {
  if (change.startsWith("+")) return "text-positive";
  if (change.startsWith("−") || change.startsWith("-")) return "text-negative";
  return "text-ink-2";
}

/** A shape, not a chart: no axes, scaled to its own min and max. */
function KpiSpark({ values }: { values: number[] }) {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  const pts = values
    .map((v, i) => `${((i / (values.length - 1)) * 72).toFixed(1)},${(22 - ((v - lo) / span) * 20).toFixed(1)}`)
    .join(" ");
  return (
    <svg viewBox="0 0 72 24" className="h-6 w-[72px] shrink-0" aria-hidden preserveAspectRatio="none">
      <polyline
        points={pts}
        fill="none"
        stroke="var(--color-indigo-lift)"
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export function KpiCard({ kpi, loading }: { kpi: Kpi; loading?: boolean }) {
  const { prefs } = usePrefs();
  const fmt = prefs.exactNumbers ? comma : compact;
  const spark = kpi.spark && kpi.spark.length > 1 && new Set(kpi.spark).size > 1 ? kpi.spark : null;

  return (
    <div className="min-w-0 bg-surface px-5 py-4">
      <span className="text-[12.5px] text-ink-3">{kpi.label}</span>

      <div className="mt-2 flex items-end justify-between gap-3">
        {loading ? (
          <Skeleton className="h-7 w-24" />
        ) : kpi.value === undefined ? (
          <span className="figure inline-block text-[26px] leading-none text-ink-3">—</span>
        ) : (
          <Tooltip content={comma(kpi.value)}>
            <span
              className={cn(
                "figure inline-block min-w-0 cursor-default truncate leading-none font-medium text-ink",
                // Exact figures in the millions don't fit a narrow cell at full size.
                fmt(kpi.value).length > 8 ? "text-[20px]" : "text-[26px]",
              )}
            >
              {fmt(kpi.value)}
            </span>
          </Tooltip>
        )}
        {!loading && spark && <KpiSpark values={spark} />}
      </div>

      {(kpi.sub || kpi.change) && !loading && (
        <p className="mt-2 text-[12px] leading-snug text-ink-3">
          {kpi.change && <span className={cn("figure font-medium", changeTone(kpi.change))}>{kpi.change}</span>}
          {kpi.change && kpi.sub ? " " : null}
          {kpi.sub}
        </p>
      )}
    </div>
  );
}

/**
 * One strip, cells split by 1px lines (the grid gap shows the line colour
 * behind them). Reads as a single instrument rather than a row of cards.
 */
export function KpiGrid({ kpis, loading, fourUp }: { kpis: Kpi[]; loading?: boolean; fourUp?: boolean }) {
  return (
    <div
      className={cn(
        "grid gap-px overflow-hidden rounded-panel border border-hairline bg-hairline",
        // An odd last cell on two columns spans the row, so no empty slot shows.
        "grid-cols-1 sm:grid-cols-2 sm:[&>*:last-child:nth-child(odd)]:col-span-2",
        fourUp ? "xl:grid-cols-4" : "lg:grid-cols-[repeat(auto-fit,minmax(170px,1fr))] lg:[&>*:last-child:nth-child(odd)]:col-span-1",
        fourUp && "xl:[&>*:last-child:nth-child(odd)]:col-span-1",
      )}
    >
      {kpis.map((k) => (
        <KpiCard key={k.label} kpi={k} loading={loading} />
      ))}
    </div>
  );
}
