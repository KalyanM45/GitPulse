"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarCheck,
  Clock,
  Hourglass,
  LogIn,
  LogOut,
  MonitorSmartphone,
  Timer,
  UserPlus,
  Users,
  X,
  Zap,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Bars } from "@/components/admin/bars";
import { DeviceIcon, SessionState } from "@/components/admin/session-bits";
import type { DailyMetric } from "@/components/admin/usage-charts";
import { FormAlert } from "@/components/auth/auth-ui";
import { KpiGrid } from "@/components/dashboard/kpi";
import { usePaged } from "@/components/ui/data-table";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Panel, PanelHeader } from "@/components/ui/card";
import { Switch, Tabs, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { Badge, EmptyState, SearchInput, Skeleton, StatusPill } from "@/components/ui/primitives";
import { adminApi, authMessage, type AdminInsights, type Session, type SessionFilter } from "@/lib/auth";
import { comma, dayLabel, formatDateTime, minutesLabel, relativeTime } from "@/lib/format";

// Recharts on its own chunk: the figures render first.
const chartLoading = () => <div className="mx-6 mb-4 h-60 animate-pulse rounded-xl bg-white/[0.03]" />;
const DailyChart = dynamic(() => import("@/components/admin/usage-charts").then((m) => m.DailyChart), {
  ssr: false,
  loading: chartLoading,
});
const HoursChart = dynamic(() => import("@/components/admin/usage-charts").then((m) => m.HoursChart), {
  ssr: false,
  loading: chartLoading,
});

export default function SessionsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full rounded-2xl" />}>
      <SessionsTab />
    </Suspense>
  );
}

// 0 = all time, from the first day anything was recorded.
const PERIODS = [7, 30, 90, 0] as const;

/** "in the last 30 days", or "since 3 Dec 2026" for all time. */
function periodText(days: number, data?: AdminInsights): string {
  if (days !== 0) return `in the last ${days} days`;
  const first = data?.daily[0]?.day;
  return first ? `since ${dayLabel(first)}` : "all time";
}

