"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import {
  Avatar,
  canChangePlan,
  PlanBadge,
  PlanPicker,
  RoleBadge,
  subscriptionText,
  useMemberActions,
  useMembers,
} from "@/components/admin/member-bits";
import { AddAdmin } from "@/components/admin/add-admin";
import { useConsole } from "@/components/admin/console";
import { FormAlert } from "@/components/auth/auth-ui";
import { Panel, PanelHeader } from "@/components/ui/card";
import { usePaged } from "@/components/ui/data-table";
import { Empty } from "@/components/ui/empty";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { Badge, SearchInput, Skeleton } from "@/components/ui/primitives";
import type { Member, Plan } from "@/lib/auth";
import { formatDate, formatDateTime, minutesLabel, relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Anyone can sign up, so there's nothing to approve here: this is the list of
 * people with an account. Each opens their own page. */
export default function MembersPage() {
  const { data, isLoading } = useMembers();
  const { owner } = useConsole();
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState("all");
  const unfinished = (data ?? []).filter((m) => m.unfinished).length;
  const [error, setError] = useState("");
  const { setPlan } = useMemberActions(setError);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data ?? []).filter(
      (m) =>
        (only === "all" || !!m.unfinished) &&
        (!q ||
          m.email.includes(q) ||
          (m.name ?? "").toLowerCase().includes(q) ||
          (m.github_login ?? "").toLowerCase().includes(q)),
    );
  }, [data, query, only]);
  const { shown, pager } = usePaged(rows, 20, `${only}|${query}`);

  return (
    <Panel>
      <PanelHeader
        title="Members"
        description="Give someone a plan without paying here."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Tabs value={only} onValueChange={setOnly}>
              <TabsList>
                <TabsTrigger value="all">All</TabsTrigger>
                <TabsTrigger value="unfinished">
                  Not finished <span className="ml-1.5 text-ink-3 tabular-nums">{unfinished}</span>
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <SearchInput value={query} onChange={setQuery} placeholder="Search members" />
            {owner && <AddAdmin />}
          </div>
        }
      />
      {error && (
        <div className="px-6 pb-4">
          <FormAlert>{error}</FormAlert>
        </div>
      )}
      {isLoading ? (
        <ListSkeleton />
      ) : !rows.length ? (
        <Empty compact art={query ? "search" : "people"} title={query ? `No results for “${query}”` : only === "all" ? "No members yet" : "Everyone finished signing up"} />
      ) : (
        <>
          <Heads />
          <ul className="divide-y divide-hairline border-t border-hairline lg:border-t-0">
            {shown.map((m) => (
              <MemberRow
                key={m.email}
                m={m}
                planBusy={setPlan.isPending && setPlan.variables?.email === m.email}
                onSetPlan={(plan) => setPlan.mutate({ email: m.email, plan })}
              />
            ))}
          </ul>
        </>
      )}
      {pager}
    </Panel>
  );
}

// The header and every row share these, so the columns line up.
const COLUMNS = "lg:grid lg:grid-cols-[minmax(0,2.6fr)_minmax(0,1.5fr)_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,.8fr)] lg:items-center lg:gap-5";
const ACTION = "flex shrink-0 justify-end lg:w-32";

function Heads() {
  return (
    <div className="hidden items-center gap-4 border-y border-hairline px-6 py-2 text-[11.5px] font-medium text-ink-3 lg:flex" aria-hidden>
      <div className={cn("min-w-0 flex-1", COLUMNS)}>
        <span>Member</span>
        <span>GitHub</span>
        <span>Plan</span>
        <span>Last seen</span>
        <span>Joined</span>
        <span>Time spent</span>
      </div>
      <div className={ACTION} />
    </div>
  );
}

function MemberRow({
  m,
  planBusy,
  onSetPlan,
}: {
  m: Member;
  planBusy: boolean;
  onSetPlan: (plan: Plan) => void;
}) {
  const others = m.shares_github_with?.length ?? 0;
  const github = m.unfinished && !m.github_login ? "Not connected" : m.github_login ? `@${m.github_login}` : m.signed_up ? "Not connected" : "Not signed up";
  const billing = subscriptionText(m).replace(/^ · /, "");
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 transition-colors hover:bg-white/[0.02]">
      <Link
        href={`/admin/members/${encodeURIComponent(m.email)}`}
        className={cn("min-w-0 flex-1 rounded-control py-3 text-[13px] focus-visible:outline-2 focus-visible:outline-indigo-lift", COLUMNS)}
      >
        <span className="flex min-w-0 items-center gap-3">
          <Avatar m={m} />
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="truncate text-[13.5px] font-medium text-ink">{m.name || m.email}</span>
              <RoleBadge m={m} />
              {m.unfinished && <Badge tone="warning">{m.unfinished === "verify" ? "email not verified" : "never came in"}</Badge>}
              {m.plan && (
                <span className="lg:hidden">
                  <PlanBadge m={m} />
                </span>
              )}
            </span>
            {m.name && <span className="block truncate text-[12.5px] text-ink-3">{m.email}</span>}
            {/* Narrow screens: the columns as one line. */}
            <span className="block text-[12.5px] text-ink-3 lg:hidden">
              {[github, m.signed_up && `last seen ${relativeTime(m.last_seen_at)}`, billing].filter(Boolean).join(" · ")}
            </span>
          </span>
        </span>
        <Cell label="GitHub">
          <span className={cn("block truncate", m.github_login ? "text-ink-2" : "text-ink-3")}>{github}</span>
          {others > 0 && (
            <span className="block truncate text-[12px] text-ink-3" title={`Same GitHub account as ${m.shares_github_with.join(", ")}`}>
              Shared with {others === 1 ? m.shares_github_with[0] : `${others} others`}
            </span>
          )}
        </Cell>
        <Cell label="Plan">
          {m.plan && <PlanBadge m={m} />}
          {billing && <span className="mt-1 block text-[12px] text-ink-3">{billing}</span>}
        </Cell>
        <Cell label="Last seen" title={formatDateTime(m.last_seen_at)}>
          {m.signed_up ? relativeTime(m.last_seen_at) : "Never"}
        </Cell>
        <Cell label="Joined" title={formatDateTime(m.joined_at)}>
          {m.joined_at ? formatDate(m.joined_at) : "—"}
        </Cell>
        <Cell label="Time spent">
          <span className="tabular-nums">{m.minutes ? minutesLabel(m.minutes) : "—"}</span>
        </Cell>
      </Link>
      <div className={ACTION}>{canChangePlan(m) && <PlanPicker m={m} busy={planBusy} onPick={onSetPlan} />}</div>
    </li>
  );
}

function Cell({ label, title, children }: { label: string; title?: string; children: ReactNode }) {
  return (
    <span className="hidden min-w-0 text-ink-2 lg:block" title={title}>
      <span className="sr-only">{label}: </span>
      {children}
    </span>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-3 px-6 pb-6">
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  );
}
