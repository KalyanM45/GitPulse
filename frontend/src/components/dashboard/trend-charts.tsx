"use client";

/**
 * The trend charts (Recharts), on their own chunk like charts.tsx: the page loads
 * them dynamically so the numbers above render first.
 *
 * Colours: total/unique traffic and gained/lost followers use adjacent pairs of the
 * SERIES order (orange/teal, orange/blue), both checked for colour-vision
 * deficiency on the #0B0F14 chart surface. Single-series charts use ACCENT. One
 * y-axis per chart, always.
 */

import { useId, useMemo } from "react";
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip as RTooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ACCENT, CHART_INK, SERIES } from "@/lib/chart-palette";
import type { Insights, TrafficBucket } from "@/lib/types";
import { Legend, SURFACE, TipBox, axisProps, gridProps, useTickInterval } from "./charts";
import { comma, compact, dayLabel, monthLabel } from "@/lib/format";

const TOTAL = SERIES.commits; // orange (accent)
const UNIQUE = SERIES.reviews; // teal
const GAINED = SERIES.commits; // orange (accent)
const LOST = SERIES.issues; // blue

const MARGIN = { top: 12, right: 16, left: 4, bottom: 0 };

/** "Mar 2026" on spans over ~10 months (day numbers mean little there), else "Mar 4". */
function tickLabel(long: boolean) {
  return (v: string) =>
    long ? monthLabel(v) : dayLabel(v);
}

function spanDays(first?: string, last?: string) {
  if (!first || !last) return 0;
  return (Date.parse(`${last.slice(0, 10)}T00:00:00Z`) - Date.parse(`${first.slice(0, 10)}T00:00:00Z`)) / 86_400_000;
}

/** A date category axis. `interval` from useTickInterval: never minTickGap, which
 * measures every label in the DOM (seconds on daily data). */
const xAxis = (key: string, long: boolean, interval: number) => ({
  dataKey: key,
  ...axisProps,
  tickFormatter: tickLabel(long),
  interval,
  tickMargin: 10,
});

/** The part of a series that has data: from the first recorded point to the last.
 * Before the first, nothing was tracked yet (a 90-day view of 10 days of data
 * shows those 10 days). After the last, the next sync hasn't run yet (today's
 * figures, say): those days are still to come, not missing, so the chart ends at
 * the latest data rather than marking them "Not recorded". `until` is that last
 * point when days after it were left off, for the note under the chart. */
function recordedStretch<T>(rows: T[], recorded: (r: T) => boolean, x: (r: T) => string) {
  const first = rows.findIndex(recorded);
  if (first < 0) return { rows, until: null };
  let last = rows.length - 1;
  while (last > first && !recorded(rows[last])) last--;
  return { rows: rows.slice(first, last + 1), until: last < rows.length - 1 ? x(rows[last]) : null };
}

/** Under a chart that stops before its range does: where it stops and why. */
function UpToNote({ until }: { until: string | null }) {
  if (!until) return null;
  return (
    <p className="px-6 pb-4 text-[11.5px] text-ink-3">
      Shown up to {dayLabel(until)}. Newer days are added with the next sync.
    </p>
  );
}

/** Stretches inside the chart with nothing recorded (no sync ran then, e.g. while
 * the app was moving hosts). Each runs from the last recorded point before it to
 * the first after (or the chart's end), so it can be shaded and bridged. */
type Gap = { x1: string; x2: string; key: string };
function findGaps<T>(rows: T[], recorded: (r: T) => boolean, x: (r: T) => string): Gap[] {
  const out: Gap[] = [];
  for (let i = 1; i < rows.length; i++) {
    if (recorded(rows[i]) || !recorded(rows[i - 1])) continue;
    let j = i;
    while (j < rows.length && !recorded(rows[j])) j++;
    out.push({ x1: x(rows[i - 1]), x2: x(rows[Math.min(j, rows.length - 1)]), key: `gap${out.length}` });
    i = j;
  }
  return out;
}

