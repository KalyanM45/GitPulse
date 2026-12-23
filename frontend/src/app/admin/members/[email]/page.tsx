"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, KeyRound, LogOut, Mail, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { actionText } from "@/components/admin/actions";
import { useConsole } from "@/components/admin/console";
import {
  Avatar,
  canChangePlan,
  Detail,
  GitHubLink,
  PlanBadge,
  PlanPicker,
  subscriptionText,
  useMemberActions,
  RoleBadge,
} from "@/components/admin/member-bits";
import { problemTitle, SOURCE_LABEL } from "@/components/admin/problems";
import { SessionState } from "@/components/admin/session-bits";
import { SetPassword } from "@/components/admin/set-password";
import { FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/card";
import { useConfirm } from "@/components/ui/confirm";
import { Badge, Skeleton, StatusPill } from "@/components/ui/primitives";
import { adminApi, authMessage, type MemberDetail } from "@/lib/auth";
import { comma, formatDate, formatDateTime, minutesLabel, relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

/** One member's account health. Never shows what's on their dashboard. */
export default function MemberPage() {
  const { email: raw } = useParams<{ email: string }>();
  const email = decodeURIComponent(raw);
  const { data, error } = useQuery({
    queryKey: ["admin", "member", email],
    queryFn: () => adminApi.member(email),
    refetchInterval: 60_000,
  });

  return (
    <div className="space-y-6">
      <Link href="/admin/members" className="inline-flex items-center gap-1.5 text-[13px] text-ink-3 hover:text-ink">
        <ArrowLeft className="size-3.5" /> Members
      </Link>
      {error && !data ? (
        <FormAlert>{authMessage(error, "Couldn't load this member.")}</FormAlert>
      ) : !data ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <Loaded d={data} />
      )}
    </div>
  );
}

function Loaded({ d }: { d: MemberDetail }) {
  const m = d.member;
  return (
    <>
      <div className="flex items-center gap-4">
        <Avatar m={m} size={44} />
        <div className="min-w-0">
          <h1 className="text-[20px] font-semibold break-words text-ink">{m.name || m.email}</h1>
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-3">
            {m.name && <span className="break-all">{m.email}</span>}
            <RoleBadge m={m} />
            <PlanBadge m={m} />
          </div>
        </div>
        {(m.signed_up || m.unfinished) && (
          <Button asChild variant="secondary" size="sm" className="ml-auto shrink-0 gap-1.5">
            <Link href={`/admin/emails?to=${encodeURIComponent(m.email)}`}>
              <Mail className="size-3.5" /> Email
            </Link>
          </Button>
        )}
      </div>

      <Steps d={d} />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0 space-y-6">
          <GitHubPanel d={d} />
          <Problems d={d} />
          <Syncs d={d} />
          <Account d={d} />
        </div>
        <div className="min-w-0 space-y-6">
          <Timeline d={d} />
          <Devices d={d} />
          <List title="Admin actions" empty="No admin has changed anything for them.">
            {d.actions.map((a) => (
              <Line key={a.id} title={actionText(a)} detail={a.admin} at={a.at} />
            ))}
          </List>
        </div>
      </div>
    </>
  );
}

// ── How far they got ─────────────────────────────────────────────────────────

const ORDER = ["sign_up", "connect", "first_sync", "done"] as const;
const STEP_LABELS = ["Signed up", "Connected GitHub", "First sync"];
const NEXT: Record<MemberDetail["next_step"], string> = {
  sign_up: "They haven't signed up yet.",
  verify: "They started signing up but never got in. Email them a link to finish.",
  connect: "They have an account but haven't connected GitHub, so they have no dashboard yet.",
  reconnect: "Their GitHub connection has stopped. They need to connect again; their history is kept.",
  first_sync: "GitHub is connected, but no sync has finished yet.",
  done: "Everything is set up.",
};

function Steps({ d }: { d: MemberDetail }) {
  const at = d.next_step === "verify" ? 0 : ORDER.indexOf(d.next_step === "reconnect" ? "connect" : d.next_step);
  return (
    <Panel className="flex flex-wrap items-center gap-x-6 gap-y-3 px-6 py-4">
      <ol className="flex flex-wrap gap-x-5 gap-y-2">
        {STEP_LABELS.map((label, i) => (
          <li key={label} className={cn("flex items-center gap-2 text-[13px]", i < at ? "text-ink" : "text-ink-3")}>
            <span
              className={cn(
                "flex size-5 items-center justify-center rounded-full border",
                i < at ? "border-positive/40 bg-positive/15 text-positive" : "border-hairline-strong",
              )}
            >
              {i < at && <Check className="size-3" strokeWidth={3} />}
            </span>
            {label}
            <span className="sr-only">{i < at ? "(done)" : "(not yet)"}</span>
          </li>
        ))}
      </ol>
      <p className="text-[13px] text-ink-2">{NEXT[d.next_step]}</p>
    </Panel>
  );
}

// ── Panels ───────────────────────────────────────────────────────────────────

function GitHubPanel({ d }: { d: MemberDetail }) {
  const g = d.github;
  return (
    <Panel>
      <PanelHeader
        title="GitHub"
        action={
          g ? (
            <StatusPill tone={g.working ? "positive" : "warning"}>{g.working ? "Working" : "Needs reconnecting"}</StatusPill>
          ) : (
            <StatusPill>Not connected</StatusPill>
          )
        }
      />
      <div className="px-6 pb-5">
        {!g ? (
          <p className="text-[13px] text-ink-3">
            {d.linked_login ? `Disconnected. The account stays linked to @${d.linked_login}.` : "Never connected."}
          </p>
        ) : (
          <dl className="grid grid-cols-[8.5rem_1fr] gap-x-4 gap-y-2.5 text-[13px]">
            <Detail label="Account">
              <GitHubLink login={g.login} />
            </Detail>
            <Detail label="Connected">{formatDateTime(g.connected_at)}</Detail>
            {!g.working && <Detail label="Stopped">{g.stopped_at ? formatDateTime(g.stopped_at) : "Token can't be read"}</Detail>}
            <Detail label="Permissions">{g.scopes.join(", ") || "—"}</Detail>
            <Detail label="Last sync">{g.last_sync_at ? relativeTime(g.last_sync_at) : "Never"}</Detail>
            <Detail label="Next full sync">{g.next_sync_at ? formatDateTime(g.next_sync_at) : "—"}</Detail>
            {g.sync_error && <Detail label="Sync error">{g.sync_error}</Detail>}
            <Detail label="Stored">
              {comma(g.repositories)} repositories · {comma(g.followers)} followers
            </Detail>
            {d.member.shares_github_with.length > 0 && (
              <Detail label="Shares GitHub with">{d.member.shares_github_with.join(", ")}</Detail>
            )}
          </dl>
        )}
      </div>
    </Panel>
  );
}

function Problems({ d }: { d: MemberDetail }) {
  return (
    <List title="Errors they ran into" description="The latest 20." empty="None recorded.">
      {d.problems.map((p) => (
        <Line key={p.id} title={problemTitle(p)} detail={`${SOURCE_LABEL[p.source]} · ${p.where}`} at={p.at} />
      ))}
    </List>
  );
}

const TRIGGER: Record<string, string> = {
  scheduled: "scheduled",
  retry: "retry",
  manual: "they pressed Sync now",
  connect: "after connecting",
};

function Syncs({ d }: { d: MemberDetail }) {
  return (
    <List title="Latest syncs" empty="No syncs in the last 90 days.">
      {d.syncs.map((s) => (
        <Line
          key={s.id}
          title={
            <span className="flex flex-wrap items-center gap-2">
              {s.kind === "followers" ? "Followers check" : "Full sync"}
              {s.status === "failed" && <StatusPill tone="negative">Failed</StatusPill>}
              {s.status === "running" && <StatusPill tone="brand">Running</StatusPill>}
            </span>
          }
          detail={[TRIGGER[s.trigger] ?? s.trigger, s.duration_s != null && `${Math.round(s.duration_s)} s`, s.error]
            .filter(Boolean)
            .join(" · ")}
          at={s.started_at}
        />
      ))}
    </List>
  );
}

const EVENT: Record<string, string> = {
  joined: "Account created",
  github_linked: "Connected GitHub",
  github_connected: "Connected GitHub again",
  github_stopped: "GitHub connection stopped",
  first_sync: "First full sync on record finished",
  visited: "New sign-in session",
};

function Timeline({ d }: { d: MemberDetail }) {
  return (
    <List title="Timeline" empty="Nothing yet.">
      {d.timeline.map((t, i) => (
        <Line
          key={i}
          title={t.kind === "problem" ? problemTitle({ code: t.detail, message: t.detail }) : (EVENT[t.kind] ?? t.kind)}
          detail={t.kind === "problem" ? "Error" : t.detail}
          at={t.at}
        />
      ))}
    </List>
  );
}

const count = (n: number, thing: string) => `${comma(n)} ${thing}${n === 1 ? "" : "s"}`;

function Devices({ d }: { d: MemberDetail }) {
  return (
    <List
      title="Signed-in devices"
      description={`${count(d.usage.sessions, "session")} · ${minutesLabel(d.usage.minutes)} in all, on ${count(d.usage.active_days, "day")}`}
      empty="Not signed in anywhere."
    >
      {d.sessions.map((s) => (
        <Line
          key={s.id}
          title={
            <span className="flex flex-wrap items-center gap-2">
              {s.browser} on {s.os} <SessionState s={s} />
            </span>
          }
          detail={`Last seen ${relativeTime(s.last_seen_at)}`}
        />
      ))}
    </List>
  );
}

function List({
  title,
  description,
  empty,
  children,
}: {
  title: string;
  description?: string;
  empty: string;
  children: ReactNode[];
}) {
  return (
    <Panel>
      <PanelHeader title={title} description={description} />
      <div className="px-6 pb-4">
        {children.length ? (
          <ul className="max-h-96 divide-y divide-hairline overflow-y-auto">{children}</ul>
        ) : (
          <p className="pb-1 text-[13px] text-ink-3">{empty}</p>
        )}
      </div>
    </Panel>
  );
}

function Line({ title, detail, at }: { title: ReactNode; detail?: string; at?: string | null }) {
  return (
    <li className="flex items-start justify-between gap-4 py-2.5">
      <div className="min-w-0">
        <div className="text-[13px] break-words text-ink">{title}</div>
        {detail && <p className="text-[12.5px] break-words text-ink-3">{detail}</p>}
      </div>
      {at && <span className="shrink-0 text-[12px] text-ink-3">{formatDateTime(at)}</span>}
    </li>
  );
}

// ── Plan, password and sign-out ──────────────────────────────────────────────

function Account({ d }: { d: MemberDetail }) {
  const m = d.member;
  const qc = useQueryClient();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const { setPlan, setRole } = useMemberActions(setError);
  const { owner } = useConsole();
  const [confirm, confirmDialog] = useConfirm();
  const done = (message: string) => {
    setError("");
    setNotice(message);
    qc.invalidateQueries({ queryKey: ["admin"] });
  };
  const reset = useMutation({
    mutationFn: () => adminApi.sendReset(m.email),
    onSuccess: () => done(`Password reset email sent to ${m.email}.`),
    onError: (e) => setError(authMessage(e)),
  });
  const signOutAll = useMutation({
    mutationFn: () => adminApi.signOutEverywhere(m.email),
    onSuccess: (r) =>
      done(`Signed out of ${r.ended} session${r.ended === 1 ? "" : "s"}. They'll need to sign in again on every device.`),
    onError: (e) => setError(authMessage(e)),
  });

  return (
    <Panel>
      {confirmDialog}
      <PanelHeader title="Account" />
      <div className="space-y-5 px-6 pb-6">
        <dl className="grid grid-cols-[8.5rem_1fr] gap-x-4 gap-y-2.5 text-[13px]">
          <Detail label="Joined">{m.joined_at ? formatDate(m.joined_at) : "Hasn't signed up yet"}</Detail>
          {m.signed_up && <Detail label="Last seen">{m.last_seen_at ? relativeTime(m.last_seen_at) : "—"}</Detail>}
          {m.pro_github_login && (m.plan !== "free" || m.pro_on_other_github) && (
            <Detail label="Plan tied to">
              <GitHubLink login={m.pro_github_login} />
              {m.pro_on_other_github && (
                <span className="text-warning"> · paused: another GitHub account is connected</span>
              )}
            </Detail>
          )}
          {m.subscription && <Detail label="Subscription">{subscriptionText(m).replace(/^ · /, "")}</Detail>}
        </dl>

        {canChangePlan(m) && (
          <div className="flex flex-wrap gap-2">
            <PlanPicker m={m} busy={setPlan.isPending} onPick={(plan) => setPlan.mutate({ email: m.email, plan })} />
            {m.granted && m.pro_on_other_github && m.github_login && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setPlan.mutate({ email: m.email, plan: m.plan === "pro_max" ? "pro_max" : "pro" })}
                loading={setPlan.isPending}
              >
                Move plan to @{m.github_login}
              </Button>
            )}
          </div>
        )}

        {owner && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-4">
            <div className="min-w-0">
              <p className="text-[13px] font-medium text-ink">Admin access</p>
              <p className="text-[12.5px] leading-relaxed text-ink-3">
                {m.owner
                  ? "An owner. Set when GitPulse is deployed, so it can't be changed here."
                  : m.role === "admin"
                    ? "Can use this console: members, plans, passwords and sessions."
                    : "A regular member. Can't open this console."}
              </p>
            </div>
            {!m.owner && (
              <Button
                variant="secondary"
                size="sm"
                className="gap-1.5"
                loading={setRole.isPending}
                onClick={async () => {
                  const making = m.role !== "admin";
                  const ok = await confirm({
                    title: making ? "Make them an admin?" : "Remove admin access?",
                    body: making
                      ? `${m.email} will be able to open this console, see every member, and change plans and passwords.`
                      : `${m.email} will lose this console right away. Their own account and data stay.`,
                    confirm: making ? "Make admin" : "Remove admin",
                    danger: !making,
                  });
                  if (!ok) return;
                  setError("");
                  setRole.mutate(
                    { email: m.email, role: making ? "admin" : "member" },
                    { onSuccess: () => setNotice(making ? `${m.email} is an admin now.` : `${m.email} is no longer an admin.`) },
                  );
                }}
              >
                {!setRole.isPending && <ShieldCheck className="size-3.5" />}
                {m.role === "admin" ? "Remove admin" : "Make admin"}
              </Button>
            )}
          </div>
        )}

        {m.signed_up && (
          <div className="space-y-3 border-t border-hairline pt-4">
            <p className="text-[12.5px] leading-relaxed text-ink-3">
              Nobody can see their current password, admins included.
              {m.can_set_password
                ? " Set a new one and tell them, or email them a reset link."
                : " Email them a reset link and they choose a new one."}
            </p>
            {m.can_set_password && <SetPassword email={m.email} onDone={done} onError={setError} />}
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={() => reset.mutate()} loading={reset.isPending} className="gap-1.5">
                {!reset.isPending && <KeyRound className="size-3.5" />} Email a reset link
              </Button>
              <Button
                variant="secondary"
                size="sm"
                loading={signOutAll.isPending}
                className="gap-1.5"
                onClick={async () => {
                  const ok = await confirm({
                    title: "Sign out everywhere?",
                    body: `${m.email} will be signed out on every device and has to sign in again.`,
                    confirm: "Sign out everywhere",
                    danger: true,
                  });
                  if (ok) signOutAll.mutate();
                }}
              >
                {!signOutAll.isPending && <LogOut className="size-3.5" />} Sign out everywhere
              </Button>
            </div>
          </div>
        )}
        <FormAlert>{error}</FormAlert>
        {notice && <FormAlert tone="info">{notice}</FormAlert>}
      </div>
    </Panel>
  );
}
