"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip as RTooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Empty } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/primitives";
import { ACCENT, CHART_INK, RAMP_6, SERIES } from "@/lib/chart-palette";
import { bytes, comma, compact, dayLabel, monthLabel, parseApiDate } from "@/lib/format";
import type { ContributionYearSummary, StarPoint } from "@/lib/types";

export const SURFACE = "#0B0F14";

/* ── Shared chrome ─────────────────────────────────────────────────────────── */

/**
 * How many category ticks to skip between labels, for about `target` labels.
 *
 * Left to itself (minTickGap / "preserveEnd"), Recharts measures every tick label
 * in the DOM to see which fit, and each measurement forces a page layout. On a
 * daily axis that is hundreds of layouts per chart, twice (axis and grid): about
 * 7 seconds of a frozen page on the Overview. A fixed interval skips measuring.
 */
export function useTickInterval(count: number, target = 7) {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const m = window.matchMedia("(max-width: 640px)");
    const on = () => setNarrow(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  const want = narrow ? Math.min(4, target) : target;
  return Math.max(0, Math.ceil(count / want) - 1);
}

/**
 * Grid props: horizontal lines only. Recharts works out the vertical lines'
 * positions even when they're off, re-measuring every x label (seconds on daily
 * data): an empty generator skips that.
 */
export const gridProps = {
  stroke: CHART_INK.grid,
  vertical: false,
  verticalCoordinatesGenerator: () => [],
} as const;

export const axisProps = {
  stroke: CHART_INK.axis,
  tick: { fill: CHART_INK.axis, fontSize: 11 },
  tickLine: false,
  axisLine: false,
} as const;

interface TipRow {
  label: string;
  value: string;
  color?: string;
}

export function TipBox({ title, rows }: { title: string; rows: TipRow[] }) {
  return (
    <div className="rounded-xl border border-hairline bg-elevated/95 px-3 py-2.5 shadow-2xl backdrop-blur-xl">
      <p className="mb-1.5 text-[11px] font-medium text-ink">{title}</p>
      <div className="space-y-1">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center gap-3 text-[11px]">
            {r.color && (
              <span
                className="size-2 shrink-0 rounded-[3px]"
                style={{ background: r.color }}
                aria-hidden
              />
            )}
            {/* Text wears text tokens — never the series colour. */}
            <span className="text-ink-3">{r.label}</span>
            <span className="tnum ml-auto font-medium text-ink-2">{r.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Legend — always present for ≥2 series, so identity is never colour-alone. */
export function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-5 gap-y-2 px-6 pb-5">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-2 text-[12px] text-ink-3">
          <span
            className="size-2.5 rounded-[3px]"
            style={{ background: i.color }}
            aria-hidden
          />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

/* ── Contributions by year — stacked bar ────────────────────────────────────
   Discrete years × four contribution types. Stacked (not dual-axis, not grouped
   lines): the question is "how much, split how", and the total matters. */

const STACK = [
  { key: "total_commits" as const, label: "Commits", color: SERIES.commits },
  { key: "total_reviews" as const, label: "Reviews", color: SERIES.reviews },
  { key: "total_issues" as const, label: "Issues", color: SERIES.issues },
  { key: "total_prs" as const, label: "Pull requests", color: SERIES.prs },
];

export function ContributionsByYear({
  years,
  loading,
}: {
  years: ContributionYearSummary[] | undefined;
  loading?: boolean;
}) {
  const data = useMemo(() => (years ? [...years].sort((a, b) => a.year - b.year) : []), [years]);

  if (loading) return <Skeleton className="mx-6 mb-6 h-64" />;
  if (!data.length)
    return <Empty title="No contributions yet">Your years on GitHub show here after the next sync.</Empty>;

  return (
    <>
      <div className="h-64 min-w-0 px-3">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
            <CartesianGrid
              stroke={CHART_INK.grid}
              strokeDasharray="0"
              vertical={false}
            />
            <XAxis dataKey="year" {...axisProps} />
            <YAxis {...axisProps} width={44} tickFormatter={(v: number) => compact(v)} />
            <RTooltip
              cursor={{ fill: "rgba(255,255,255,0.035)" }}
              content={({ active, payload, label }) => {
                if (!active || !payload?.length) return null;
                const total = payload.reduce((s, p) => s + (Number(p.value) || 0), 0);
                return (
                  <TipBox
                    title={String(label)}
                    rows={[
                      ...payload.map((p) => ({
                        label: String(p.name),
                        value: comma(Number(p.value)),
                        color: String(p.color),
                      })),
                      { label: "Total", value: comma(total) },
                    ]}
                  />
                );
              }}
            />
            {STACK.map((s, i) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                name={s.label}
                stackId="c"
                fill={s.color}
                /* 2px surface gap between stacked segments — they must not touch. */
                stroke={SURFACE}
                strokeWidth={2}
                /* Round only the top of the stack, anchored to the baseline. */
                radius={i === STACK.length - 1 ? [4, 4, 0, 0] : undefined}
                isAnimationActive
                animationDuration={700}
                animationEasing="ease-out"
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <Legend items={STACK.map((s) => ({ label: s.label, color: s.color }))} />
    </>
  );
}

/* ── Language distribution — donut ──────────────────────────────────────────
   Slices are ordered by share, so this is a magnitude job: one hue, light→dark.
   Eight competing brand hues would not survive a CVD check; the labels carry
   identity instead. Anything past the top 6 folds into "Other" — never a
   generated 9th hue. */

export function LanguageDonut({
  languages,
  loading,
  by = "bytes",
}: {
  languages: { name: string; bytes?: number; count?: number }[] | undefined;
  loading?: boolean;
  /** bytes: share of code. count: share of repositories (each counted by its main language). */
  by?: "bytes" | "count";
}) {
  const { slices, total } = useMemo(() => {
    if (!languages?.length) return { slices: [], total: 0 };
    const val = (l: { bytes?: number; count?: number }) => l[by] ?? 0;
    // An "Other" from the server always goes last, folded into ours.
    const sorted = languages.filter((l) => l.name !== "Other").sort((a, b) => val(b) - val(a));
    const t = languages.reduce((s, l) => s + val(l), 0);

    const top = sorted.slice(0, 6);
    const restTotal = t - top.reduce((s, l) => s + val(l), 0);
    const out = top.map((l) => ({ name: l.name, bytes: val(l) }));
    if (restTotal > 0) out.push({ name: "Other", bytes: restTotal });
    return { slices: out, total: t };
  }, [languages, by]);

  if (loading) return <Skeleton className="mx-6 mb-6 h-64" />;
  if (!slices.length)
    return <Empty title="No languages yet">They show once a repository has code in it.</Empty>;

  const pct = (b: number) => (total ? `${((b / total) * 100).toFixed(1)}%` : "—");

  const named = languages?.filter((l) => l.name !== "Other").length ?? 0;
  const lead = slices[0];

  return (
    // Fills the panel's height: in the Overview it sits beside a taller list, so the
    // ring and legend centre in the space and a summary row closes the card at the
    // bottom instead of leaving it empty.
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="flex flex-1 flex-col items-center justify-center gap-8 px-6 pb-6 sm:flex-row sm:gap-10 xl:gap-6 2xl:gap-10">
        <div className="relative size-48 shrink-0 xl:size-36 2xl:size-52">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={slices}
                dataKey="bytes"
                nameKey="name"
                cx="50%"
                cy="50%"
                innerRadius="64%"
                outerRadius="96%"
                paddingAngle={slices.length > 1 ? 2 : 0} /* the 2px surface gap, in polar form */
                stroke={SURFACE}
                strokeWidth={slices.length > 1 ? 2 : 0}
                isAnimationActive
                animationDuration={800}
              >
                {slices.map((_, i) => (
                  <Cell key={i} fill={RAMP_6[Math.min(i, RAMP_6.length - 1)]} />
                ))}
              </Pie>
              <RTooltip
                content={({ active, payload }) => {
                  if (!active || !payload?.length) return null;
                  const p = payload[0];
                  const b = Number(p.value);
                  return (
                    <TipBox
                      title={String(p.name)}
                      rows={[
                        { label: "Share", value: pct(b) },
                        by === "count"
                          ? { label: "Repositories", value: String(b) }
                          : { label: "Size", value: bytes(b) },
                      ]}
                    />
                  );
                }}
              />
            </PieChart>
          </ResponsiveContainer>

          {/* Hero number in the hole — the donut's total, so the ring isn't the only readout. */}
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
            <span className="tnum text-xl font-semibold text-ink">{named}</span>
            <span className="text-[10px] tracking-wide text-ink-3 uppercase">{named === 1 ? "language" : "languages"}</span>
          </div>
        </div>

        {/* Direct labels with a share bar each — identity and value, never colour alone. */}
        <ul className="w-full min-w-0 flex-1 space-y-3">
          {slices.map((s, i) => {
            const color = RAMP_6[Math.min(i, RAMP_6.length - 1)];
            const share = total ? (s.bytes / total) * 100 : 0;
            return (
              <li key={s.name} className="min-w-0">
                <div className="flex items-center gap-2.5 text-[12.5px]">
                  <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: color }} aria-hidden />
                  <span className="truncate text-ink-2">{s.name}</span>
                  <span className="tnum ml-auto shrink-0 text-ink-3">
                    {by === "count" && <span className="mr-2 xl:max-2xl:hidden">{comma(s.bytes)}</span>}
                    <span className="text-ink-2">{pct(s.bytes)}</span>
                  </span>
                </div>
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/[0.05]">
                  <div className="h-full rounded-full" style={{ width: `${Math.max(share, 1.5)}%`, background: color }} />
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Summary row, closing the card. */}
      <dl className="grid grid-cols-3 divide-x divide-hairline border-t border-hairline">
        <SummaryCell label={by === "count" ? "Repositories" : "Code"} value={by === "count" ? comma(total) : bytes(total)} />
        <SummaryCell label="Main language" value={lead?.name === "Other" ? "Mixed" : (lead?.name ?? "—")} />
        <SummaryCell label="Its share" value={lead ? pct(lead.bytes) : "—"} />
      </dl>
    </div>
  );
}

function SummaryCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 px-5 py-3.5">
      <dt className="text-[11.5px] text-ink-3">{label}</dt>
      <dd className="tnum mt-0.5 truncate text-[14px] font-medium text-ink">{value}</dd>
    </div>
  );
}

/* ── Star history — single-series area ──────────────────────────────────────
   One series ⇒ no legend box; the panel title names it. */

export function StarHistory({
  points,
  loading,
}: {
  points: StarPoint[] | undefined;
  loading?: boolean;
}) {
  if (loading) return <Skeleton className="h-48 w-full" />;

  if (!points || points.length < 2) {
    return (
      <Empty art="stars" title="The star chart starts soon" className="mx-0 mb-0">
        It needs at least two syncs to draw.
      </Empty>
    );
  }

  return <StarHistoryChart points={points} />;
}

const DAY_MS = 86_400_000;

function StarHistoryChart({ points }: { points: StarPoint[] }) {
  // A time axis, not one slot per point: backfilled history is thinned over years
  // while recent syncs are daily, so evenly spaced points would bend the line.
  // The backend groups points by UTC day, so the labels are UTC too.
  const data = useMemo(
    () =>
      points
        .map((p) => ({ ...p, t: parseApiDate(p.captured_at)?.getTime() ?? NaN }))
        .filter((p) => Number.isFinite(p.t)),
    [points],
  );
  const span = data.length ? data[data.length - 1].t - data[0].t : 0;
  const tick = (t: number) =>
    span > 300 * DAY_MS ? monthLabel(new Date(t).toISOString()) : dayLabel(new Date(t).toISOString());

  return (
    <div className="h-48">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="star-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={ACCENT} stopOpacity={0.14} />
              <stop offset="100%" stopColor={ACCENT} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid {...gridProps} />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            {...axisProps}
            tickFormatter={tick}
            minTickGap={28}
          />
          <YAxis
            {...axisProps}
            width={44}
            domain={["dataMin - 1", "dataMax + 1"]}
            allowDecimals={false}
            tickFormatter={(v: number) => compact(v)}
          />
          <RTooltip
            cursor={{ stroke: CHART_INK.axis, strokeDasharray: "3 3" }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const p = payload[0].payload as StarPoint & { t: number };
              return (
                <TipBox
                  title={dayLabel(new Date(p.t).toISOString())}
                  rows={[{ label: "Stars", value: comma(p.stars) }]}
                />
              );
            }}
          />
          <Area
            type="monotone"
            dataKey="stars"
            stroke={ACCENT}
            strokeWidth={2}
            fill="url(#star-fill)"
            dot={false}
            activeDot={{ r: 4, fill: ACCENT, stroke: SURFACE, strokeWidth: 2 }}
            isAnimationActive
            animationDuration={900}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