/** Shading for the gaps. Recharts needs these as direct children, so it's a
 * function returning elements rather than a component. */
function gapAreas(gaps: Gap[]) {
  return gaps.map((g) => (
    <ReferenceArea
      key={g.key}
      x1={g.x1}
      x2={g.x2}
      fill="rgba(255,255,255,0.035)"
      stroke="none"
      ifOverflow="extendDomain"
      label={{ value: "Not recorded", position: "insideTop", fill: CHART_INK.axis, fontSize: 10.5 }}
    />
  ));
}

/** Copy each gap's two edge values into its own key, so a dashed line can join them. */
function withBridges<T extends Record<string, unknown>>(rows: T[], gaps: Gap[], field: string, x: (r: T) => string) {
  if (!gaps.length) return rows;
  return rows.map((r) => {
    const extra: Record<string, unknown> = {};
    for (const g of gaps) if (x(r) === g.x1 || (x(r) === g.x2 && r[field] != null)) extra[g.key] = r[field];
    return { ...r, ...extra };
  });
}

function bucketRange(start: string, end: string) {
  return start === end ? dayLabel(start) : `${dayLabel(start)} – ${dayLabel(end)}`;
}

export function bucketNoun(bucketDays: number) {
  return bucketDays <= 1 ? "day" : bucketDays === 7 ? "week" : `${bucketDays / 7} weeks`;
}
/** Full numbers while they're short, so a narrow range never shows "1.6k" three times. */
const yTick = (v: number) => (Math.abs(v) < 10_000 ? comma(Math.round(v)) : compact(Math.round(v)));
const yAxis = { ...axisProps, width: 52, tickMargin: 6, allowDecimals: false, tickCount: 4, tickFormatter: yTick };

/* ── Traffic over time: total (area) + unique (line), one axis ─────────────── */

type TrafficRow = Omit<TrafficBucket, "days"> & { span: number };

