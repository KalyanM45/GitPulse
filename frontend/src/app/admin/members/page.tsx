"use client";

import { ChevronRight } from "lucide-react";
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
import { SearchInput, Skeleton } from "@/components/ui/primitives";
import type { Member, Plan } from "@/lib/auth";
import { relativeTime } from "@/lib/format";

/** Anyone can sign up, so there's nothing to approve here: this is the list of
 * people with an account. Each opens their own page. */
export default function MembersPage() {
  const { data, isLoading } = useMembers();
  const { owner } = useConsole();
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const { setPlan } = useMemberActions(setError);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data ?? []).filter(
      (m) =>
        !q ||
        m.email.includes(q) ||
        (m.name ?? "").toLowerCase().includes(q) ||
        (m.github_login ?? "").toLowerCase().includes(q),
    );
  }, [data, query]);
  const { shown, pager } = usePaged(rows, 20, query);

  return (
    <Panel>
      <PanelHeader
        title="Members"
        description="Everyone with an account. Anyone can sign up; give someone a plan without paying here."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput value={query} onChange={setQuery} placeholder="Search members" />
            {owner && <AddAdmin />}
          </div>
        }
      />
      <div className="space-y-4 px-6 pb-6">
        <FormAlert>{error}</FormAlert>

        {isLoading ? (
          <ListSkeleton />
        ) : !rows.length ? (
          <Empty compact art={query ? "search" : "people"} title={query ? `No results for “${query}”` : "No members yet"} className="mx-0 mb-0" />
        ) : (
          <ul className="divide-y divide-hairline">
            {shown.map((m) => (
              <MemberRow
                key={m.email}
                m={m}
                planBusy={setPlan.isPending && setPlan.variables?.email === m.email}
                onSetPlan={(plan) => setPlan.mutate({ email: m.email, plan })}
              />
            ))}
          </ul>
        )}
      </div>
      {pager}
    </Panel>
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
  return (
    <li className="flex flex-wrap items-center justify-between gap-4 py-3">
      <RowLink email={m.email} className="flex items-center gap-3">
        <Avatar m={m} />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[13.5px] font-medium text-ink">{m.name || m.email}</span>
            {m.name && <span className="truncate text-[12.5px] text-ink-3">{m.email}</span>}
            <RoleBadge m={m} />
            {m.plan && <PlanBadge m={m} />}
          </div>
          <div className="text-[12.5px] text-ink-3">
            {!m.signed_up
              ? m.role === "admin"
                ? "Admin, hasn't signed up yet"
                : m.granted
                ? "Plan given, hasn't signed up yet"
                : "Member, hasn't signed up yet"
              : m.github_login
                ? `@${m.github_login} · last seen ${relativeTime(m.last_seen_at)}`
                : `Signed up, GitHub not connected · last seen ${relativeTime(m.last_seen_at)}`}
            {subscriptionText(m)}
            {m.shares_github_with?.length ? ` · shares GitHub with ${m.shares_github_with.join(", ")}` : ""}
          </div>
        </div>
      </RowLink>
      <div className="flex items-center gap-1">
        {canChangePlan(m) && <PlanPicker m={m} busy={planBusy} onPick={onSetPlan} />}
      </div>
    </li>
  );
}

/** The clickable part of a row: opens the member's page. */
function RowLink({ email, className, children }: { email: string; className?: string; children: ReactNode }) {
  return (
    <Link
      href={`/admin/members/${encodeURIComponent(email)}`}
      className={
        "group -m-2 flex min-w-0 flex-1 items-start rounded-xl p-2 transition-colors " +
        "hover:bg-glass focus-visible:outline-2 focus-visible:outline-indigo-lift"
      }
    >
      <div className={"min-w-0 flex-1 " + (className ?? "")}>{children}</div>
      <ChevronRight className="mt-1 ml-2 size-4 shrink-0 text-ink-3" />
    </Link>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-3 py-2">
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  );
}
