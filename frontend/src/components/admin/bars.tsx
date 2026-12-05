"use client";

import { ACCENT } from "@/lib/chart-palette";

/** Horizontal bars in one hue: these are amounts, not categories to tell apart. */
export function Bars({ rows, total }: { rows: { label: string; value: number; hint?: string }[]; total: number }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-3.5">
      {rows.map((r) => (
        <li key={r.label} className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-3 text-[13px]">
            <span className="text-ink-2">
              {r.label}
              {r.hint && <span className="ml-1.5 text-[11.5px] text-ink-3">{r.hint}</span>}
            </span>
            <span className="tabular-nums text-ink">
              {r.value}
              {total > 0 && <span className="ml-1 text-[11.5px] text-ink-3">{Math.round((r.value / total) * 100)}%</span>}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-white/[0.05]">
            <div
              className="h-full rounded-full transition-[width] duration-700"
              style={{ width: `${(r.value / max) * 100}%`, background: ACCENT, minWidth: r.value ? 6 : 0 }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
