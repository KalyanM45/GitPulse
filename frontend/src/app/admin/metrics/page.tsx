"use client";

import { useQuery } from "@tanstack/react-query";
import { CalendarCheck, Github, Hourglass, LogIn, Timer, UserCheck, UserPlus, Users } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Bars } from "@/components/admin/bars";
import type { MonthlyMetric } from "@/components/admin/usage-charts";
import { FormAlert } from "@/components/auth/auth-ui";
import { KpiGrid } from "@/components/dashboard/kpi";
import { usePaged } from "@/components/ui/data-table";
import { Panel, PanelHeader } from "@/components/ui/card";
import { Empty } from "@/components/ui/empty";
import { Switch, Tabs, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { Badge, SearchInput, Skeleton } from "@/components/ui/primitives";
import { adminApi, authMessage, type AdminMetrics, type Plan } from "@/lib/auth";
import { comma, dayLabel, formatDate, formatDateTime, minutesLabel, relativeTime } from "@/lib/format";

const chartLoading = () => <div className="mx-6 mb-4 h-60 animate-pulse rounded-xl bg-white/[0.03]" />;
const MonthlyChart = dynamic(() => import("@/components/admin/usage-charts").then((m) => m.MonthlyChart), {
  ssr: false,
  loading: chartLoading,
});

const PLAN_LABEL: Record<Plan, string> = { free: "Free", pro: "Pro", pro_max: "Pro Max" };

function hours(minutes: number | undefined) {
  return minutes == null ? undefined : Math.round(minutes / 60);
}

/** All-time usage: accounts, people who used GitPulse, sessions and hours. Admins only (see layout). */
export default function MetricsPage() {
  const [withAdmins, setWithAdmins] = useState(false);
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin", "metrics", withAdmins],
    queryFn: () => adminApi.metrics(withAdmins),
    refetchInterval: 5 * 60_000,
    placeholderData: (prev) => prev,
  });
  const a = data?.accounts;
  const u = data?.usage;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-4">
        <label htmlFor="metrics-admins" className="flex cursor-pointer items-center gap-2.5 text-[13px] text-ink-2">
          <Switch id="metrics-admins" checked={withAdmins} onCheckedChange={setWithAdmins} />
          Include admins
        </label>
        {data?.counting_since && (
          <span className="ml-auto text-[12px] text-ink-3">
            All-time totals, counted since {dayLabel(data.counting_since)}
          </span>
        )}
      </div>

      {error && <FormAlert>{authMessage(error, "Couldn't load the metrics.")}</FormAlert>}

      <KpiGrid
        fourUp
        loading={isLoading}
        kpis={[
          {
            label: "People with an account",
            value: a?.total,
            icon: Users,
            sub: a ? `${a.new_30d} joined in the last 30 days` : undefined,
          },
          {
            label: "People who used it",
            value: u?.people_used,
            icon: UserCheck,
            tone: "positive",
            sub: u ? `${u.never_used} signed up but never used it` : undefined,
          },
          {
            label: "Total hours",
            value: hours(u?.minutes),
            icon: Hourglass,
            tone: "brand",
            sub: u ? `${minutesLabel(u.minutes)} in all` : undefined,
          },
          {
            label: "Total sessions",
            value: u?.sessions,
            icon: LogIn,
            sub: u ? `${u.avg_sessions_per_person} per person, on average` : undefined,
          },
          {
            label: "Avg minutes per person",
            value: u ? Math.round(u.avg_minutes_per_person) : undefined,
            icon: Timer,
            sub: u ? `${minutesLabel(Math.round(u.avg_minutes_per_person))} each, among people who used it` : undefined,
          },
          {
            label: "Avg session, minutes",
            value: u ? Math.round(u.avg_session_minutes) : undefined,
            icon: Timer,
            sub: "Time in use per sign-in",
          },
          {
            label: "Active in the last 30 days",
            value: u?.active_30d,
            icon: CalendarCheck,
            sub: u ? `${u.active_7d} in the last 7 days` : undefined,
          },
          {
            label: "GitHub connected",
            value: a?.github_connected,
            icon: Github,
            sub: u ? `${comma(u.active_days)} person-days of use in all` : undefined,
          },
        ]}
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Monthly data={data} />
        <Plans data={data} />
      </div>

      <People data={data} />

      <p className="text-[12.5px] leading-relaxed text-ink-3">
        Time counts the same way as on the Sessions tab: each 2-minute block in which someone used GitPulse adds 2
        minutes, once, however many devices they had open. A session is one sign-in on one browser. Sessions, day-by-day
        activity and these totals are all kept for good. The monthly chart runs from the first month with any use
        (at least the last 12 months).
      </p>
    </div>
  );
}

function Monthly({ data }: { data: AdminMetrics | undefined }) {
  const [metric, setMetric] = useState<MonthlyMetric>("minutes");
  return (
    <Panel>
      <PanelHeader
        title="Month by month"
        description="Every month since the first use, one measure at a time; hover a month for all three."
        action={
          <Tabs value={metric} onValueChange={(v) => setMetric(v as MonthlyMetric)}>
            <TabsList>
              <TabsTrigger value="minutes">Time</TabsTrigger>
              <TabsTrigger value="people">People</TabsTrigger>
              <TabsTrigger value="new_accounts">Sign-ups</TabsTrigger>
            </TabsList>
          </Tabs>
        }
      />
      {data ? <MonthlyChart data={data.monthly} metric={metric} /> : chartLoading()}
    </Panel>
  );
}

