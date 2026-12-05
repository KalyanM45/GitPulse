"use client";

import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Github,
  Inbox,
  RefreshCw,
  UserRound,
  Users,
  Zap,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { ActivityTable } from "@/components/admin/activity-chart-table";
import { DeviceIcon, SessionState } from "@/components/admin/session-bits";
import { FormAlert } from "@/components/auth/auth-ui";
import { KpiGrid } from "@/components/dashboard/kpi";
import { Panel, PanelHeader } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { Skeleton, StatusPill } from "@/components/ui/primitives";
import { adminApi, authMessage, type AdminOverview, type Session } from "@/lib/auth";
import { ACCENT } from "@/lib/chart-palette";
import { relativeTime } from "@/lib/format";

// Recharts on its own chunk: the figures above render first.
const ActivityChart = dynamic(() => import("@/components/admin/activity-chart").then((m) => m.ActivityChart), {
  ssr: false,
  loading: () => <div className="mx-6 h-64 animate-pulse rounded-xl bg-white/[0.03]" />,
});

export default function AdminOverviewPage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin", "overview"],
    queryFn: adminApi.overview,
    refetchInterval: 60_000,
  });

  if (error) return <FormAlert>{authMessage(error, "Couldn't load the overview.")}</FormAlert>;

  return (
    <div className="space-y-6">
      <KpiGrid
        fourUp
        loading={isLoading}
        kpis={[
          {
            label: "Active now",
            value: data?.activity.active_now,
            icon: Zap,
            tone: "positive",
            sub: "Used GitPulse in the last 15 minutes",
          },
          {
            label: "Active today",
            value: data?.activity.day,
            icon: UserRound,
            sub: data ? `${data.activity.week} this week · ${data.activity.month} this month` : undefined,
          },
          {
            label: "Members",
            value: data?.people.members,
            icon: Users,
            sub: data ? `${data.people.signed_up} signed up · ${data.people.admins} admin` : undefined,
          },
          {
            label: "GitHub connected",
            value: data?.people.github_connected,
            icon: Github,
            sub: data
              ? data.people.needs_reconnect
                ? `${data.people.needs_reconnect} need to reconnect`
                : "All connections working"
              : undefined,
          },
        ]}
      />

      {data ? <Attention data={data} /> : <Skeleton className="h-28 w-full rounded-2xl" />}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Activity data={data} />
        <Plans data={data} />
      </div>

      <SyncHealth data={data} />

      <div className="grid gap-6 lg:grid-cols-2">
        <Devices data={data} />
        <RecentSignIns sessions={data?.recent_sign_ins} />
      </div>
    </div>
  );
}

// ── Needs attention ─────────────────────────────────────────────────────────

function Attention({ data }: { data: AdminOverview }) {
  const failed = data.accounts.filter((a) => a.status === "failed");
  const items: ReactNode[] = [];

  if (data.people.pending_requests) {
    items.push(
      <AttentionRow
        key="requests"
        icon={<Inbox className="size-4 text-indigo-lift" />}
        title={`${data.people.pending_requests} access request${data.people.pending_requests === 1 ? "" : "s"} waiting`}
        action={<Link href="/admin/access" className="text-indigo-lift hover:text-white">Review</Link>}
      />,
    );
  }
  for (const r of data.reconnect) {
    items.push(
      <AttentionRow
        key={`rc-${r.email}`}
        icon={<AlertTriangle className="size-4 text-warning" />}
        title={`${r.email} needs to reconnect GitHub${r.login ? ` (@${r.login})` : ""}`}
        detail={
          r.reason === "token_refused"
            ? `GitHub refused the token${r.since ? ` ${relativeTime(r.since)}` : ""}${r.request ? ` on ${r.request}` : ""}. They'll see the Reconnect screen next time they visit.`
            : "The server can no longer read the saved token (encryption key changed)."
        }
      />,
    );
  }
  for (const a of failed) {
    items.push(
      <AttentionRow
        key={`sync-${a.login}`}
        icon={<RefreshCw className="size-4 text-negative" />}
        title={`Last sync of @${a.login} failed${a.finished_at ? ` ${relativeTime(a.finished_at)}` : ""}`}
        detail={a.error ?? undefined}
      />,
    );
  }

  return (
    <Panel>
      <PanelHeader title="Needs your attention" />
      <div className="px-6 pb-5">
        {items.length ? (
          <ul className="divide-y divide-hairline">{items}</ul>
        ) : (
          <p className="flex items-center gap-2 text-[13.5px] text-ink-2">
            <CheckCircle2 className="size-4 text-positive" /> All clear: no waiting requests, broken connections or
            failed syncs.
          </p>
        )}
      </div>
    </Panel>
  );
}

function AttentionRow({ icon, title, detail, action }: { icon: ReactNode; title: string; detail?: string; action?: ReactNode }) {
  return (
    <li className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] font-medium text-ink">{title}</p>
        {detail && <p className="mt-0.5 text-[12.5px] leading-relaxed break-words text-ink-3">{detail}</p>}
      </div>
      {action && <span className="shrink-0 text-[13px] font-medium">{action}</span>}
    </li>
  );
}

// ── Activity over time ──────────────────────────────────────────────────────