export function TrafficChart({
  traffic,
  metric,
  bucketDays,
}: {
  traffic: Insights["traffic"];
  metric: "views" | "clones";
  bucketDays: number;
}) {
  const id = useId().replace(/:/g, "");
  const uniq = metric === "views" ? "views_uniques" : "clones_uniques";
  const noun = metric === "views" ? "Views" : "Clones";
  const grouped = bucketDays > 1 && traffic.buckets?.length > 0;
  // One shape for both: a day is a bucket of one.
  const { rows, until } = useMemo(() => {
    const all: TrafficRow[] = grouped
      ? traffic.buckets.map(({ days, ...b }) => ({ ...b, span: days }))
      : traffic.days.map((d) => ({
          ...d,
          start: d.date,
          end: d.date,
          span: 1,
          recorded_days: d.views === null ? 0 : 1,
        }));
    return recordedStretch(all, (r) => r.views !== null, (r) => r.end);
  }, [grouped, traffic.buckets, traffic.days]);
  const gaps = useMemo(() => findGaps(rows, (r) => r.views !== null, (r) => r.start), [rows]);
  const data = useMemo(() => withBridges(rows, gaps, metric, (r) => r.start), [rows, gaps, metric]);
  const long = spanDays(rows[0]?.start, rows[rows.length - 1]?.end) > 300;
  const every = useTickInterval(data.length);

  return (
    <>
      <div className="h-80 min-w-0 px-4">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={MARGIN}>
            <defs>
              <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={TOTAL} stopOpacity={0.14} />
                <stop offset="100%" stopColor={TOTAL} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid {...gridProps} />
            <XAxis {...xAxis("start", long, every)} />
            <YAxis {...yAxis} />
            {gapAreas(gaps)}
            <RTooltip
              cursor={{ stroke: CHART_INK.axis, strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const p = payload[0].payload as TrafficRow;
                const title = bucketRange(p.start, p.end);
                if (p[metric] === null)
                  return <TipBox title={title} rows={[{ label: noun, value: "Not recorded (no sync ran)" }]} />;
                const partial = p.span > 1 && p.recorded_days < p.span;
                return (
                  <TipBox
                    title={title}
                    rows={[
                      { label: noun, value: comma(p[metric]), color: TOTAL },
                      { label: p.span > 1 ? "Unique, added up by day" : "Unique", value: comma(p[uniq]), color: UNIQUE },
                      ...(partial ? [{ label: "Days recorded", value: `${p.recorded_days} of ${p.span}` }] : []),
                    ]}
                  />
                );
              }}
            />
            <Area
              type="monotone"
              dataKey={metric}
              stroke={TOTAL}
              strokeWidth={2}
              fill={`url(#${id}-fill)`}
              connectNulls={false}
              dot={false}
              activeDot={{ r: 4, fill: TOTAL, stroke: SURFACE, strokeWidth: 2 }}
              animationDuration={700}
            />
            <Line
              type="monotone"
              dataKey={uniq}
              stroke={UNIQUE}
              strokeWidth={2}
              connectNulls={false}
              dot={false}
              activeDot={{ r: 4, fill: UNIQUE, stroke: SURFACE, strokeWidth: 2 }}
              animationDuration={700}
            />
            {gaps.map((g) => (
              <Line
                key={g.key}
                dataKey={g.key}
                stroke={TOTAL}
                strokeOpacity={0.55}
                strokeWidth={1.5}
                strokeDasharray="4 4"
                connectNulls
                dot={false}
                activeDot={false}
                isAnimationActive={false}
                legendType="none"
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <Legend
        items={[
          { label: grouped ? `${noun} per ${bucketNoun(bucketDays)}` : noun, color: TOTAL },
          { label: metric === "views" ? "Unique visitors" : "Unique cloners", color: UNIQUE },
        ]}
      />
      {gaps.length > 0 && <GapNote />}
      <UpToNote until={until} />
    </>
  );
}

/* ── Single-series running total (followers, stars) ─────────────────────── */

export function TotalArea({
  data,
  field,
  label,
}: {
  data: { date: string; [k: string]: number | null | string }[];
  field: string;
  label: string;
}) {
  const id = useId().replace(/:/g, "");
  const { rows: trimmed, until } = useMemo(
    () => recordedStretch(data, (r) => r[field] !== null, (r) => r.date),
    [data, field],
  );
  // Days no check ran stay empty: shaded, with a dashed line joining the counts
  // on either side (the change happened somewhere in between).
  const gaps = useMemo(() => findGaps(trimmed, (r) => r[field] !== null, (r) => r.date), [trimmed, field]);
  const rows = useMemo(() => withBridges(trimmed, gaps, field, (r) => r.date), [trimmed, gaps, field]);
  const long = spanDays(rows[0]?.date, rows[rows.length - 1]?.date) > 300;
  const every = useTickInterval(rows.length);
  return (
    <>
    <div className="h-72 min-w-0 px-4">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={rows} margin={MARGIN}>
          <defs>
            <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={ACCENT} stopOpacity={0.14} />
              <stop offset="100%" stopColor={ACCENT} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid {...gridProps} />
          <XAxis {...xAxis("date", long, every)} />
          <YAxis {...yAxis} domain={["auto", "auto"]} />
          {gapAreas(gaps)}
          <RTooltip
            cursor={{ stroke: CHART_INK.axis, strokeDasharray: "3 3" }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const p = payload[0].payload as { date: string } & Record<string, number | null>;
              return (
                <TipBox
                  title={dayLabel(p.date)}
                  rows={[{ label, value: p[field] === null ? "Not recorded (no sync ran)" : comma(p[field]) }]}
                />
              );
            }}
          />
          <Area
            type="monotone"
            dataKey={field}
            stroke={ACCENT}
            strokeWidth={2}
            fill={`url(#${id}-fill)`}
            connectNulls={false}
            dot={false}
            activeDot={{ r: 4, fill: ACCENT, stroke: SURFACE, strokeWidth: 2 }}
            animationDuration={700}
          />
          {gaps.map((g) => (
            <Line
              key={g.key}
              dataKey={g.key}
              stroke={ACCENT}
              strokeOpacity={0.55}
              strokeWidth={1.5}
              strokeDasharray="4 4"
              connectNulls
              dot={false}
              activeDot={false}
              isAnimationActive={false}
              legendType="none"
            />
          ))}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
    {gaps.length > 0 && (
      <p className="px-6 pb-4 text-[11.5px] text-ink-3">
        Shaded stretches weren&apos;t checked: no sync ran then. The dashed line joins the counts on either side.
      </p>
    )}
    <UpToNote until={until} />
    </>
  );
}

/* ── Followers gained (up) and lost (down), per day or week ─────────────────── */

export function GainLossBars({ audience }: { audience: Insights["audience"] }) {
  const { data, until } = useMemo(() => {
    const { rows, until } = recordedStretch(audience.buckets, (b) => b.gained != null, (b) => b.end);
    return { data: rows.map((b) => ({ ...b, down: b.lost == null ? null : -b.lost })), until };
  }, [audience.buckets]);
  const per = bucketNoun(audience.bucket_days);
  const long = spanDays(data[0]?.start, data[data.length - 1]?.end) > 300;
  const gaps = useMemo(() => findGaps(data, (b) => b.gained != null, (b) => b.start), [data]);
  const every = useTickInterval(data.length);
  return (
    <>
      <div className="h-72 min-w-0 px-4">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} stackOffset="sign" barCategoryGap="20%" margin={MARGIN}>
            <CartesianGrid {...gridProps} />
            <XAxis {...xAxis("start", long, every)} />
            <YAxis {...yAxis} tickFormatter={(v: number) => yTick(Math.abs(v))} />
            {gapAreas(gaps)}
            <RTooltip
              cursor={{ fill: "rgba(255,255,255,0.035)" }}
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const b = payload[0].payload as (typeof data)[number];
                const title = bucketRange(b.start, b.end);
                return (
                  <TipBox
                    title={title}
                    rows={
                      b.gained == null || b.lost == null
                        ? [{ label: "Not recorded", value: "no sync ran" }]
                        : [
                            { label: "Gained", value: `+${comma(b.gained)}`, color: GAINED },
                            { label: "Lost", value: `−${comma(b.lost)}`, color: LOST },
                          ]
                    }
                  />
                );
              }}
            />
            <Bar dataKey="gained" stackId="s" fill={GAINED} radius={[3, 3, 0, 0]} maxBarSize={18} />
            <Bar dataKey="down" stackId="s" fill={LOST} radius={[3, 3, 0, 0]} maxBarSize={18} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <Legend
        items={[
          { label: `Gained per ${per}`, color: GAINED },
          { label: `Lost per ${per}`, color: LOST },
        ]}
      />
      {gaps.length > 0 && <GapNote />}
      <UpToNote until={until} />
    </>
  );
}

