"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronRight, Eye, EyeOff, Github, Inbox, KeyRound, LogOut, Sparkles, UserMinus, UserPlus, UserRound, X } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useState, type FormEvent, type ReactNode } from "react";
import { FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownLabel,
  DropdownTrigger,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@/components/ui/overlays";
import { Badge, EmptyState, Input, Skeleton } from "@/components/ui/primitives";
import { adminApi, authApi, authMessage, type AccessRequest, type Member, type Plan } from "@/lib/auth";
import { relativeTime } from "@/lib/format";
import { PLAN_NAMES } from "@/lib/plans";

type RequestFilter = "pending" | "approved" | "rejected" | "all";

/** Who the profile pop-up is showing: a member, or someone who asked to join. */
type Selected = { email: string; request?: AccessRequest } | null;

export default function AccessPage() {
  const [selected, setSelected] = useState<Selected>(null);
  return (
    <div className="space-y-8">
      <Requests onOpen={(r) => setSelected({ email: r.email, request: r })} />
      <Members onOpen={(m) => setSelected({ email: m.email })} />
      <ProfileDialog selected={selected} onClose={() => setSelected(null)} />
    </div>
  );
}

// ── Requests ─────────────────────────────────────────────────────────────────

function Requests({ onOpen }: { onOpen: (r: AccessRequest) => void }) {
  const [filter, setFilter] = useState<RequestFilter>("pending");
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ["admin", "requests", filter],
    queryFn: () => adminApi.requests(filter === "all" ? undefined : filter),
  });
  const [error, setError] = useState("");

  const decide = useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean }) =>
      approve ? adminApi.approve(id) : adminApi.reject(id),
    onSuccess: () => {
      setError("");
      qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) => setError(authMessage(e)),
  });

  return (
    <Panel>
      <PanelHeader
        title="Access requests"
        description="People who asked to join from the landing page or the sign-in screen."
        action={
          <Tabs value={filter} onValueChange={(v) => setFilter(v as RequestFilter)}>
            <TabsList>
              <TabsTrigger value="pending">Pending</TabsTrigger>
              <TabsTrigger value="approved">Approved</TabsTrigger>
              <TabsTrigger value="rejected">Rejected</TabsTrigger>
              <TabsTrigger value="all">All</TabsTrigger>
            </TabsList>
          </Tabs>
        }
      />
      <div className="px-6 pb-6">
        {error && <div className="mb-4"><FormAlert>{error}</FormAlert></div>}
        {isLoading ? (
          <ListSkeleton />
        ) : !data?.length ? (
          <EmptyState
            icon={<Inbox className="size-6" />}
            title={filter === "pending" ? "No pending requests" : "Nothing here"}
            description={filter === "pending" ? "New requests will show up here." : undefined}
          />
        ) : (
          <ul className="divide-y divide-hairline">
            {data.map((r) => (
              <RequestRow
                key={r.id}
                r={r}
                busy={decide.isPending && decide.variables?.id === r.id}
                onDecide={(approve) => decide.mutate({ id: r.id, approve })}
                onOpen={() => onOpen(r)}
              />
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}

function RequestRow({
  r,
  busy,
  onDecide,
  onOpen,
}: {
  r: AccessRequest;
  busy: boolean;
  onDecide: (approve: boolean) => void;
  onOpen: () => void;
}) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-4 py-4">
      <RowButton onClick={onOpen} label={`Details for ${r.email}`} className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-medium text-ink">{r.name || r.email}</span>
          {r.name && <span className="text-[13px] text-ink-3">{r.email}</span>}
          {r.status !== "pending" && (
            <Badge tone={r.status === "approved" ? "positive" : "negative"}>{r.status}</Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[12.5px] text-ink-3">
          {r.github && (
            <span className="inline-flex items-center gap-1 text-indigo-lift">
              <Github className="size-3.5" />@{r.github}
            </span>
          )}
          <span>requested {relativeTime(r.created_at)}</span>
        </div>
        {r.note && <p className="line-clamp-2 max-w-2xl pt-1 text-[13px] leading-relaxed text-ink-2">“{r.note}”</p>}
      </RowButton>
      <div className="flex shrink-0 gap-2">
        <Button variant="ghost" size="sm" onClick={onOpen} className="gap-1.5">
          <UserRound className="size-3.5" /> Profile
        </Button>
        {r.status === "pending" && (
          <Button variant="ghost" size="sm" onClick={() => onDecide(false)} disabled={busy} className="gap-1.5">
            <X className="size-3.5" /> Reject
          </Button>
        )}
        {r.status !== "approved" && (
          <Button variant="primary" size="sm" onClick={() => onDecide(true)} loading={busy} className="gap-1.5">
            {!busy && <Check className="size-3.5" />} Approve
          </Button>
        )}
      </div>
    </li>
  );
}

// ── Members ──────────────────────────────────────────────────────────────────

function useMembers() {
  return useQuery({ queryKey: ["admin", "members"], queryFn: adminApi.members });
}

/** Give a plan, and Remove, shared by the member rows and the pop-up. */
function useMemberActions(setError: (msg: string) => void) {
  const qc = useQueryClient();
  const revoke = useMutation({
    mutationFn: (e: string) => adminApi.revoke(e),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin"] }),
    onError: (e) => setError(authMessage(e)),
  });
  const setPlan = useMutation({
    mutationFn: ({ email, plan }: { email: string; plan: Plan }) => adminApi.setPlan(email, plan),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "members"] }),
    onError: (e) => setError(authMessage(e)),
  });
  return { revoke, setPlan };
}

// Admins are always Pro Max; a paying member keeps their paid plan whatever is set here.
const canChangePlan = (m: Member) => m.role !== "admin" && !m.paid;

function Members({ onOpen }: { onOpen: (m: Member) => void }) {
  const qc = useQueryClient();
  const { data, isLoading } = useMembers();
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const { revoke, setPlan } = useMemberActions(setError);

  const invite = useMutation({
    mutationFn: (e: string) => adminApi.invite(e),
    onSuccess: () => {
      setEmail("");
      setError("");
      qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) => setError(authMessage(e)),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (email.trim()) invite.mutate(email.trim());
  };

  return (
    <Panel>
      <PanelHeader
        title="Members"
        description="Everyone who can use GitPulse. Removing someone takes effect immediately."
      />
      <div className="space-y-4 px-6 pb-6">
        <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row">
          <Input
            type="email"
            placeholder="Invite by email: friend@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-label="Email to invite"
          />
          <Button type="submit" variant="secondary" loading={invite.isPending} disabled={!email.trim()} className="shrink-0 gap-1.5">
            {!invite.isPending && <UserPlus className="size-4" />} Invite
          </Button>
        </form>
        <FormAlert>{error}</FormAlert>

        {isLoading ? (
          <ListSkeleton />
        ) : (
          <ul className="divide-y divide-hairline">
            {data?.map((m) => (
              <MemberRow
                key={m.email}
                m={m}
                busy={revoke.isPending && revoke.variables === m.email}
                onRevoke={() => {
                  if (window.confirm(`Remove access for ${m.email}?`)) revoke.mutate(m.email);
                }}
                planBusy={setPlan.isPending && setPlan.variables?.email === m.email}
                onSetPlan={(plan) => setPlan.mutate({ email: m.email, plan })}
                onOpen={() => onOpen(m)}
              />
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}

function MemberRow({
  m,
  busy,
  onRevoke,
  planBusy,
  onSetPlan,
  onOpen,
}: {
  m: Member;
  busy: boolean;
  onRevoke: () => void;
  planBusy: boolean;
  onSetPlan: (plan: Plan) => void;
  onOpen: () => void;
}) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-4 py-3">
      <RowButton onClick={onOpen} label={`Details for ${m.email}`} className="flex items-center gap-3">
        <Avatar m={m} />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[13.5px] font-medium text-ink">{m.name || m.email}</span>
            {m.name && <span className="truncate text-[12.5px] text-ink-3">{m.email}</span>}
            {m.role === "admin" && <Badge tone="brand">admin</Badge>}
            {m.plan && <PlanBadge m={m} />}
          </div>
          <div className="text-[12.5px] text-ink-3">
            {!m.signed_up
              ? "Invited, hasn't signed up yet"
              : m.github_login
                ? `@${m.github_login} · last seen ${relativeTime(m.last_seen_at)}`
                : `Signed up, GitHub not connected · last seen ${relativeTime(m.last_seen_at)}`}
            {subscriptionText(m)}
            {m.shares_github_with?.length ? ` · shares GitHub with ${m.shares_github_with.join(", ")}` : ""}
          </div>
        </div>
      </RowButton>
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="sm" onClick={onOpen} className="gap-1.5">
          <UserRound className="size-3.5" /> Profile
        </Button>
        {canChangePlan(m) && <PlanPicker m={m} busy={planBusy} onPick={onSetPlan} />}
        {m.role === "invited" && (
          <Button variant="ghost" size="sm" onClick={onRevoke} loading={busy} className="gap-1.5 text-negative hover:text-negative">
            {!busy && <UserMinus className="size-3.5" />} Remove
          </Button>
        )}
      </div>
    </li>
  );
}

/** The clickable part of a row: opens the profile pop-up. */
function RowButton({
  onClick,
  label,
  className,
  children,
}: {
  onClick: () => void;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className={
        "group -m-2 flex min-w-0 flex-1 cursor-pointer items-start rounded-xl p-2 text-left transition-colors " +
        "hover:bg-glass focus-visible:outline-2 focus-visible:outline-indigo-lift"
      }
    >
      <div className={"min-w-0 flex-1 " + (className ?? "")}>{children}</div>
      <ChevronRight className="mt-1 ml-2 size-4 shrink-0 text-ink-3 opacity-0 transition-opacity group-hover:opacity-100" />
    </button>
  );
}

function Avatar({ m, size = 32 }: { m: Member; size?: number }) {
  return m.avatar_url ? (
    <Image
      src={m.avatar_url}
      alt=""
      width={size}
      height={size}
      unoptimized
      style={{ width: size, height: size }}
      className="shrink-0 rounded-full ring-1 ring-hairline"
    />
  ) : (
    <span
      style={{ width: size, height: size }}
      className="flex shrink-0 items-center justify-center rounded-full border border-hairline bg-glass text-[12px] font-medium text-ink-3 uppercase"
    >
      {(m.name || m.email)[0]}
    </span>
  );
}

// ── Profile pop-up ───────────────────────────────────────────────────────────

function ProfileDialog({ selected, onClose }: { selected: Selected; onClose: () => void }) {
  return (
    <Dialog open={selected !== null} onOpenChange={(open) => !open && onClose()}>
      {selected && <Profile selected={selected} onClose={onClose} />}
    </Dialog>
  );
}

function Profile({ selected, onClose }: { selected: NonNullable<Selected>; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: members } = useMembers();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const { revoke, setPlan } = useMemberActions(setError);

  const m = members?.find((x) => x.email === selected.email.toLowerCase()) ?? null;
  const request = m?.request ?? selected.request ?? null;
  const name = m?.name || request?.name || "";

  const decide = useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean }) =>
      approve ? adminApi.approve(id) : adminApi.reject(id),
    onSuccess: (_, { approve }) => {
      setError("");
      setNotice(approve ? "Approved. They can sign in now." : "Request rejected.");
      qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) => setError(authMessage(e)),
  });
  const reset = useMutation({
    mutationFn: () => authApi.sendPasswordReset(selected.email),
    onSuccess: () => {
      setError("");
      setNotice(`Password reset email sent to ${selected.email}.`);
    },
    onError: (e) => setError(authMessage(e)),
  });

  const signOutAll = useMutation({
    mutationFn: () => adminApi.signOutEverywhere(selected.email),
    onSuccess: (r) => {
      setError("");
      setNotice(
        `Signed out of ${r.ended} session${r.ended === 1 ? "" : "s"}. They'll need to sign in again on every device.`,
      );
      qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) => setError(authMessage(e)),
  });

  const pendingRequest = request?.status === "pending" || request?.status === "rejected" ? request : null;
  const removable = m?.role === "invited";

  return (
    <DialogContent title={name || selected.email} description={name ? selected.email : undefined}>
      <div className="max-h-[70vh] space-y-5 overflow-y-auto px-6 py-5">
        <div className="flex items-center gap-3">
          {m && <Avatar m={m} size={44} />}
          <div className="flex flex-wrap items-center gap-2">
            {m?.role === "admin" && <Badge tone="brand">admin</Badge>}
            {m?.plan && <PlanBadge m={m} />}
            {!m && request && (
              <Badge tone={request.status === "rejected" ? "negative" : "neutral"}>request {request.status}</Badge>
            )}
            {m && !m.signed_up && <Badge tone="neutral">hasn&apos;t signed up</Badge>}
          </div>
        </div>

        <dl className="grid grid-cols-[8.5rem_1fr] gap-x-4 gap-y-2.5 text-[13px]">
          <Detail label="Email">{selected.email}</Detail>
          {name && <Detail label="Name">{name}</Detail>}
          {m && <Detail label="Joined">{m.joined_at ? formatDate(m.joined_at) : "Hasn't signed up yet"}</Detail>}
          {m?.signed_up && <Detail label="Last seen">{m.last_seen_at ? relativeTime(m.last_seen_at) : "—"}</Detail>}
          {m && (
            <Detail label="GitHub">
              {m.github_login ? <GitHubLink login={m.github_login} /> : m.signed_up ? "Not connected" : "—"}
            </Detail>
          )}
          {!m && request?.github && (
            <Detail label="GitHub (given)">
              <GitHubLink login={request.github} />
            </Detail>
          )}
          {m?.pro_github_login && (m.plan === "pro" || m.plan === "pro_max" || m.pro_on_other_github) && (
            <Detail label="Plan tied to">
              <GitHubLink login={m.pro_github_login} />
              {m.pro_on_other_github && (
                <span className="text-warning"> · paused: another GitHub account is connected</span>
              )}
            </Detail>
          )}
          {m?.shares_github_with?.length ? (
            <Detail label="Shares GitHub with">{m.shares_github_with.join(", ")}</Detail>
          ) : null}
          {m?.subscription && <Detail label="Subscription">{subscriptionText(m).replace(/^ · /, "")}</Detail>}
          {m?.invited_at && (
            <Detail label="Access given">
              {formatDate(m.invited_at)}
              {m.invited_by ? ` by ${m.invited_by}` : ""}
            </Detail>
          )}
          {m?.role === "config" && <Detail label="Access">Listed in the server settings</Detail>}
          {request && (
            <Detail label="Requested">
              {request.created_at ? formatDate(request.created_at) : "—"}
              {request.decided_at ? ` · ${request.status} ${formatDate(request.decided_at)}` : ""}
            </Detail>
          )}
        </dl>

        {request && (
          <div className="space-y-1.5">
            <div className="text-[12px] font-medium tracking-wide text-ink-3 uppercase">Their message</div>
            <p className="rounded-xl border border-hairline bg-glass px-4 py-3 text-[13.5px] leading-relaxed whitespace-pre-wrap text-ink-2">
              {request.note || <span className="text-ink-3">No message.</span>}
            </p>
          </div>
        )}

        {m?.signed_up && (
          <div className="space-y-2">
            <div className="text-[12px] font-medium tracking-wide text-ink-3 uppercase">Password</div>
            <div className="space-y-3 rounded-xl border border-hairline px-4 py-3">
              <p className="text-[12.5px] leading-relaxed text-ink-3">
                Nobody can see the current password, admins included: Firebase keeps only a one-way hash of it.
                {m.can_set_password
                  ? " Set a new one here and tell them, or email them a reset link."
                  : " Email them a reset link and they choose a new one."}
              </p>
              {m.can_set_password && (
                <SetPassword email={m.email} onDone={(msg) => { setError(""); setNotice(msg); }} onError={setError} />
              )}
              <Button
                variant={m.can_set_password ? "ghost" : "secondary"}
                size="sm"
                onClick={() => reset.mutate()}
                loading={reset.isPending}
                className="gap-1.5"
              >
                {!reset.isPending && <KeyRound className="size-3.5" />} Email a reset link
              </Button>
            </div>
          </div>
        )}

        {m?.signed_up && (
          <div className="space-y-2">
            <div className="text-[12px] font-medium tracking-wide text-ink-3 uppercase">Sessions</div>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-hairline px-4 py-3">
              <Link
                href={`/admin/sessions?email=${encodeURIComponent(m.email)}`}
                className="text-[13px] font-medium text-indigo-lift transition hover:text-white"
              >
                See their devices
              </Link>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (window.confirm(`Sign ${m.email} out on every device?`)) signOutAll.mutate();
                }}
                loading={signOutAll.isPending}
                className="gap-1.5"
              >
                {!signOutAll.isPending && <LogOut className="size-3.5" />} Sign out everywhere
              </Button>
            </div>
          </div>
        )}

        <FormAlert>{error}</FormAlert>
        {notice && <FormAlert tone="info">{notice}</FormAlert>}

        <div className="flex flex-wrap justify-end gap-2 border-t border-hairline pt-4">
          {pendingRequest && (
            <>
              {pendingRequest.status === "pending" && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => decide.mutate({ id: pendingRequest.id, approve: false })}
                  disabled={decide.isPending}
                  className="gap-1.5"
                >
                  <X className="size-3.5" /> Reject
                </Button>
              )}
              <Button
                variant="primary"
                size="sm"
                onClick={() => decide.mutate({ id: pendingRequest.id, approve: true })}
                loading={decide.isPending}
                className="gap-1.5"
              >
                {!decide.isPending && <Check className="size-3.5" />} Approve
              </Button>
            </>
          )}
          {m && canChangePlan(m) && m.granted && m.pro_on_other_github && m.github_login && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPlan.mutate({ email: m.email, plan: m.plan === "pro_max" ? "pro_max" : "pro" })}
              loading={setPlan.isPending}
            >
              Move plan to @{m.github_login}
            </Button>
          )}
          {m && canChangePlan(m) && (
            <PlanPicker
              m={m}
              busy={setPlan.isPending}
              onPick={(plan) => setPlan.mutate({ email: m.email, plan })}
            />
          )}
          {removable && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                if (window.confirm(`Remove access for ${m.email}?`)) {
                  revoke.mutate(m.email, { onSuccess: onClose });
                }
              }}
              loading={revoke.isPending}
              className="gap-1.5 text-negative hover:text-negative"
            >
              {!revoke.isPending && <UserMinus className="size-3.5" />} Remove
            </Button>
          )}
        </div>
      </div>
    </DialogContent>
  );
}

