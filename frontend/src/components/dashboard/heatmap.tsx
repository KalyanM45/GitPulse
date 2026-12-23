"use client";

import { motion, useReducedMotion } from "framer-motion";
import { useMemo } from "react";
import { Empty } from "@/components/ui/empty";
import { Tooltip } from "@/components/ui/overlays";
import { Skeleton } from "@/components/ui/primitives";
import { HEAT as FILL } from "@/lib/chart-palette";
import { dayLabel } from "@/lib/format";
import type { ContributionWeek } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Width of the weekday label column, in px. */
const LABEL_W = 28;
/** Every other day labelled, as GitHub does: rows run Sunday (0) to Saturday (6). */
const WEEKDAYS = ["", "Mon", "", "Wed", "", "Fri", ""];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Five buckets, quantile-ish against the year's own max — matches GitHub's feel. */
function level(count: number, max: number): number {
  if (count === 0) return 0;
  if (max <= 4) return Math.min(4, count);
  const r = count / max;
  if (r <= 0.25) return 1;
  if (r <= 0.5) return 2;
  if (r <= 0.75) return 3;
  return 4;
}

export function ContributionHeatmap({
  weeks,
  loading,
}: {
  weeks: ContributionWeek[] | undefined;
  loading?: boolean;
}) {
  const reduce = useReducedMotion();

  const { max, monthLabels } = useMemo(() => {
    if (!weeks?.length) return { max: 0, monthLabels: [] as { i: number; label: string }[] };

    let m = 0;
    for (const w of weeks) for (const d of w.contributionDays) m = Math.max(m, d.contributionCount);

    // One label per month, placed at the first week that month appears in.
    const labels: { i: number; label: string }[] = [];
    let lastMonth = -1;
    weeks.forEach((w, i) => {
      const first = w.contributionDays[0];
      if (!first) return;
      const month = new Date(first.date).getUTCMonth();
      if (month !== lastMonth) {
        labels.push({ i, label: MONTHS[month] });
        lastMonth = month;
      }
    });

    return { max: m, monthLabels: labels };
  }, [weeks]);

  if (loading) {
    return (
      <div className="px-6 pb-6">
        <Skeleton className="h-[180px] w-full" />
      </div>
    );
  }

  if (!weeks?.length) {
    return (
      <Empty compact title="No contributions recorded for this year">Run a sync to fill this in.</Empty>
    );
  }

  const n = weeks.length;
  return (
    <div className="px-6 pb-6">
      {/* Cells size to the panel: the year fills the width at any screen size instead
          of sitting at a fixed 12px in the left half. Below ~13px a cell the grid
          stops shrinking and scrolls sideways instead. */}
      {/* Focusable, so the calendar can be scrolled sideways from the keyboard. */}
      <div
        tabIndex={0}
        role="region"
        aria-label="Contribution calendar"
        className="overflow-x-auto rounded-md pb-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-lift"
      >
        <div style={{ minWidth: LABEL_W + 3 + n * 13 }}>
          {/* Month ruler, aligned to the week columns */}
          <div className="relative mb-1.5 h-4" style={{ marginLeft: LABEL_W + 3 }}>
            {monthLabels.map(({ i, label }) => (
              <span
                key={`${label}-${i}`}
                className="absolute text-[11px] text-ink-3"
                style={{ left: `calc((100% + 3px) * ${i / n})` }}
              >
                {label}
              </span>
            ))}
          </div>

          <div
            className="grid gap-[3px]"
            style={{
              gridTemplateColumns: `${LABEL_W}px repeat(${n}, minmax(0, 1fr))`,
              gridTemplateRows: "repeat(7, auto)",
              gridAutoFlow: "column",
            }}
          >
            {WEEKDAYS.map((d, di) => (
              <span key={`wd-${di}`} className="flex items-center text-[10.5px] leading-none text-ink-3">
                {d}
              </span>
            ))}
            {weeks.map((week, wi) =>
              Array.from({ length: 7 }).map((_, di) => {
                const day = week.contributionDays.find((d) => d.weekday === di);
                if (!day) return <span key={`${wi}-${di}`} className="aspect-square w-full" />;

                const lv = level(day.contributionCount, max);
                return (
                  <Tooltip
                    key={`${wi}-${di}`}
                    content={
                      <span>
                        <span className="font-medium text-ink">{day.contributionCount}</span>{" "}
                        {day.contributionCount === 1 ? "contribution" : "contributions"} · {dayLabel(day.date)}
                      </span>
                    }
                  >
                    <motion.span
                      role="img"
                      aria-label={`${day.contributionCount} ${day.contributionCount === 1 ? "contribution" : "contributions"} on ${dayLabel(day.date)}`}
                      className={cn(
                        "aspect-square w-full rounded-[3px] outline-none",
                        "transition-[transform,box-shadow] duration-150",
                        "hover:scale-125 hover:shadow-[0_0_12px_-2px_rgba(129,140,248,0.9)]",
                        "focus-visible:ring-2 focus-visible:ring-indigo-lift",
                      )}
                      style={{ background: FILL[lv] }}
                      initial={reduce ? false : { opacity: 0, scale: 0.5 }}
                      animate={{ opacity: 1, scale: 1 }}
                      transition={{
                        duration: 0.3,
                        delay: Math.min(wi * 0.008, 0.5),
                        ease: [0.16, 1, 0.3, 1],
                      }}
                    />
                  </Tooltip>
                );
              }),
            )}
          </div>
        </div>
      </div>

      {/* Legend */}
      <div className="mt-4 flex items-center justify-end gap-2 text-[11px] text-ink-3">
        <span>Less</span>
        {FILL.map((f, i) => (
          <span key={i} className="size-3 rounded-[3px]" style={{ background: f }} />
        ))}
        <span>More</span>
      </div>
    </div>
  );
}
