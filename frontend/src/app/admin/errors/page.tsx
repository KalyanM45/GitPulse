"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { problemTitle, SOURCE_LABEL } from "@/components/admin/problems";
import { FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/card";
import { Pagination, usePaged } from "@/components/ui/data-table";
import { Dialog, DialogContent, Tabs, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { EmptyState, Skeleton, StatusPill } from "@/components/ui/primitives";
import { adminApi, authMessage, type Problem, type ProblemSource } from "@/lib/auth";
import { formatDateTime, relativeTime } from "@/lib/format";

type Status = "all" | Problem["status"];
const STATUSES: { id: Status; label: string }[] = [
  { id: "all", label: "All" },
  { id: "open", label: "Open" },
  { id: "fixed", label: "Fixed" },
];
const PERIODS = [0, 7, 30, 90];
const SOURCES: (ProblemSource | "all")[] = ["all", "signin", "connect", "sync", "api", "page"];

/** Failures people ran into, the same one counted together, open ones first. */
export default function ErrorsPage() {
  const [days, setDays] = useState(0);
  const [status, setStatus] = useState<Status>("all");
  const [source, setSource] = useState<ProblemSource | "all">("all");
  const [opened, setOpened] = useState<string | null>(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin", "errors", days, source],
    queryFn: () => adminApi.problems(days, source),
    refetchInterval: 60_000,
    placeholderData: (prev) => prev,
  });
  const every = data?.problems ?? [];
  const problems = every.filter((p) => status === "all" || p.status === status);
  const { shown, pager } = usePaged(problems, 20, `${days}${source}${status}`);
  // From all of them: marking one fixed under "Open" mustn't close what's being read.
  const selected = every.find((p) => p.id === opened) ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-4">
        <Tabs value={status} onValueChange={(v) => setStatus(v as Status)}>
          <TabsList>
            {STATUSES.map((s) => (
              <TabsTrigger key={s.id} value={s.id}>
                {s.label}
                {data && (
                  <span className="ml-1.5 text-ink-3 tabular-nums">
                    {s.id === "all" ? every.length : every.filter((p) => p.status === s.id).length}
                  </span>
                )}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="max-w-full overflow-x-auto">
          <Tabs value={source} onValueChange={(v) => setSource(v as ProblemSource | "all")}>
            <TabsList>
              {SOURCES.map((s) => (
                <TabsTrigger key={s} value={s}>
                  {s === "all" ? "Every kind" : SOURCE_LABEL[s]}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
        <Tabs value={String(days)} onValueChange={(v) => setDays(Number(v))}>
          <TabsList>
            {PERIODS.map((d) => (
              <TabsTrigger key={d} value={String(d)}>
                {d ? `${d} days` : "All time"}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      {error && <FormAlert>{authMessage(error, "Couldn't load the errors.")}</FormAlert>}

      <Panel>
        {isLoading ? (
          <div className="space-y-3 p-6">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : !problems.length ? (
          !error && (
            <EmptyState
              art="clear"
              title={status === "open" ? "No open errors" : status === "fixed" ? "Nothing marked as fixed" : "No errors"}
              description={
                status === "fixed"
                  ? "Open an error and press Mark as fixed once it's solved."
                  : status === "open" && every.length
                    ? "Everything found so far is marked as fixed."
                    : days
                      ? `Nothing went wrong in the last ${days} days.`
                      : "Nothing has gone wrong yet."
              }
            />
          )
        ) : (
          <ul className="divide-y divide-hairline">
            {shown.map((p) => (
              <Row key={p.id} p={p} onOpen={() => setOpened(p.id)} />
            ))}
          </ul>
        )}
        {pager}
      </Panel>

      <Dialog open={selected !== null} onOpenChange={(o) => !o && setOpened(null)}>
        {selected && <Details key={selected.id} p={selected} />}
      </Dialog>
    </div>
  );
}

function Row({ p, onOpen }: { p: Problem; onOpen: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full cursor-pointer items-center gap-4 px-5 py-3.5 text-left transition-colors hover:bg-white/[0.03]"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="text-[13.5px] font-medium break-words text-ink">{problemTitle(p)}</span>
            <State p={p} />
          </div>
          <p className="mt-0.5 text-[12.5px] break-words text-ink-3">
            {SOURCE_LABEL[p.source]} · {p.where || "unknown place"} · {relativeTime(p.last_at)}
          </p>
          {p.who && (
            <p className="mt-0.5 text-[12.5px] break-all text-ink-2">
              {!p.who.sure && "Probably "}
              {p.who.email}
              {p.people > 1 && ` and ${p.people - 1} more`}
            </p>
          )}
        </div>
        <div className="tnum shrink-0 text-right text-[12.5px] text-ink-3">
          <div className="text-[13.5px] text-ink">{p.count.toLocaleString("en-US")}×</div>
          {p.people > 0 && `${p.people} ${p.people === 1 ? "person" : "people"}`}
        </div>
        <ChevronRight className="size-4 shrink-0 text-ink-3" />
      </button>
    </li>
  );
}

function State({ p }: { p: Problem }) {
  if (p.status === "fixed") return <StatusPill tone="positive">Fixed</StatusPill>;
  return p.came_back ? <StatusPill tone="warning">Came back</StatusPill> : <StatusPill tone="negative">Open</StatusPill>;
}

function Details({ p }: { p: Problem }) {
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const { data, error } = useQuery({
    queryKey: ["admin", "errors", "one", p.id, page],
    queryFn: () => adminApi.problemEvents(p.id, page),
    placeholderData: (prev) => prev,
  });
  const mark = useMutation({
    mutationFn: () => adminApi.markProblem(p.id, p.status !== "fixed"),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin"] }),
  });
  const failed = error ?? mark.error;

  return (
    <DialogContent title={problemTitle(p)} description={`${SOURCE_LABEL[p.source]} · ${p.where || "unknown place"}`}>
      <div className="max-h-[70vh] space-y-4 overflow-y-auto px-6 py-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 text-[12.5px] text-ink-3">
            <State p={p} />
            {p.fixed_by
              ? `Marked by ${p.fixed_by}${p.fixed_at ? ` on ${formatDateTime(p.fixed_at)}` : ""}`
              : `First seen ${formatDateTime(p.first_at)}`}
          </div>
          <Button size="sm" variant="secondary" onClick={() => mark.mutate()} loading={mark.isPending}>
            {p.status === "fixed" ? "Open again" : "Mark as fixed"}
          </Button>
        </div>
        {failed && <FormAlert>{authMessage(failed)}</FormAlert>}
        {p.code && <p className="font-mono text-[12px] break-all text-ink-3">{p.code}</p>}

        {!data ? (
          <Skeleton className="h-32 w-full" />
        ) : (
          <ul className="divide-y divide-hairline border-t border-hairline">
            {data.items.map((e) => (
              <li key={e.id} className="space-y-1 py-3 text-[12.5px] text-ink-3">
                <div className="flex flex-wrap justify-between gap-x-3">
                  <span className="min-w-0 break-all text-ink-2">
                    {e.email && e.email_verified ? (
                      <Link
                        href={`/admin/members/${encodeURIComponent(e.email)}`}
                        className="font-medium text-indigo-lift hover:text-white"
                      >
                        {e.email}
                      </Link>
                    ) : e.email ? (
                      <span title="From the browser, before they were signed in">{e.email} (not confirmed)</span>
                    ) : e.likely_email ? (
                      <>
                        Not signed in, probably{" "}
                        <Link
                          href={`/admin/members/${encodeURIComponent(e.likely_email)}`}
                          title="They signed in on this browser"
                          className="font-medium text-indigo-lift hover:text-white"
                        >
                          {e.likely_email}
                        </Link>
                      </>
                    ) : (
                      "Not signed in"
                    )}
                    {e.login && ` · @${e.login}`}
                  </span>
                  <span>{formatDateTime(e.at)}</span>
                </div>
                {e.message && <p className="break-words">{e.message}</p>}
                {(e.browser || e.status) && (
                  <p>{[e.browser, e.status && `HTTP ${e.status}`].filter(Boolean).join(" · ")}</p>
                )}
                {e.trace.length > 0 && (
                  <pre className="overflow-x-auto rounded-[6px] border border-hairline bg-base p-2.5 font-mono text-[11.5px] leading-relaxed text-ink-2">
                    {e.trace.join("\n")}
                  </pre>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {data && data.total > 20 && (
        <Pagination page={page} perPage={20} total={data.total} onPage={setPage} label="Times it happened" />
      )}
    </DialogContent>
  );
}
