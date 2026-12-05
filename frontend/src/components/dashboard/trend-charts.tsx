"use client";

/**
 * The trend charts (Recharts), on their own chunk like charts.tsx: the page loads
 * them dynamically so the numbers above render first.
 *
 * Colours: total/unique traffic and gained/lost followers use adjacent pairs of the
 * validated SERIES order (indigo/teal, indigo/amber), both checked for colour-vision
 * deficiency on the #0B0F14 chart surface. Single-series charts use ACCENT. One
 * y-axis per chart, always.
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

const MARGIN = { top: 12, right: 16, left: 4, bottom: 0 };
const xAxis = (key: string) => ({
  dataKey: key,
  ...axisProps,
  tickFormatter: (v: string) => dayLabel(v),
  minTickGap: 56,
  tickMargin: 10,
});
/** Full numbers while they're short, so a narrow range never shows "1.6k" three times. */
const yTick = (v: number) => (Math.abs(v) < 10_000 ? comma(Math.round(v)) : compact(Math.round(v)));
const yAxis = { ...axisProps, width: 52, tickMargin: 6, allowDecimals: false, tickCount: 4, tickFormatter: yTick };

/* ── Traffic over time: total (area) + unique (line), one axis ─────────────── */

export function TrafficChart({ traffic, metric }: { traffic: Insights["traffic"]; metric: "views" | "clones" }) {
  const id = useId().replace(/:/g, "");
  const uniq = metric === "views" ? "views_uniques" : "clones_uniques";
  const noun = metric === "views" ? "Views" : "Clones";

  return (
    <>
      <div className="h-80 min-w-0 px-4">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={traffic.days} margin={MARGIN}>
            <defs>
              <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={TOTAL} stopOpacity={0.3} />
                <stop offset="100%" stopColor={TOTAL} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke={CHART_INK.grid} vertical={false} />
            <XAxis {...xAxis("date")} />
            <YAxis {...yAxis} />
            <RTooltip
              cursor={{ stroke: CHART_INK.axis, strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const p = payload[0].payload as TrafficPoint;
                const title = dayLabel(p.date, true);
                if (p[metric] === null) return <TipBox title={title} rows={[{ label: noun, value: "No data" }]} />;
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
          { label: noun, color: TOTAL },
          { label: metric === "views" ? "Unique visitors" : "Unique cloners", color: UNIQUE },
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
}: {
  data: { date: string; [k: string]: number | null | string }[];
  field: string;
  label: string;
}) {
  const id = useId().replace(/:/g, "");
  return (
    <div className="h-72 min-w-0 px-4">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={MARGIN}>
          <defs>
            <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={ACCENT} stopOpacity={0.28} />
              <stop offset="100%" stopColor={ACCENT} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={CHART_INK.grid} vertical={false} />
          <XAxis {...xAxis("date")} />
          <YAxis {...yAxis} domain={["auto", "auto"]} />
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
  const data = useMemo(() => audience.buckets.map((b) => ({ ...b, down: b.lost == null ? null : -b.lost })), [audience.buckets]);
  const weekly = audience.bucket_days > 1;
  return (
    <>
      <div className="h-72 min-w-0 px-4">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} stackOffset="sign" barCategoryGap="20%" margin={MARGIN}>
            <CartesianGrid stroke={CHART_INK.grid} vertical={false} />
            <XAxis {...xAxis("start")} />
            <YAxis {...yAxis} tickFormatter={(v: number) => yTick(Math.abs(v))} />
            <RTooltip
              cursor={{ fill: "rgba(255,255,255,0.035)" }}
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const b = payload[0].payload as (typeof data)[number];
                const title =
                  weekly && b.start !== b.end ? `${dayLabel(b.start)} – ${dayLabel(b.end, true)}` : dayLabel(b.start, true);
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
    <div className="h-56 min-w-0">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} barCategoryGap="24%" margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={CHART_INK.grid} vertical={false} />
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
