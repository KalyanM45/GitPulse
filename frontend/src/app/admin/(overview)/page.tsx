"use client";

import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Bug, CheckCircle2, Crown, Github, RefreshCw, UserPlus, Users } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Bars } from "@/components/admin/bars";
import { FormAlert } from "@/components/auth/auth-ui";
import { KpiGrid } from "@/components/dashboard/kpi";
import { Panel, PanelHeader } from "@/components/ui/card";
import { usePaged } from "@/components/ui/data-table";
import { Empty } from "@/components/ui/empty";
import { Skeleton, StatusPill } from "@/components/ui/primitives";
import { adminApi, authMessage, type AdminOverview } from "@/lib/auth";
import { relativeTime } from "@/lib/format";

/** Members, GitHub connections, plans and syncs. Who's online and usage live in Sessions. */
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
          {
            label: "Paid plans",
            value: data ? data.plans.pro_paid + data.plans.pro_granted + data.plans.pro_other : undefined,
            icon: Crown,
            sub: data
              ? `${data.plans.by_tier.pro} Pro · ${data.plans.by_tier.pro_max} Pro Max · ${data.plans.pro_paid} paying`
              : undefined,
          },
          {
            label: "Signed up",
            value: data?.people.signed_up,
            icon: UserPlus,
            sub: "Anyone with a verified email can join",
          },
        ]}
      />

      {data ? <Attention data={data} /> : <Skeleton className="h-28 w-full rounded-2xl" />}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <SyncHealth data={data} />
        <Plans data={data} />
      </div>
    </div>
  );
}

// ── Needs attention ─────────────────────────────────────────────────────────

function Attention({ data }: { data: AdminOverview }) {
  const failed = data.accounts.filter((a) => a.status === "failed");
  const items: ReactNode[] = [];
  const waiting = data.people.signed_up - data.people.github_connected;

  if (data.open_problems)
    items.push(
      <AttentionRow
        key="problems"
        icon={<Bug className="size-4 text-negative" />}
        title={`${data.open_problems} open error${data.open_problems === 1 ? "" : "s"} in the last 30 days`}
        detail="Sign-ins, GitHub connections, syncs, API requests and pages that failed."
        action={<ReviewLink href="/admin/errors" />}
      />,
    );
  if (waiting > 0)
    items.push(
      <AttentionRow
        key="waiting"
        icon={<Github className="size-4 text-warning" />}
        title={`${waiting} signed up but ${waiting === 1 ? "hasn't" : "haven't"} connected GitHub`}
        detail="They have an account and no dashboard yet."
        action={<ReviewLink href="/admin/members" />}
      />,
    );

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
            <CheckCircle2 className="size-4 text-positive" /> All clear: no open errors, broken connections or failed syncs.
          </p>
        )}
      </div>
    </Panel>
  );
}

function ReviewLink({ href }: { href: string }) {
  return (
    <Link href={href} className="text-indigo-lift hover:text-white">
      Review
    </Link>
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

// ── Plans ───────────────────────────────────────────────────────────────────

function Plans({ data }: { data: AdminOverview | undefined }) {
  const rows = data
    ? [
        { label: "Free", value: data.plans.by_tier.free, hint: "Followers daily, repositories every 48 h" },
        { label: "Pro", value: data.plans.by_tier.pro, hint: "Followers every 12 h, repositories daily" },
        { label: "Pro Max", value: data.plans.by_tier.pro_max, hint: "Followers every 3 h; includes admins" },
        { label: "Paying", value: data.plans.pro_paid, hint: "Active subscription, either tier" },
        { label: "Given by an admin", value: data.plans.pro_granted, hint: "No payment" },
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

// ── GitHub accounts and syncs ───────────────────────────────────────────────

const SYNC_TONE = { done: "positive", running: "brand", queued: "neutral", failed: "negative", never: "neutral" } as const;
const SYNC_LABEL = { done: "Synced", running: "Syncing", queued: "In line", failed: "Failed", never: "Never synced" };

function SyncHealth({ data }: { data: AdminOverview | undefined }) {
  const { shown, pager } = usePaged(data?.accounts ?? [], 10);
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
        <Empty compact art="people" title="Nobody has connected GitHub yet" />
      ) : (
        <>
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
              {shown.map((a) => (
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
        {pager}
        </>
      )}
    </Panel>
  );
}
