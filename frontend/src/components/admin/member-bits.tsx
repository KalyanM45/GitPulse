"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Github, Sparkles } from "lucide-react";
import Image from "next/image";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dropdown, DropdownContent, DropdownItem, DropdownLabel, DropdownTrigger } from "@/components/ui/overlays";
import { Badge } from "@/components/ui/primitives";
import { adminApi, authMessage, type Member, type Plan } from "@/lib/auth";
import { formatDate, sizedAvatar } from "@/lib/format";
import { PLAN_NAMES } from "@/lib/plans";

export function useMembers() {
  return useQuery({ queryKey: ["admin", "members"], queryFn: adminApi.members });
}

/** Give a plan or admin rights, shared by the member rows and the member page. */
export function useMemberActions(setError: (msg: string) => void) {
  const qc = useQueryClient();
  const setPlan = useMutation({
    mutationFn: ({ email, plan }: { email: string; plan: Plan }) => adminApi.setPlan(email, plan),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin"] }),
    onError: (e) => setError(authMessage(e)),
  });
  const setRole = useMutation({
    mutationFn: ({ email, role }: { email: string; role: Member["role"] }) => adminApi.setRole(email, role),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin"] }),
    onError: (e) => setError(authMessage(e)),
  });
  return { setPlan, setRole };
}

// Admins are always Pro Max; a paying member keeps their paid plan whatever is set here.
export const canChangePlan = (m: Member) => m.role !== "admin" && !m.paid;

export function RoleBadge({ m }: { m: Member }) {
  return m.role === "admin" ? <Badge tone="brand">{m.owner ? "owner" : "admin"}</Badge> : null;
}

export function Avatar({ m, size = 32 }: { m: Pick<Member, "avatar_url" | "name" | "email">; size?: number }) {
  return m.avatar_url ? (
    <Image
      src={sizedAvatar(m.avatar_url, size)}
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

export function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-3">{label}</dt>
      <dd className="min-w-0 break-words text-ink-2">{children}</dd>
    </>
  );
}

export function GitHubLink({ login }: { login: string }) {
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

export function PlanBadge({ m }: { m: Member }) {
  if (m.pro_on_other_github) return <Badge tone="warning">Paid plan · paused</Badge>;
  if (!m.plan || m.plan === "free") return <Badge tone="neutral">Free</Badge>;
  const name = PLAN_NAMES[m.plan];
  if (m.subscription?.status === "past_due") return <Badge tone="warning">{name} · payment due</Badge>;
  if (m.paid) return <Badge tone="positive">{name} · paid</Badge>;
  return <Badge tone="brand">{m.granted ? `${name} · given` : name}</Badge>;
}

/** Give a member Free, Pro or Pro Max without paying. */
export function PlanPicker({ m, busy, onPick }: { m: Member; busy: boolean; onPick: (plan: Plan) => void }) {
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

export function subscriptionText(m: Member): string {
  const s = m.subscription;
  if (!s) return "";
  const via = s.provider === "stripe" ? "Stripe" : "Razorpay";
  const end = s.current_period_end ? formatDate(s.current_period_end) : null;
  if (s.status === "canceled" || s.cancel_at_period_end) {
    return end && new Date(s.current_period_end!) > new Date()
      ? ` · ${via}, cancelled, paid plan until ${end}`
      : ` · ${via}, cancelled`;
  }
  return end ? ` · ${via}, renews ${end}` : ` · ${via}`;
}
