"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut, MonitorSmartphone, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { DeviceIcon, SessionState } from "@/components/admin/session-bits";
import { FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { EmptyState, SearchInput, Skeleton } from "@/components/ui/primitives";
import { adminApi, authMessage, type Session, type SessionFilter } from "@/lib/auth";
import { formatDateTime, relativeTime } from "@/lib/format";

export default function SessionsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full rounded-2xl" />}>
      <Sessions />
    </Suspense>
  );
}

const FILTER_HELP: Record<SessionFilter, string> = {
  active: "Signed in and used GitPulse in the last 15 minutes.",
  signed_in: "Every device that is still signed in, most recently used first.",
  ended: "Sessions that were signed out, ended by an admin, or ended by a password change.",
  all: "Every session from the last 90 days.",
};

function Sessions() {
  const params = useSearchParams();
  const router = useRouter();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<SessionFilter>("signed_in");
  const [query, setQuery] = useState(params.get("email") ?? "");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // A link from a member's profile (?email=) opens their devices.
  useEffect(() => setQuery(params.get("email") ?? ""), [params]);

  const { data, isLoading } = useQuery({
    queryKey: ["admin", "sessions", filter],
    queryFn: () => adminApi.sessions(filter),
    refetchInterval: 30_000,
  });

  const q = query.trim().toLowerCase();
  const rows = (data ?? []).filter((s) => !q || s.email.includes(q));
  // Narrowed to one person: offer to sign them out everywhere.
  const person = q && rows.length && rows.every((s) => s.email === rows[0].email) ? rows[0].email : null;

  const done = (msg: string) => {
    setError("");
    setNotice(msg);
    qc.invalidateQueries({ queryKey: ["admin"] });
  };
  const endOne = useMutation({
    mutationFn: (s: Session) => adminApi.endSession(s.id),
    onSuccess: (_, s) =>
      s.current
        ? router.replace("/login")
        : done(`Ended ${s.email}'s session on ${s.browser} (${s.os}). They'll be signed out on their next click.`),
    onError: (e) => setError(authMessage(e)),
  });
  const endAll = useMutation({
    mutationFn: (email: string) => adminApi.signOutEverywhere(email),
    onSuccess: (r, email) =>
      done(`Signed ${email} out of ${r.ended} session${r.ended === 1 ? "" : "s"} on every device.`),
    onError: (e) => setError(authMessage(e)),
  });

  const confirmEnd = (s: Session) => {
    const msg = s.current
      ? "This is your own session on this device. End it and sign out?"
      : `End ${s.email}'s session on ${s.browser} (${s.os})? They'll have to sign in again on that device.`;
    if (window.confirm(msg)) endOne.mutate(s);
  };

  return (
    <div className="space-y-4">
      <FormAlert>{error}</FormAlert>
      {notice && <FormAlert tone="info">{notice}</FormAlert>}

      <Panel className="pb-2">
        <PanelHeader
          title="Sessions"
          description={FILTER_HELP[filter]}
          action={
            <Tabs value={filter} onValueChange={(v) => setFilter(v as SessionFilter)}>
              <TabsList>
                <TabsTrigger value="active">Active now</TabsTrigger>
                <TabsTrigger value="signed_in">Signed in</TabsTrigger>
                <TabsTrigger value="ended">Ended</TabsTrigger>
                <TabsTrigger value="all">All</TabsTrigger>
              </TabsList>
            </Tabs>
          }
        />

        <div className="flex flex-wrap items-center gap-3 px-6 pb-4">
          <div className="w-full max-w-xs">
            <SearchInput value={query} onChange={setQuery} placeholder="Filter by email" />
          </div>
          {person && filter !== "ended" && (
            <Button
              variant="danger"
              size="sm"
              className="gap-1.5"
              loading={endAll.isPending}
              onClick={() => {
                if (window.confirm(`Sign ${person} out on every device, including ones not listed here?`)) {
                  endAll.mutate(person);
                }
              }}
            >
              {!endAll.isPending && <LogOut className="size-3.5" />} Sign {person} out everywhere
            </Button>
          )}
          {data && (
            <span className="ml-auto text-[12.5px] text-ink-3">
              {rows.length} session{rows.length === 1 ? "" : "s"}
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
            title="No sessions"
            description={q ? "Nobody matching that email in this list." : "Nothing in this list right now."}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-[13px]">
              <thead className="text-left text-[11.5px] text-ink-3">
                <tr className="border-y border-hairline">
                  <th className="px-6 py-2 font-medium">Person</th>
                  <th className="px-3 py-2 font-medium">Device</th>
                  <th className="px-3 py-2 font-medium">IP address</th>
                  <th className="px-3 py-2 font-medium">Signed in</th>
                  <th className="px-3 py-2 font-medium">Last active</th>
                  <th className="px-3 py-2 font-medium">State</th>
                  <th className="px-6 py-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id} className="border-b border-hairline last:border-0 hover:bg-white/[0.02]">
                    <td className="px-6 py-3">
                      <button
                        onClick={() => setQuery(s.email)}
                        className="text-left text-ink transition hover:text-indigo-lift"
                        title="Show only this person's sessions"
                      >
                        {s.email}
                      </button>
                      {s.current && <span className="ml-2 text-[11.5px] text-indigo-lift">This device</span>}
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
                    <td className="px-3 py-3">
                      <SessionState s={s} />
                      {s.ended_at && (
                        <span className="mt-1 block text-[11.5px] text-ink-3">{endedText(s)}</span>
                      )}
                    </td>
                    <td className="px-6 py-3 text-right">
                      {!s.ended_at && (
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
        )}
      </Panel>

      <p className="text-[12.5px] leading-relaxed text-ink-3">
        A session is one sign-in on one device. Ending it signs that device out on its next request, even if
        someone copied its sign-in token. Last active updates about every 5 minutes.
      </p>
    </div>
  );
}

function endedText(s: Session): string {
  const when = s.ended_at ? relativeTime(s.ended_at) : "";
  if (s.ended_by === "self") return `Signed out ${when}`;
  if (s.ended_by === "password") return `New password set ${when}`;
  if (s.ended_by?.startsWith("admin:")) return `Ended by ${s.ended_by.slice(6)} ${when}`;
  return `Ended ${when}`;
}
