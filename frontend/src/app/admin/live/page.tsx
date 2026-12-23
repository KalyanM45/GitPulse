"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { FormAlert } from "@/components/auth/auth-ui";
import { progressOf, waitLabel } from "@/components/shell/sync-progress";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/card";
import { EmptyState, Skeleton } from "@/components/ui/primitives";
import { adminApi, authMessage, type LiveList, type LiveLog, type LiveNow, type LiveSync } from "@/lib/auth";
import { comma, formatDateTime, relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const TRIGGER: Record<string, string> = {
  scheduled: "Scheduled",
  retry: "Retry",
  manual: "Sync now",
  connect: "First sync",
};

/** Seconds between two moments, as "45s" or "3m 20s". */
function took(seconds: number | null | undefined) {
  if (seconds == null || !Number.isFinite(seconds)) return "";
  const s = Math.max(0, Math.round(seconds));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

function since(at: string | null, now: string) {
  return at ? took((new Date(now).getTime() - new Date(at).getTime()) / 1000) : "";
}

/**
 * What is running right now: every sync with its progress and log, the weekly list
 * behind ranks, and what finished lately. Asks again every 2 seconds while
 * something runs, every 10 when nothing does, and not at all in a hidden tab.
 */
export default function LivePage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin", "live"],
    queryFn: adminApi.live,
    refetchInterval: (q) => (q.state.data && busy(q.state.data) ? 2_000 : 10_000),
  });
  if (error && !data) return <FormAlert>{authMessage(error, "Couldn't load what's running.")}</FormAlert>;
  if (isLoading || !data)
    return (
      <div className="space-y-6">
        <Skeleton className="h-40" />
        <Skeleton className="h-56" />
      </div>
    );

  const running = data.syncs.filter((s) => s.status === "running");
  const queued = data.syncs.filter((s) => s.status === "queued");
  const small = [
    ...data.checks.map((c) => ({ key: `c-${c.login}`, login: c.login, what: "Followers check", at: c.started_at })),
    ...data.pulses.map((p) => ({ key: `p-${p.login}-${p.year}`, login: p.login, what: `Year in Pulse ${p.year}`, at: p.started_at })),
  ];

  return (
    <div className="space-y-6">
      {error && <FormAlert>Can&apos;t reach the server. Showing the last known state; trying again.</FormAlert>}

      <Panel className="overflow-hidden">
        <PanelHeader
          title="User syncs"
          description={`${running.length} of ${data.max_running} slots in use${queued.length ? ` · ${queued.length} waiting` : ""}`}
        />
        {!data.syncs.length && !small.length ? (
          <EmptyState art="list" title="Nothing is running" description="Syncs show here while they run." />
        ) : (
          <ul className="divide-y divide-hairline border-t border-hairline">
            {running.map((s) => (
              <SyncRow key={s.login} s={s} now={data.now} />
            ))}
            {small.map((x) => (
              <li key={x.key} className="flex items-baseline justify-between gap-4 px-6 py-3 text-[13px]">
                <span className="min-w-0 truncate text-ink">
                  @{x.login} <span className="text-ink-3">· {x.what}</span>
                </span>
                <span className="tnum shrink-0 text-[12.5px] text-ink-3">{since(x.at, data.now)}</span>
              </li>
            ))}
            {queued.map((s) => (
              <li key={s.login} className="flex items-baseline justify-between gap-4 px-6 py-3 text-[13px]">
                <span className="min-w-0 truncate text-ink">
                  @{s.login} <span className="text-ink-3">· #{s.queue?.position} in line</span>
                </span>
                <span className="shrink-0 text-[12.5px] text-ink-3">{waitLabel(s.queue)}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <RanksList l={data.list} now={data.now} />
      <Recent rows={data.recent} />
    </div>
  );
}

function busy(d: LiveNow) {
  return d.syncs.length > 0 || d.checks.length > 0 || d.pulses.length > 0 || d.list.status === "running";
}

function Bar({ value, label, still = false }: { value: number; label: string; still?: boolean }) {
  const pct = Math.round(value * 100);
  return (
    <div className="flex items-center gap-3">
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-hairline"
      >
        <div
          className={cn("h-full rounded-full transition-[width] duration-700", still ? "bg-ink-3" : "bg-indigo-lift")}
          style={{ width: `${Math.max(pct, 1)}%` }}
        />
      </div>
      <span className="figure w-10 shrink-0 text-right text-[12.5px] text-ink tabular-nums">{pct}%</span>
    </div>
  );
}

/** The log, newest at the bottom, following along unless you scrolled up. */
function Log({ rows, label }: { rows: LiveLog[]; label: string }) {
  const box = useRef<HTMLOListElement>(null);
  const follow = useRef(true);
  const last = rows.at(-1)?.at;
  useEffect(() => {
    if (box.current && follow.current) box.current.scrollTop = box.current.scrollHeight;
  }, [last]);
  if (!rows.length) return null;
  return (
    <ol
      ref={box}
      tabIndex={0}
      aria-label={label}
      onScroll={(e) => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className="max-h-40 overflow-y-auto rounded-[8px] border border-hairline bg-base px-3 py-2 font-mono text-[11.5px] leading-5 text-ink-2"
    >
      {rows.map((r, i) => (
        <li key={`${r.at}-${i}`} className="flex gap-3">
          <time dateTime={r.at} className="shrink-0 text-ink-3">
            {new Date(r.at).toLocaleTimeString([], { hour12: false })}
          </time>
          <span className="min-w-0 break-words">{r.text}</span>
        </li>
      ))}
    </ol>
  );
}

function SyncRow({ s, now }: { s: LiveSync; now: string }) {
  const { stepIndex, steps, step, detail, overall } = progressOf(s);
  return (
    <li className="space-y-3 px-6 py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="min-w-0 truncate text-[13.5px] font-medium text-ink">
          @{s.login}{" "}
          <span className="font-normal text-ink-3">· {TRIGGER[s.trigger ?? ""] ?? "Sync"}</span>
        </p>
        <p className="tnum text-[12.5px] text-ink-3">
          {step ? `${step.label}${detail ? ` ${detail.done}/${detail.total}` : ""} · step ${stepIndex + 1} of ${steps.length}` : "Starting"}
          {" · "}
          {since(s.started_at, now)}
        </p>
      </div>
      <Bar value={overall} label={`Sync of ${s.login}`} />
      <Log rows={s.log} label={`Log of ${s.login}'s sync`} />
    </li>
  );
}

const LIST_STATUS: Record<LiveList["status"], string> = {
  running: "Updating now",
  paused: "Paused",
  waiting: "Waiting for its next run",
  idle: "Up to date",
};
const KEY: Record<string, string> = { main: "main key", backup: "backup key", admin: "an admin's connection" };

/** Starts the weekly update now. Off while it runs, and for a day after it finished. */
function UpdateNow({ l, now }: { l: LiveList; now: string }) {
  const qc = useQueryClient();
  const [asked, setAsked] = useState(false);
  const [problem, setProblem] = useState("");
  // The worker takes a few seconds to pick it up: wait for that, not forever.
  useEffect(() => {
    if (!asked) return;
    if (l.status === "running") return setAsked(false);
    const again = setInterval(() => qc.invalidateQueries({ queryKey: ["admin", "live"] }), 2_000);
    const stop = setTimeout(() => {
      setAsked(false);
      setProblem("It hasn't started yet. Please try again.");
    }, 30_000);
    return () => {
      clearInterval(again);
      clearTimeout(stop);
    };
  }, [asked, l.status, qc]);

  if (l.status === "running" || l.status === "paused") return null;
  const early = l.ask_from != null && new Date(l.ask_from) > new Date(now);
  const start = async () => {
    setProblem("");
    setAsked(true);
    try {
      await adminApi.updateRanksList();
    } catch (e) {
      setAsked(false);
      setProblem(authMessage(e, "Couldn't start it. Please try again."));
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="secondary" size="sm" className="gap-2" onClick={start} loading={asked} disabled={asked || early}>
        {!asked && <RefreshCw className="size-3.5" />}
        {asked ? "Starting…" : l.status === "waiting" ? "Carry on now" : "Update now"}
      </Button>
      <span role="status" className={cn("text-[12.5px]", problem ? "text-negative" : "text-ink-3")}>
        {problem || (early ? `Can be updated again from ${formatDateTime(l.ask_from!)}` : "")}
      </span>
    </div>
  );
}

function RanksList({ l, now }: { l: LiveList; now: string }) {
  const never = l.status === "idle" && !l.finished_at;
  const facts = [
    l.status !== "idle" &&
      l.expected &&
      `${comma(l.read)} of ${comma(l.expected)} ${l.step === "owners" ? "repositories" : "developers"}`,
    l.count != null && l.status === "idle" && `${comma(l.count)} developers`,
    l.finished_at && `last finished ${relativeTime(l.finished_at)}`,
    l.next_at && `next ${formatDateTime(l.next_at)}`,
    l.paused_until && `carries on in ${since(now, l.paused_until)}`,
    l.key && `using ${KEY[l.key] ?? l.key}`,
  ].filter(Boolean);
  return (
    <Panel>
      <PanelHeader title="Ranks list" description="The shared list of developers behind everyone's ranks, updated once a week" />
      <div className="space-y-3 px-6 pb-5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[13px]">
          <p className={cn("font-medium", l.key === "backup" || l.status === "paused" ? "text-warning" : "text-ink")}>
            {never ? "Not gathered yet" : LIST_STATUS[l.status]}
          </p>
          <p className="text-[12.5px] text-ink-3">{facts.join(" · ")}</p>
        </div>
        {!never && <Bar value={l.progress} label="Ranks list" still={l.status !== "running"} />}
        <Log rows={l.log} label="Log of the ranks list" />
        <UpdateNow l={l} now={now} />
      </div>
    </Panel>
  );
}

function Recent({ rows }: { rows: LiveNow["recent"] }) {
  return (
    <Panel className="overflow-hidden">
      <PanelHeader title="Finished lately" description="The last 15 syncs and followers checks" />
      {!rows.length ? (
        <EmptyState art="list" title="Nothing yet" description="Finished syncs are listed here." />
      ) : (
        <ul className="divide-y divide-hairline border-t border-hairline">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-6 py-2.5 text-[13px]">
              <span className="min-w-0 text-ink">
                @{r.login}
                <Muted>
                  {r.kind === "followers" ? "Followers check" : (TRIGGER[r.trigger ?? ""] ?? "Sync")}
                </Muted>
                {r.error && <span className="block text-[12.5px] break-words text-negative">{r.error}</span>}
              </span>
              <span className="tnum text-[12.5px] text-ink-3">
                <span className={r.status === "failed" ? "text-negative" : "text-positive"}>
                  {r.status === "failed" ? "Failed" : "Done"}
                </span>
                {r.duration_s != null && ` · ${took(r.duration_s)}`}
                {r.finished_at && ` · ${relativeTime(r.finished_at)}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Muted({ children }: { children: ReactNode }) {
  return <span className="text-ink-3"> · {children}</span>;
}
