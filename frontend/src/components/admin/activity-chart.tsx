"use client";

/**
 * Sign-ins and sign-ups per day for the admin overview. Indigo/teal is the
 * validated adjacent pair of SERIES (checked for colour-vision deficiency on the
 * #0B0F14 surface); both are counts of people, so they share one y-axis.
 */

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from "recharts";
import { Legend, TipBox, axisProps } from "@/components/dashboard/charts";
import { CHART_INK, SERIES } from "@/lib/chart-palette";
import { comma, dayLabel } from "@/lib/format";
import type { DayCount } from "./activity-chart-table";

const SIGN_INS = SERIES.commits; // indigo
const SIGNUPS = SERIES.reviews; // teal

export function ActivityChart({ data }: { data: DayCount[] }) {
  return (
    <>
      <div className="h-64 min-w-0 px-4">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} barCategoryGap="22%" barGap={2} margin={{ top: 12, right: 16, left: 4, bottom: 0 }}>
            <CartesianGrid stroke={CHART_INK.grid} vertical={false} />
            <XAxis
              dataKey="day"
              {...axisProps}
              tickFormatter={(v: string) => dayLabel(v)}
              minTickGap={48}
              tickMargin={10}
            />
            <YAxis {...axisProps} width={36} tickMargin={6} allowDecimals={false} tickCount={4} />
            <RTooltip
              cursor={{ fill: "rgba(255,255,255,0.035)" }}
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const p = payload[0].payload as DayCount;
                return (
                  <TipBox
                    title={dayLabel(p.day, true)}
                    rows={[
                      { label: "Sign-ins", value: comma(p.sign_ins), color: SIGN_INS },
                      { label: "New accounts", value: comma(p.signups), color: SIGNUPS },
                    ]}
                  />
                );
              }}
            />
            <Bar dataKey="sign_ins" fill={SIGN_INS} radius={[4, 4, 0, 0]} maxBarSize={14} />
            <Bar dataKey="signups" fill={SIGNUPS} radius={[4, 4, 0, 0]} maxBarSize={14} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <Legend
        items={[
          { label: "Sign-ins", color: SIGN_INS },
          { label: "New accounts", color: SIGNUPS },
        ]}
      />
    </>
  );
}
