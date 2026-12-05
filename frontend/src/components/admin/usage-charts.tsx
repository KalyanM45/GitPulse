"use client";

/**
 * Usage charts for the admin Sessions tab. Each chart shows one measure in the
 * brand accent: people, minutes and sign-ins have different scales, so they're
 * switched between rather than drawn on two y-axes.
 */

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from "recharts";
import { TipBox, axisProps } from "@/components/dashboard/charts";
import type { AdminInsights, AdminMetrics } from "@/lib/auth";
import { ACCENT, CHART_INK } from "@/lib/chart-palette";
import { comma, dayLabel, minutesLabel } from "@/lib/format";

export type DailyMetric = "people" | "minutes" | "sessions";

export const METRIC_LABEL: Record<DailyMetric, string> = {
  people: "People active",
  minutes: "Time spent",
  sessions: "Sign-ins",
};

function fmt(metric: DailyMetric, v: number) {
  return metric === "minutes" ? minutesLabel(v) : comma(v);
}

export function DailyChart({ data, metric }: { data: AdminInsights["daily"]; metric: DailyMetric }) {
  return (
    <div className="h-60 min-w-0 px-4 pb-4">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} barCategoryGap="22%" margin={{ top: 12, right: 16, left: 4, bottom: 0 }}>
          <CartesianGrid stroke={CHART_INK.grid} vertical={false} />
          <XAxis dataKey="day" {...axisProps} tickFormatter={(v: string) => dayLabel(v)} minTickGap={48} tickMargin={10} />
          <YAxis
            {...axisProps}
            width={44}
            tickMargin={6}
            allowDecimals={false}
            tickCount={4}
            tickFormatter={(v: number) => fmt(metric, v)}
          />
          <RTooltip
            cursor={{ fill: "rgba(255,255,255,0.035)" }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const p = payload[0].payload as AdminInsights["daily"][number];
              return (
                <TipBox
                  title={dayLabel(p.day, true)}
                  rows={[
                    { label: "People active", value: comma(p.people), color: metric === "people" ? ACCENT : undefined },
                    { label: "Time spent", value: minutesLabel(p.minutes), color: metric === "minutes" ? ACCENT : undefined },
                    { label: "Sign-ins", value: comma(p.sessions), color: metric === "sessions" ? ACCENT : undefined },
                  ]}
                />
              );
            }}
          />
          <Bar dataKey={metric} fill={ACCENT} radius={[4, 4, 0, 0]} maxBarSize={18} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export type MonthlyMetric = "people" | "minutes" | "new_accounts";

function monthLabel(m: string, withYear = false) {
  return new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    year: withYear ? "numeric" : "2-digit",
    timeZone: "UTC",
  });
}

/** Month by month, one measure at a time (they don't share a scale). */
export function MonthlyChart({ data, metric }: { data: AdminMetrics["monthly"]; metric: MonthlyMetric }) {
  const show = (v: number) => (metric === "minutes" ? minutesLabel(v) : comma(v));
  return (
    <div className="h-60 min-w-0 px-4 pb-4">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} barCategoryGap="22%" margin={{ top: 12, right: 16, left: 4, bottom: 0 }}>
          <CartesianGrid stroke={CHART_INK.grid} vertical={false} />
          <XAxis dataKey="month" {...axisProps} tickFormatter={(v: string) => monthLabel(v)} tickMargin={10} />
          <YAxis {...axisProps} width={44} tickMargin={6} allowDecimals={false} tickCount={4} tickFormatter={show} />
          <RTooltip
            cursor={{ fill: "rgba(255,255,255,0.035)" }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const p = payload[0].payload as AdminMetrics["monthly"][number];
              return (
                <TipBox
                  title={monthLabel(p.month, true)}
                  rows={[
                    { label: "People active", value: comma(p.people), color: metric === "people" ? ACCENT : undefined },
                    { label: "Time spent", value: minutesLabel(p.minutes), color: metric === "minutes" ? ACCENT : undefined },
                    { label: "New accounts", value: comma(p.new_accounts), color: metric === "new_accounts" ? ACCENT : undefined },
                  ]}
                />
              );
            }}
          />
          <Bar dataKey={metric} fill={ACCENT} radius={[4, 4, 0, 0]} maxBarSize={28} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function hourLabel(h: number) {
  const suffix = h < 12 ? "am" : "pm";
  return `${h % 12 === 0 ? 12 : h % 12}${suffix}`;
}

export function HoursChart({ data }: { data: AdminInsights["hours"] }) {
  return (
    <div className="h-60 min-w-0 px-4 pb-4">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} barCategoryGap="18%" margin={{ top: 12, right: 12, left: 4, bottom: 0 }}>
          <CartesianGrid stroke={CHART_INK.grid} vertical={false} />
          <XAxis dataKey="hour" {...axisProps} tickFormatter={hourLabel} interval={5} tickMargin={10} />
          <YAxis {...axisProps} width={44} tickMargin={6} allowDecimals={false} tickCount={4} tickFormatter={minutesLabel} />
          <RTooltip
            cursor={{ fill: "rgba(255,255,255,0.035)" }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const p = payload[0].payload as AdminInsights["hours"][number];
              return (
                <TipBox
                  title={`${hourLabel(p.hour)}–${hourLabel((p.hour + 1) % 24)}`}
                  rows={[{ label: "Time spent", value: minutesLabel(p.minutes), color: ACCENT }]}
                />
              );
            }}
          />
          <Bar dataKey="minutes" fill={ACCENT} radius={[4, 4, 0, 0]} maxBarSize={14} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export { hourLabel };