function Activity({ data }: { data: AdminOverview | undefined }) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const total = data?.daily.reduce((n, d) => n + d.sign_ins, 0) ?? 0;
  return (
    <Panel className="pb-4">
      <PanelHeader
        title="Sign-ins and new accounts"
        description={
          data
            ? `${total} sign-in${total === 1 ? "" : "s"} in the last 30 days. Sign-ins are counted from when session tracking was switched on.`
            : undefined
        }
        action={
          <Tabs value={view} onValueChange={(v) => setView(v as "chart" | "table")}>
            <TabsList>
              <TabsTrigger value="chart">Chart</TabsTrigger>
              <TabsTrigger value="table">Table</TabsTrigger>
            </TabsList>
          </Tabs>
        }
      />
      {!data ? (
        <div className="px-6">
          <Skeleton className="h-64 w-full" />
        </div>
      ) : view === "chart" ? (
        <ActivityChart data={data.daily} />
      ) : (
        <ActivityTable data={data.daily} />
      )}
    </Panel>
  );
}

// ── Plans ───────────────────────────────────────────────────────────────────

function Plans({ data }: { data: AdminOverview | undefined }) {
  const rows = data
    ? [
        { label: "Free", value: data.plans.free, hint: "Sync once every 48 hours" },
        { label: "Pro, paying", value: data.plans.pro_paid, hint: "Active subscription" },
        { label: "Pro, given by an admin", value: data.plans.pro_granted, hint: "No payment" },
        { label: "Pro, other", value: data.plans.pro_other, hint: "Admins, or billing switched off" },
      ]
    : [];
  return (
    <Panel className="pb-5">
      <PanelHeader title="Plans" description="Every member, by the plan they have." />
      <div className="space-y-4 px-6">
        {!data ? <Skeleton className="h-40 w-full" /> : <Bars rows={rows} total={data.people.members} />}
      </div>
    </Panel>
  );
}

/** Horizontal bars in one hue: these are amounts, not categories to tell apart. */
function Bars({ rows, total }: { rows: { label: string; value: number; hint?: string }[]; total: number }) {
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

// ── GitHub accounts and syncs ───────────────────────────────────────────────

const SYNC_TONE = { done: "positive", running: "brand", failed: "negative", never: "neutral" } as const;
const SYNC_LABEL = { done: "Synced", running: "Syncing", failed: "Failed", never: "Never synced" };

function SyncHealth({ data }: { data: AdminOverview | undefined }) {
  return (
    <Panel className="pb-2">
      <PanelHeader
        title="GitHub accounts and syncs"
        description="One row per GitHub account. People who connected the same account share its data and its sync."
      />
      {!data ? (
        <div className="px-6 pb-4">
          <Skeleton className="h-24 w-full" />
        </div>
      ) : !data.accounts.length ? (
        <p className="px-6 pb-5 text-[13px] text-ink-3">Nobody has connected GitHub yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-[13px]">
            <thead className="text-left text-[11.5px] text-ink-3">
              <tr className="border-b border-hairline">
                <th className="px-6 py-2 font-medium">Account</th>
                <th className="px-3 py-2 font-medium">People</th>
                <th className="px-3 py-2 font-medium">Last sync</th>
                <th className="px-6 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {data.accounts.map((a) => (
                <tr key={a.login ?? a.people.join()} className="border-b border-hairline last:border-0 align-top">
                  <td className="px-6 py-3 font-medium text-ink">@{a.login}</td>
                  <td className="px-3 py-3 text-ink-2">{a.people.join(", ")}</td>
                  <td className="px-3 py-3 text-ink-2">{a.last_sync_at ? relativeTime(a.last_sync_at) : "—"}</td>
                  <td className="px-6 py-3">
                    <StatusPill tone={SYNC_TONE[a.status]}>{SYNC_LABEL[a.status]}</StatusPill>
                    {a.error && <p className="mt-1 max-w-sm text-[12px] text-ink-3">{a.error}</p>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

// ── Devices ─────────────────────────────────────────────────────────────────

function Devices({ data }: { data: AdminOverview | undefined }) {
  const [by, setBy] = useState<"browsers" | "systems">("browsers");
  const rows = (data?.[by] ?? []).map((r) => ({ label: r.name, value: r.count }));
  const total = rows.reduce((n, r) => n + r.value, 0);
  return (
    <Panel className="pb-5">
      <PanelHeader
        title="Devices"
        description="Sessions used in the last 30 days."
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
          <p className="text-[13px] text-ink-3">No sessions recorded yet.</p>
        )}
      </div>
    </Panel>
  );
}

// ── Recent sign-ins ─────────────────────────────────────────────────────────

function RecentSignIns({ sessions }: { sessions: Session[] | undefined }) {
  return (
    <Panel className="pb-3">
      <PanelHeader
        title="Recent sign-ins"
        action={
          <Link href="/admin/sessions" className="text-[13px] font-medium text-indigo-lift hover:text-white">
            All sessions
          </Link>
        }
      />
      {!sessions ? (
        <div className="px-6 pb-3">
          <Skeleton className="h-32 w-full" />
        </div>
      ) : !sessions.length ? (
        <p className="px-6 pb-3 text-[13px] text-ink-3">No sign-ins recorded yet.</p>
      ) : (
        <ul className="divide-y divide-hairline">
          {sessions.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-6 py-2.5">
              <DeviceIcon s={s} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] text-ink">{s.email}</p>
                <p className="text-[12px] text-ink-3">
                  {s.browser} on {s.os} · {s.signed_in_at ? relativeTime(s.signed_in_at) : "—"}
                </p>
              </div>
              <SessionState s={s} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