function SetPassword({
  email,
  onDone,
  onError,
}: {
  email: string;
  onDone: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const save = useMutation({
    mutationFn: () => adminApi.setPassword(email, password),
    onSuccess: () => {
      setPassword("");
      onDone(`New password set for ${email}. They're signed out on other devices; share it with them privately.`);
    },
    onError: (e) => onError(authMessage(e)),
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (password.length >= 8) save.mutate();
      }}
      className="flex flex-col gap-2 sm:flex-row"
    >
      <div className="relative flex-1">
        <Input
          type={show ? "text" : "password"}
          placeholder="New password (8+ characters)"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-label={`New password for ${email}`}
          className="pr-10"
        />
        <button
          type="button"
          onClick={() => setShow((v) => !v)}
          aria-label={show ? "Hide password" : "Show password"}
          className="absolute top-1/2 right-3 -translate-y-1/2 text-ink-3 hover:text-ink-2"
        >
          {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
      <Button type="submit" variant="secondary" size="sm" loading={save.isPending} disabled={password.length < 8} className="shrink-0">
        Set password
      </Button>
    </form>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-3">{label}</dt>
      <dd className="min-w-0 break-words text-ink-2">{children}</dd>
    </>
  );
}

function GitHubLink({ login }: { login: string }) {
  return (
    <a
      href={`https://github.com/${login}`}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-indigo-lift hover:text-white"
    >
      <Github className="size-3.5" />@{login}
    </a>
  );
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function PlanBadge({ m }: { m: Member }) {
  if (m.pro_on_other_github) return <Badge tone="warning">Paid plan · paused</Badge>;
  if (!m.plan || m.plan === "free") return <Badge tone="neutral">Free</Badge>;
  const name = PLAN_NAMES[m.plan];
  if (m.subscription?.status === "past_due") return <Badge tone="warning">{name} · payment due</Badge>;
  if (m.paid) return <Badge tone="positive">{name} · paid</Badge>;
  return <Badge tone="brand">{m.granted ? `${name} · given` : name}</Badge>;
}

/** Give a member Free, Pro or Pro Max without paying. */
function PlanPicker({ m, busy, onPick }: { m: Member; busy: boolean; onPick: (plan: Plan) => void }) {
  const current: Plan = m.granted && m.plan ? m.plan : "free";
  return (
    <Dropdown>
      <DropdownTrigger asChild>
        <Button variant="secondary" size="sm" loading={busy} className="gap-1.5">
          {!busy && <Sparkles className="size-3.5" />}
          {current === "free" ? "Give plan" : PLAN_NAMES[current]}
          <ChevronDown className="size-3.5 text-ink-3" />
        </Button>
      </DropdownTrigger>
      <DropdownContent>
        <DropdownLabel>Plan, without paying</DropdownLabel>
        {(["free", "pro", "pro_max"] as Plan[]).map((p) => (
          <DropdownItem key={p} selected={p === current} onSelect={() => p !== current && onPick(p)}>
            {PLAN_NAMES[p]}
          </DropdownItem>
        ))}
      </DropdownContent>
    </Dropdown>
  );
}

function subscriptionText(m: Member): string {
  const s = m.subscription;
  if (!s) return "";
  const via = s.provider === "stripe" ? "Stripe" : "Razorpay";
  const end = s.current_period_end ? new Date(s.current_period_end).toLocaleDateString() : null;
  if (s.status === "canceled" || s.cancel_at_period_end) {
    return end && new Date(s.current_period_end!) > new Date()
      ? ` · ${via}, cancelled, paid plan until ${end}`
      : ` · ${via}, cancelled`;
  }
  return end ? ` · ${via}, renews ${end}` : ` · ${via}`;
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