function SessionsTab() {
  const params = useSearchParams();
  const [days, setDays] = useState<number>(30);
  const [withAdmins, setWithAdmins] = useState(true);
  // Visits to tracked profiles' shared pages, counted like sessions.
  const [withShared, setWithShared] = useState(false);
  // Shared by the people table and the device list: click a person to see their devices.
  const [query, setQuery] = useState(params.get("email") ?? "");
  useEffect(() => setQuery(params.get("email") ?? ""), [params]);

  const { data, isLoading, error } = useQuery({
    queryKey: ["admin", "insights", days, withAdmins, withShared],
    queryFn: () => adminApi.insights(days, withAdmins, withShared),
    refetchInterval: 60_000,
    placeholderData: (prev) => prev,
  });
  const t = data?.totals;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-4">
        <Tabs value={String(days)} onValueChange={(v) => setDays(Number(v))}>
          <TabsList>
            {PERIODS.map((d) => (
              <TabsTrigger key={d} value={String(d)}>
                {d ? `${d} days` : "All time"}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <label htmlFor="with-admins" className="flex cursor-pointer items-center gap-2.5 text-[13px] text-ink-2">
          <Switch id="with-admins" checked={withAdmins} onCheckedChange={setWithAdmins} />
          Include admins
        </label>
        <label htmlFor="with-shared" className="flex cursor-pointer items-center gap-2.5 text-[13px] text-ink-2">
          <Switch id="with-shared" checked={withShared} onCheckedChange={setWithShared} />
          Include shared
        </label>
        {data?.tracking_since && (
          <span className="ml-auto text-[12px] text-ink-3">
            Time spent is tracked since {dayLabel(data.tracking_since)}
          </span>
        )}
      </div>

      {error && <FormAlert>{authMessage(error, "Couldn't load the usage figures.")}</FormAlert>}

      <KpiGrid
        fourUp
        loading={isLoading}
        kpis={[
          {
            label: "Online now",
            value: t?.online_now,
            icon: Zap,
            tone: "positive",
            sub: t ? `Used it in the last 5 minutes · ${t.open_devices} devices signed in` : undefined,
          },
          {
            label: "Active today",
            value: t?.dau,
            icon: Users,
            sub: t ? `${t.wau} in the last 7 days · ${t.mau} in 30` : undefined,
          },
          {
            label: "Sessions",
            value: t?.sessions,
            icon: LogIn,
            sub: t
              ? `${t.sessions_members} by members · ${t.sessions_admins} by admins` +
                (withShared ? ` · ${t.sessions_shared ?? 0} on shared pages` : "")
              : undefined,
          },
          {
            label: "Minutes spent",
            value: t?.minutes,
            icon: Hourglass,
            sub: t ? `${minutesLabel(t.minutes)} ${periodText(days, data)}` : undefined,
          },
          {
            label: "Avg session, minutes",
            value: t?.avg_session_minutes,
            icon: Timer,
            sub: "Time in use per sign-in",
          },
          {
            label: "Avg day, minutes",
            value: t?.avg_daily_minutes,
            icon: Clock,
            sub: "Per person, on days they used it",
          },
          {
            label: "People active",
            value: t?.people_active,
            icon: CalendarCheck,
            sub: `Used it at least once ${periodText(days, data)}`,
          },
          {
            label: "New accounts",
            value: t?.new_accounts,
            icon: UserPlus,
            sub: `Signed up ${periodText(days, data)}`,
          },
        ]}
      />

      <People data={data} onPick={setQuery} />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <DailyUse data={data} />
        <Panel>
          <PanelHeader
            title="Time of day"
            description={`When GitPulse is in use ${periodText(days, data)}, in your time zone.`}
          />
          {data ? <HoursChart data={data.hours} /> : chartLoading()}
        </Panel>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Devices data={data} />
        <Tracked data={data} />
      </div>

      <Devicelist query={query} setQuery={setQuery} withShared={withShared} />

      <p className="text-[12.5px] leading-relaxed text-ink-3">
        A session is one sign-in on one browser. While GitPulse is open and in use, the browser checks in once a
        minute; each 2-minute block with activity counts as 2 minutes spent. A hidden or idle tab counts nothing.
        Signed-out and ended sessions aren&apos;t listed, but they&apos;re kept (a copied sign-in token from them stays
        refused, and they count toward All time). With Include shared, each browser that opened a tracked profile&apos;s shared
        link counts as a session, listed under @login; they can&apos;t be ended, since nobody signed in.
      </p>
    </div>
  );
}

// ── People: online, last seen, usage ────────────────────────────────────────

function People({ data, onPick }: { data: AdminInsights | undefined; onPick: (email: string) => void }) {
  const { shown: people, pager } = usePaged(data?.people ?? [], 10);
  return (
    <Panel className="pb-2">
      <PanelHeader
        title="People"
        description={
          data
            ? `Everyone with an account, online first. Sessions, time and days are ${periodText(data.all_time ? 0 : data.days, data)}.`
            : undefined
        }
      />
      {!data ? (
        <div className="px-6 pb-4">
          <Skeleton className="h-40 w-full" />
        </div>
      ) : !data.people.length ? (
        <p className="px-6 pb-5 text-[13px] text-ink-3">Nobody to show{data.include_admins ? "" : " without admins"}.</p>
      ) : (
        <>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[880px] text-[13px]">
            <thead className="text-left text-[11.5px] text-ink-3">
              <tr className="border-y border-hairline">
                <th className="px-6 py-2 font-medium">Person</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Last seen</th>
                <th className="px-3 py-2 font-medium">Last device</th>
                <th className="px-3 py-2 text-right font-medium">Signed-in devices</th>
                <th className="px-3 py-2 text-right font-medium">Sessions</th>
                <th className="px-3 py-2 text-right font-medium">Time spent</th>
                <th className="px-6 py-2 text-right font-medium">Active days</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {people.map((p) => (
                <tr key={p.email} className="border-b border-hairline last:border-0 hover:bg-white/[0.02]">
                  <td className="px-6 py-3">
                    <button
                      onClick={() => onPick(p.email)}
                      className="text-left text-ink transition hover:text-indigo-lift"
                      title="Show this person's devices below"
                    >
                      {p.email}
                    </button>
                    {p.admin && (
                      <Badge tone="brand" className="ml-2">
                        Admin
                      </Badge>
                    )}
                    {p.shared && <Badge className="ml-2">Shared</Badge>}
                  </td>
                  <td className="px-3 py-3">
                    {p.online ? (
                      <StatusPill tone="positive">Online</StatusPill>
                    ) : (
                      <StatusPill tone="neutral">Offline</StatusPill>
                    )}
                  </td>
                  <td className="px-3 py-3 text-ink-2" title={formatDateTime(p.last_seen_at)}>
                    {p.online ? "Now" : p.last_seen_at ? relativeTime(p.last_seen_at) : "Never"}
                  </td>
                  <td className="px-3 py-3 text-ink-3">{p.last_device ?? "—"}</td>
                  <td className="px-3 py-3 text-right text-ink-2">{p.devices}</td>
                  <td className="px-3 py-3 text-right text-ink-2">{comma(p.sessions)}</td>
                  <td className="px-3 py-3 text-right text-ink">{minutesLabel(p.minutes)}</td>
                  <td className="px-6 py-3 text-right text-ink-2">{p.active_days}</td>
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

// ── Day by day ──────────────────────────────────────────────────────────────

function DailyUse({ data }: { data: AdminInsights | undefined }) {
  const [metric, setMetric] = useState<DailyMetric | "table">("people");
  return (
    <Panel>
      <PanelHeader
        title="Day by day"
        description="One measure at a time; hover a day for all three."
        action={
          <Tabs value={metric} onValueChange={(v) => setMetric(v as DailyMetric | "table")}>
            <TabsList>
              <TabsTrigger value="people">People</TabsTrigger>
              <TabsTrigger value="minutes">Time</TabsTrigger>
              <TabsTrigger value="sessions">Sign-ins</TabsTrigger>
              <TabsTrigger value="table">Table</TabsTrigger>
            </TabsList>
          </Tabs>
        }
      />
      {!data ? chartLoading() : metric === "table" ? <DailyTable data={data.daily} /> : <DailyChart data={data.daily} metric={metric} />}
    </Panel>
  );
}

function DailyTable({ data }: { data: AdminInsights["daily"] }) {
  const rows = [...data].reverse().filter((d) => d.people || d.minutes || d.sessions);
  const { shown, pager } = usePaged(rows, 7);
  if (!rows.length) return <p className="px-6 pb-6 text-[13px] text-ink-3">No activity in this period.</p>;
  return (
    <>
    <div className="px-6 pb-4">
      <table className="w-full text-[13px]">
        <thead className="text-left text-[11.5px] text-ink-3">
          <tr>
            <th className="py-1.5 font-medium">Day</th>
            <th className="py-1.5 text-right font-medium">People</th>
            <th className="py-1.5 text-right font-medium">Time spent</th>
            <th className="py-1.5 text-right font-medium">Sign-ins</th>
          </tr>
        </thead>
        <tbody className="tabular-nums text-ink-2">
          {shown.map((d) => (
            <tr key={d.day} className="border-t border-hairline">
              <td className="py-1.5">{dayLabel(d.day)}</td>
              <td className="py-1.5 text-right">{comma(d.people)}</td>
              <td className="py-1.5 text-right">{minutesLabel(d.minutes)}</td>
              <td className="py-1.5 text-right">{comma(d.sessions)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {pager}
    </>
  );
}

// ── Devices and stored data ─────────────────────────────────────────────────

function Devices({ data }: { data: AdminInsights | undefined }) {
  const [by, setBy] = useState<"browsers" | "systems">("browsers");
  const rows = (data?.[by] ?? []).map((r) => ({ label: r.name, value: r.count }));
  const total = rows.reduce((n, r) => n + r.value, 0);
  return (
    <Panel className="pb-5">
      <PanelHeader
        title="Devices"
        description={data ? `Sessions used ${periodText(data.all_time ? 0 : data.days, data)}.` : undefined}
        action={
          <Tabs value={by} onValueChange={(v) => setBy(v as "browsers" | "systems")}>
            <TabsList>
              <TabsTrigger value="browsers">Browser</TabsTrigger>
              <TabsTrigger value="systems">System</TabsTrigger>
            </TabsList>
          </Tabs>
        }
      />
      <div className="px-6">
        {!data ? (
          <Skeleton className="h-32 w-full" />
        ) : rows.length ? (
          <Bars rows={rows} total={total} />
        ) : (
          <p className="text-[13px] text-ink-3">No sessions in this period.</p>
        )}
      </div>
    </Panel>
  );
}

function Tracked({ data }: { data: AdminInsights | undefined }) {
  const total = data?.tracked.reduce((n, r) => n + r.count, 0) ?? 0;
  const { shown: tracked, pager } = usePaged(data?.tracked ?? [], 8);
  return (
    <Panel className="pb-3">
      <PanelHeader
        title="What we store"
        description={data ? `${comma(total)} records across ${data.tracked.length} collections, everyone included.` : undefined}
      />
      {!data ? (
        <div className="px-6 pb-3">
          <Skeleton className="h-32 w-full" />
        </div>
      ) : (
        <>
        <div className="px-6">
          <table className="w-full text-[13px]">
            <tbody>
              {tracked.map((r) => (
                <tr key={r.name} className="border-b border-hairline last:border-0 align-top">
                  <td className="py-2 pr-3">
                    <span className="font-mono text-[12px] text-ink">{r.name}</span>
                    {r.about && <span className="block text-[12px] text-ink-3">{r.about}</span>}
                  </td>
                  <td className="py-2 text-right tabular-nums text-ink-2">{comma(r.count)}</td>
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

// ── Signed-in devices ───────────────────────────────────────────────────────

const FILTER_HELP: Record<SessionFilter, string> = {
  active: "Devices used in the last 5 minutes.",
  signed_in: "Every device that is still signed in, most recently used first.",
};

function Devicelist({
  query,
  setQuery,
  withShared,
}: {
  query: string;
  setQuery: (q: string) => void;
  withShared: boolean;
}) {
  const router = useRouter();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<SessionFilter>("signed_in");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const { data, isLoading } = useQuery({
    queryKey: ["admin", "sessions", filter, withShared],
    queryFn: () => adminApi.sessions(filter, withShared),
    refetchInterval: 30_000,
  });

  const q = query.trim().toLowerCase();
  const rows = (data ?? []).filter((s) => !q || s.email.toLowerCase().includes(q));
  const { shown, pager } = usePaged(rows, 10, filter);
  // Narrowed to one person: offer to sign them out everywhere.
  const person =
    q && rows.length && !rows[0].shared && rows.every((s) => s.email === rows[0].email) ? rows[0].email : null;

  const done = (msg: string) => {
    setError("");
    setNotice(msg);
    qc.invalidateQueries({ queryKey: ["admin"] });
  };
  const [confirm, confirmDialog] = useConfirm();
  const endOne = useMutation({
    mutationFn: (s: Session) => adminApi.endSession(s.id),
    onSuccess: (_, s) =>
      s.current
        ? router.replace("/login")
        : done(`Ended ${s.email}'s session on ${s.browser} (${s.os}). They'll be signed out within a minute.`),
    onError: (e) => setError(authMessage(e)),
  });
  const endAll = useMutation({
    mutationFn: (email: string) => adminApi.signOutEverywhere(email),
    onSuccess: (r, email) =>
      done(`Signed ${email} out of ${r.ended} session${r.ended === 1 ? "" : "s"} on every device.`),
    onError: (e) => setError(authMessage(e)),
  });

  const confirmEnd = async (s: Session) => {
    const ok = await confirm(
      s.current
        ? { title: "Sign yourself out?", body: "This is your own session on this device.", confirm: "Sign out", danger: true }
        : {
            title: "End this session?",
            body: `${s.email} will be signed out on ${s.browser} (${s.os}) and has to sign in again there.`,
            confirm: "End session",
            danger: true,
          },
    );
    if (ok) endOne.mutate(s);
  };

  return (
    <div className="space-y-4">
      {confirmDialog}
      <FormAlert>{error}</FormAlert>
      {notice && <FormAlert tone="info">{notice}</FormAlert>}

      <Panel className="pb-2">
        <PanelHeader
          title="Signed-in devices"
          description={FILTER_HELP[filter]}
          action={
            <Tabs value={filter} onValueChange={(v) => setFilter(v as SessionFilter)}>
              <TabsList>
                <TabsTrigger value="active">Online</TabsTrigger>
                <TabsTrigger value="signed_in">All signed in</TabsTrigger>
              </TabsList>
            </Tabs>
          }
        />

        <div className="flex flex-wrap items-center gap-3 px-6 pb-4">
          <div className="w-full max-w-xs">
            <SearchInput value={query} onChange={setQuery} placeholder="Filter by email" />
          </div>
          {person && (
            <Button
              variant="danger"
              size="sm"
              className="gap-1.5"
              loading={endAll.isPending}
              onClick={async () => {
                const ok = await confirm({
                  title: "Sign out everywhere?",
                  body: `${person} will be signed out on every device, including ones not listed here.`,
                  confirm: "Sign out everywhere",
                  danger: true,
                });
                if (ok) endAll.mutate(person);
              }}
            >
              {!endAll.isPending && <LogOut className="size-3.5" />} Sign {person} out everywhere
            </Button>
          )}
          {data && (
            <span className="ml-auto text-[12.5px] text-ink-3">
              {rows.length} device{rows.length === 1 ? "" : "s"}
            </span>
          )}
        </div>

        {isLoading ? (
          <div className="px-6 pb-4">
            <Skeleton className="h-48 w-full" />
          </div>
        ) : !rows.length ? (
          <EmptyState
            icon={<MonitorSmartphone className="size-6" />}
            title="No devices"
            description={q ? "Nobody matching that email in this list." : "Nothing in this list right now."}
          />
        ) : (
          <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-[13px]">
              <thead className="text-left text-[11.5px] text-ink-3">
                <tr className="border-y border-hairline">
                  <th className="px-6 py-2 font-medium">Person</th>
                  <th className="px-3 py-2 font-medium">Device</th>
                  <th className="px-3 py-2 font-medium">IP address</th>
                  <th className="px-3 py-2 font-medium">Signed in</th>
                  <th className="px-3 py-2 font-medium">Last active</th>
                  <th className="px-3 py-2 text-right font-medium">Time spent</th>
                  <th className="px-3 py-2 font-medium">State</th>
                  <th className="px-6 py-2" />
                </tr>
              </thead>
              <tbody>
                {shown.map((s) => (
                  <tr key={s.id} className="border-b border-hairline last:border-0 hover:bg-white/[0.02]">
                    <td className="px-6 py-3">
                      <button
                        onClick={() => setQuery(s.email)}
                        className="text-left text-ink transition hover:text-indigo-lift"
                        title="Show only this person's devices"
                      >
                        {s.email}
                      </button>
                      {s.current && <span className="ml-2 text-[11.5px] text-indigo-lift">This device</span>}
                      {s.shared && <Badge className="ml-2">Shared</Badge>}
                    </td>
                    <td className="px-3 py-3" title={s.user_agent}>
                      <span className="flex items-center gap-2.5">
                        <DeviceIcon s={s} />
                        <span className="text-ink-2">
                          {s.browser}
                          <span className="block text-[12px] text-ink-3">{s.os}</span>
                        </span>
                      </span>
                    </td>
                    <td className="px-3 py-3 font-mono text-[12px] text-ink-3">{s.ip || "—"}</td>
                    <td className="px-3 py-3 text-ink-2" title={formatDateTime(s.signed_in_at)}>
                      {s.signed_in_at ? relativeTime(s.signed_in_at) : "—"}
                    </td>
                    <td className="px-3 py-3 text-ink-2" title={formatDateTime(s.last_seen_at)}>
                      {s.last_seen_at ? relativeTime(s.last_seen_at) : "—"}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums text-ink-2">{minutesLabel(s.active_minutes)}</td>
                    <td className="px-3 py-3">
                      <SessionState s={s} />
                    </td>
                    <td className="px-6 py-3 text-right">
                      {!s.shared && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="gap-1 text-negative hover:text-negative"
                        disabled={endOne.isPending}
                        onClick={() => confirmEnd(s)}
                      >
                        <X className="size-3.5" /> End
                      </Button>
                      )}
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
    </div>
  );
}