function GapNote({ counter = false }: { counter?: boolean }) {
  return (
    <p className="px-6 pb-4 text-[11.5px] text-ink-3">
      {counter ? (
        <>
          Shaded stretches weren&apos;t read: no sync ran then. The views from those days count toward the next read.
        </>
      ) : (
        <>
          Shaded stretches weren&apos;t recorded: no sync ran then, and GitHub only keeps the last 14 days, so they
          can&apos;t be filled in later.
        </>
      )}
    </p>
  );
}

/* ── Profile views per day: an area, like the other trends ─────────────────── */

export function ProfileViewBars({ views }: { views: Insights["profile_views"] }) {
  const id = useId().replace(/:/g, "");
  // One point per day at every range: profile views are few enough that weekly
  // sums hide the shape.
  const { rows, until } = useMemo(
    () =>
      recordedStretch(
        views.series.map((d) => ({ start: d.date, end: d.date, views: d.views })),
        (b) => b.views != null,
        (b) => b.end,
      ),
    [views],
  );
  const gaps = useMemo(() => findGaps(rows, (b) => b.views != null, (b) => b.start), [rows]);
  const data = useMemo(() => withBridges(rows, gaps, "views", (b) => b.start), [rows, gaps]);
  const long = spanDays(rows[0]?.start, rows[rows.length - 1]?.end) > 300;
  const every = useTickInterval(data.length);
  return (
    <>
      <div className="h-64 min-w-0 px-4">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={MARGIN}>
            <defs>
              <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={ACCENT} stopOpacity={0.14} />
                <stop offset="100%" stopColor={ACCENT} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid {...gridProps} />
            <XAxis {...xAxis("start", long, every)} />
            <YAxis {...yAxis} />
            {gapAreas(gaps)}
            <RTooltip
              cursor={{ stroke: CHART_INK.axis, strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const b = payload[0].payload as (typeof rows)[number];
                return (
                  <TipBox
                    title={bucketRange(b.start, b.end)}
                    rows={[
                      b.views == null
                        ? { label: "Not recorded", value: "no sync ran" }
                        : { label: "Profile views", value: comma(b.views), color: ACCENT },
                    ]}
                  />
                );
              }}
            />
            <Area
              type="monotone"
              dataKey="views"
              stroke={ACCENT}
              strokeWidth={2}
              fill={`url(#${id}-fill)`}
              connectNulls={false}
              dot={data.length <= 14 ? { r: 3, fill: ACCENT, stroke: SURFACE, strokeWidth: 1.5 } : false}
              activeDot={{ r: 4, fill: ACCENT, stroke: SURFACE, strokeWidth: 2 }}
              animationDuration={700}
            />
            {gaps.map((g) => (
              <Line
                key={g.key}
                dataKey={g.key}
                stroke={ACCENT}
                strokeOpacity={0.55}
                strokeWidth={1.5}
                strokeDasharray="4 4"
                connectNulls
                dot={false}
                activeDot={false}
                isAnimationActive={false}
                legendType="none"
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {gaps.length > 0 && <GapNote counter />}
      <UpToNote until={until} />
    </>
  );
}

/* ── Average contributions per weekday ─────────────────────────────────────── */

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function WeekdayBars({ avg, busiest }: { avg: number[]; busiest: number | null }) {
  const data = avg.map((v, i) => ({ day: WEEKDAYS[i], v, i }));
  return (
    <div className="h-56 min-w-0">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} barCategoryGap="24%" margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
          <CartesianGrid {...gridProps} />
          <XAxis dataKey="day" {...axisProps} tickMargin={10} />
          <YAxis {...axisProps} width={36} tickCount={4} />
          <RTooltip
            cursor={{ fill: "rgba(255,255,255,0.035)" }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const p = payload[0].payload as (typeof data)[number];
              return <TipBox title={`${p.day}s`} rows={[{ label: "Average", value: `${p.v} a day` }]} />;
            }}
          />
          <Bar dataKey="v" radius={[4, 4, 0, 0]} maxBarSize={36}>
            {data.map((d) => (
              <Cell key={d.day} fill={ACCENT} fillOpacity={d.i === busiest ? 1 : 0.45} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/* ── Commits per week, last 52 weeks (repository page) ─────────────────────── */

export function CommitWeekBars({ weeks }: { weeks: { week: string; total: number }[] }) {
  const every = useTickInterval(weeks.length);
  return (
    <div className="h-60 min-w-0 px-4">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={weeks} barCategoryGap="18%" margin={MARGIN}>
          <CartesianGrid {...gridProps} />
          <XAxis {...xAxis("week", true, every)} />
          <YAxis {...yAxis} />
          <RTooltip
            cursor={{ fill: "rgba(255,255,255,0.035)" }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const w = payload[0].payload as { week: string; total: number };
              return (
                <TipBox
                  title={`Week of ${dayLabel(w.week)}`}
                  rows={[{ label: "Commits", value: comma(w.total), color: ACCENT }]}
                />
              );
            }}
          />
          <Bar dataKey="total" fill={ACCENT} radius={[3, 3, 0, 0]} maxBarSize={14} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
