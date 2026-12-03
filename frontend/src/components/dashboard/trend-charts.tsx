"use client";

/**
 * The trend charts (Recharts), on their own chunk like charts.tsx: the page loads
 * them dynamically so the numbers above render first.
 *
 * Colours: total/unique traffic and gained/lost followers use adjacent pairs of the
 * validated SERIES order (indigo/teal, indigo/amber), both checked for colour-vision
 * deficiency on the #0B0F14 chart surface. Single-series charts use ACCENT.
 */

import { useId, useMemo } from "react";
import {
  Area,
  AreaChart,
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
import type { Insights, TrafficPoint } from "@/lib/types";
import { Legend, SURFACE, TipBox, axisProps } from "./charts";
import { comma, compact, dayLabel } from "@/lib/format";

const TOTAL = SERIES.commits; // indigo
const UNIQUE = SERIES.reviews; // teal
const GAINED = SERIES.commits; // indigo
const LOST = SERIES.issues; // amber

const tick = (v: string) => dayLabel(v);

/** Runs of consecutive days with nothing recorded, for shading. */
function gaps(days: TrafficPoint[]): [string, string][] {
  const out: [string, string][] = [];
  let start: string | null = null;
  days.forEach((d, i) => {
    if (d.views === null && start === null) start = d.date;
    const endsHere = d.views === null && (i === days.length - 1 || days[i + 1].views !== null);
    if (endsHere && start) {
      out.push([start, d.date]);
      start = null;
    }
  });
  return out;
}

/* ── Traffic over time: total (area) + unique (line), one axis ─────────────── */

export function TrafficChart({ traffic, metric }: { traffic: Insights["traffic"]; metric: "views" | "clones" }) {
  const id = useId();
  const uniq = metric === "views" ? "views_uniques" : "clones_uniques";
  const shaded = useMemo(() => gaps(traffic.days), [traffic.days]);
  const noun = metric === "views" ? "Views" : "Clones";

  return (
    <>
      <div className="h-64 min-w-0 px-3">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={traffic.days} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={TOTAL} stopOpacity={0.3} />
                <stop offset="100%" stopColor={TOTAL} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke={CHART_INK.grid} vertical={false} />
            {shaded.map(([a, b]) => (
              <ReferenceArea
                key={a}
                x1={a}
                x2={b}
                fill="rgba(255,255,255,0.035)"
                stroke="none"
                ifOverflow="extendDomain"
                label={{ value: "Not recorded", position: "insideTop", fill: CHART_INK.axis, fontSize: 10 }}
              />
            ))}
            <XAxis dataKey="date" {...axisProps} tickFormatter={tick} minTickGap={32} />
            <YAxis {...axisProps} width={44} tickFormatter={(v: number) => compact(v)} />
            <RTooltip
              cursor={{ stroke: CHART_INK.axis, strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const p = payload[0].payload as TrafficPoint;
                const title = dayLabel(p.date, true);
                if (p[metric] === null)
                  return <TipBox title={title} rows={[{ label: "Not recorded", value: "no sync in time" }]} />;
                return (
                  <TipBox
                    title={title}
                    rows={[
                      { label: noun, value: comma(p[metric]), color: TOTAL },
                      { label: "Unique", value: comma(p[uniq]), color: UNIQUE },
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
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <Legend
        items={[
          { label: `${noun} (total)`, color: TOTAL },
          { label: "Unique visitors", color: UNIQUE },
        ]}
      />
    </>
  );
}

/* ── Single-series running total (followers, stars) ─────────────────────── */

export function TotalArea({
  data,
  field,
  label,
  height = "h-40",
}: {
  data: { date: string; [k: string]: number | null | string }[];
  field: string;
  label: string;
  height?: string;
}) {
  const id = useId();
  return (
    <div className={`${height} min-w-0 px-3`}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={ACCENT} stopOpacity={0.28} />
              <stop offset="100%" stopColor={ACCENT} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={CHART_INK.grid} vertical={false} />
          <XAxis dataKey="date" {...axisProps} tickFormatter={tick} minTickGap={32} />
          <YAxis
            {...axisProps}
            width={44}
            domain={["dataMin - 1", "dataMax + 1"]}
            allowDecimals={false}
            tickFormatter={(v: number) => (Math.abs(v) < 10_000 ? comma(Math.round(v)) : compact(Math.round(v)))}
          />
          <RTooltip
            cursor={{ stroke: CHART_INK.axis, strokeDasharray: "3 3" }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const p = payload[0].payload as { date: string } & Record<string, number | null>;
              return (
                <TipBox
                  title={dayLabel(p.date, true)}
                  rows={[{ label, value: p[field] === null ? "Not tracked yet" : comma(p[field]) }]}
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
            dot={false}
            activeDot={{ r: 4, fill: ACCENT, stroke: SURFACE, strokeWidth: 2 }}
            animationDuration={700}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/* ── Followers gained (up) and lost (down), per day or week ─────────────────── */

export function GainLossBars({ audience }: { audience: Insights["audience"] }) {
  const data = useMemo(
    () => audience.buckets.map((b) => ({ ...b, down: -b.lost })),
    [audience.buckets],
  );
  const weekly = audience.bucket_days > 1;
  return (
    <>
      <div className="h-32 min-w-0 px-3">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} stackOffset="sign" barCategoryGap={2} margin={{ top: 4, right: 12, left: 0, bottom: 0 }}>
            <CartesianGrid stroke={CHART_INK.grid} vertical={false} />
            <XAxis dataKey="start" {...axisProps} tickFormatter={tick} minTickGap={32} />
            <YAxis {...axisProps} width={44} allowDecimals={false} tickFormatter={(v: number) => compact(Math.abs(v))} />
            <RTooltip
              cursor={{ fill: "rgba(255,255,255,0.035)" }}
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const b = payload[0].payload as (typeof data)[number];
                const title = weekly && b.start !== b.end
                  ? `${dayLabel(b.start)} – ${dayLabel(b.end, true)}`
                  : dayLabel(b.start, true);
                return (
                  <TipBox
                    title={title}
                    rows={[
                      { label: "Gained", value: `+${comma(b.gained)}`, color: GAINED },
                      { label: "Lost", value: `−${comma(b.lost)}`, color: LOST },
                    ]}
                  />
                );
              }}
            />
            <Bar dataKey="gained" stackId="s" fill={GAINED} radius={[3, 3, 0, 0]} maxBarSize={14} />
            <Bar dataKey="down" stackId="s" fill={LOST} radius={[3, 3, 0, 0]} maxBarSize={14} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <Legend
        items={[
          { label: weekly ? "Gained per week" : "Gained per day", color: GAINED },
          { label: weekly ? "Lost per week" : "Lost per day", color: LOST },
        ]}
      />
    </>
  );
}

/* ── Average contributions per weekday ─────────────────────────────────────── */

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function WeekdayBars({ avg, busiest }: { avg: number[]; busiest: number | null }) {
  const data = avg.map((v, i) => ({ day: WEEKDAYS[i], v, i }));
  return (
    <div className="h-44 min-w-0">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} barCategoryGap="22%" margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={CHART_INK.grid} vertical={false} />
          <XAxis dataKey="day" {...axisProps} />
          <YAxis {...axisProps} width={32} />
          <RTooltip
            cursor={{ fill: "rgba(255,255,255,0.035)" }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const p = payload[0].payload as (typeof data)[number];
              return <TipBox title={`${p.day}s`} rows={[{ label: "Average", value: `${p.v} a day` }]} />;
            }}
          />
          <Bar dataKey="v" radius={[4, 4, 0, 0]} maxBarSize={28}>
            {data.map((d) => (
              <Cell key={d.day} fill={ACCENT} fillOpacity={d.i === busiest ? 1 : 0.45} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
