import { comma, dayLabel } from "@/lib/format";

export type DayCount = { day: string; signups: number; sign_ins: number };

/** The same figures as a table, for screen readers and exact numbers. */
export function ActivityTable({ data }: { data: DayCount[] }) {
  const rows = [...data].reverse().filter((d) => d.sign_ins || d.signups);
  if (!rows.length) return <p className="px-6 pb-6 text-[13px] text-ink-3">No sign-ins or new accounts in the last 30 days.</p>;
  return (
    <div className="max-h-64 overflow-y-auto px-6 pb-4">
      <table className="w-full text-[13px]">
        <thead className="text-left text-[11.5px] text-ink-3">
          <tr>
            <th className="py-1.5 font-medium">Day</th>
            <th className="py-1.5 text-right font-medium">Sign-ins</th>
            <th className="py-1.5 text-right font-medium">New accounts</th>
          </tr>
        </thead>
        <tbody className="tabular-nums text-ink-2">
          {rows.map((d) => (
            <tr key={d.day} className="border-t border-hairline">
              <td className="py-1.5">{dayLabel(d.day, true)}</td>
              <td className="py-1.5 text-right">{comma(d.sign_ins)}</td>
              <td className="py-1.5 text-right">{comma(d.signups)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