function Plans({ data }: { data: AdminMetrics | undefined }) {
  const rows = data
    ? (Object.keys(PLAN_LABEL) as Plan[]).map((p) => ({ label: PLAN_LABEL[p], value: data.accounts.by_plan[p] ?? 0 }))
    : [];
  return (
    <Panel className="pb-5">
      <PanelHeader title="Plans" description="People with an account, by the plan they're on now." />
      <div className="px-6">
        {data ? <Bars rows={rows} total={data.accounts.total} /> : <Skeleton className="h-28 w-full" />}
        <p className="mt-4 text-[12px] text-ink-3">
          Everyone starts on Free. Admins are always on Pro Max; anyone else gets Pro or Pro Max when it's given on the Members page (or, once billing is on, bought).
        </p>
      </div>
    </Panel>
  );
}

type SortKey = "minutes" | "sessions" | "active_days" | "last_at";

function People({ data }: { data: AdminMetrics | undefined }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("minutes");
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (data?.people ?? []).filter(
      (p) => !q || p.email.toLowerCase().includes(q) || (p.github_login ?? "").toLowerCase().includes(q),
    );
    return [...list].sort((x, y) =>
      sort === "last_at" ? (y.last_at ?? "").localeCompare(x.last_at ?? "") : y[sort] - x[sort],
    );
  }, [data, query, sort]);
  const { shown, pager } = usePaged(rows, 10, sort);

  return (
    <Panel className="pb-2">
      <PanelHeader
        title="Per person"
        description="Everyone's all-time sessions, time and days used."
        action={
          <div className="flex flex-wrap items-center gap-3">
            <Tabs value={sort} onValueChange={(v) => setSort(v as SortKey)}>
              <TabsList>
                <TabsTrigger value="minutes">Time</TabsTrigger>
                <TabsTrigger value="sessions">Sessions</TabsTrigger>
                <TabsTrigger value="active_days">Days</TabsTrigger>
                <TabsTrigger value="last_at">Recent</TabsTrigger>
              </TabsList>
            </Tabs>
            <SearchInput value={query} onChange={setQuery} placeholder="Search people" />
          </div>
        }
      />
      {!data ? (
        <div className="px-6 pb-4">
          <Skeleton className="h-40 w-full" />
        </div>
      ) : !rows.length ? (
        <Empty compact art="people" title="Nobody to show" />
      ) : (
        <>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-[13px]">
            <thead className="text-left text-[11.5px] text-ink-3">
              <tr className="border-y border-hairline">
                <th className="px-6 py-2 font-medium">Person</th>
                <th className="px-3 py-2 font-medium">Plan</th>
                <th className="px-3 py-2 font-medium">Joined</th>
                <th className="px-3 py-2 font-medium">Last used</th>
                <th className="px-3 py-2 text-right font-medium">Sessions</th>
                <th className="px-3 py-2 text-right font-medium">Time spent</th>
                <th className="px-3 py-2 text-right font-medium">Days used</th>
                <th className="px-6 py-2 text-right font-medium">Avg session</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {shown.map((p) => (
                <tr key={`${p.email}${p.first_at}`} className="border-b border-hairline last:border-0 hover:bg-white/[0.02]">
                  <td className="px-6 py-3">
                    {p.has_account ? (
                      <Link
                        href={`/admin/members/${encodeURIComponent(p.email)}`}
                        className="text-ink transition hover:text-indigo-lift"
                        title="See their sessions and devices"
                      >
                        {p.email}
                      </Link>
                    ) : (
                      <span className="text-ink-2">{p.email || "Unknown"}</span>
                    )}
                    {p.admin && (
                      <Badge tone="brand" className="ml-2">
                        Admin
                      </Badge>
                    )}
                    {p.github_login && <span className="ml-2 text-[12px] text-ink-3">@{p.github_login}</span>}
                  </td>
                  <td className="px-3 py-3 text-ink-2">
                    {p.plan ? PLAN_LABEL[p.plan] : <span className="text-ink-3">No account</span>}
                  </td>
                  <td className="px-3 py-3 text-ink-3" title={formatDateTime(p.joined_at)}>
                    {p.joined_at ? formatDate(p.joined_at) : "—"}
                  </td>
                  <td className="px-3 py-3 text-ink-2" title={formatDateTime(p.last_at)}>
                    {p.last_at ? relativeTime(p.last_at) : "Never"}
                  </td>
                  <td className="px-3 py-3 text-right text-ink-2">{comma(p.sessions)}</td>
                  <td className="px-3 py-3 text-right text-ink">{minutesLabel(p.minutes)}</td>
                  <td className="px-3 py-3 text-right text-ink-2">{comma(p.active_days)}</td>
                  <td className="px-6 py-3 text-right text-ink-3">
                    {p.sessions ? minutesLabel(Math.round(p.minutes / p.sessions)) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pager}
        </>
      )}
    </Panel>
  );
}
