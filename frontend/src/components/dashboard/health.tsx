"use client";

/**
 * The "act on it" parts of the Overview: what is waiting for your reply, the state
 * of open work, upkeep of your repositories, and where your contributions went.
 */

import {
  AlertCircle,
  Check,
  ChevronDown,
  CircleDot,
  ExternalLink,
  GitPullRequest,
  Inbox,
} from "lucide-react";
import { useState } from "react";
import { Panel, PanelHeader } from "@/components/ui/card";
import { Badge, Skeleton } from "@/components/ui/primitives";
import { Tooltip } from "@/components/ui/overlays";
import { ACCENT } from "@/lib/chart-palette";
import { comma, compact, daysSince, durationLabel, formatDate, parseApiDate, relativeTime } from "@/lib/format";
import type { Attention, AttentionItem, ContributionsByRepo, RepoHygiene, RepoLink } from "@/lib/types";
import { cn } from "@/lib/utils";

/* ── Needs your reply ─────────────────────────────────────────────────────── */

const SHOWN = 6;

export function AttentionPanel({ data, loading }: { data: Attention | undefined; loading?: boolean }) {
  const [all, setAll] = useState(false);
  const items = data?.items ?? [];
  const shown = all ? items : items.slice(0, SHOWN);

  return (
    <Panel>
      <PanelHeader
        title="Needs your reply"
        description={
          data && items.length
            ? "Issues and pull requests others opened, where you haven't had the last word. Longest wait first."
            : "Issues and pull requests others opened, where you haven't had the last word."
        }
        action={
          data && items.length > 0 ? (
            <Badge tone="warning">{comma(data.totals.waiting)} waiting</Badge>
          ) : undefined
        }
      />
      {loading ? (
        <div className="space-y-2 px-6 pb-6">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-14" />
          ))}
        </div>
      ) : !items.length ? (
        <div className="flex items-center gap-4 px-6 pb-6">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-positive/25 bg-positive/10 text-positive">
            <Inbox className="size-4" />
          </span>
          <div>
            <p className="text-[14px] font-medium text-ink">You're all caught up</p>
            <p className="text-[13px] text-ink-3">
              {data?.totals.repos_checked
                ? `Nobody is waiting on you across ${comma(data.totals.repos_checked)} repositories.`
                : "This fills in after the next sync."}
            </p>
          </div>
        </div>
      ) : (
        <>
          <ul className="divide-y divide-hairline border-t border-hairline">
            {shown.map((it) => (
              <AttentionRow key={`${it.repo}#${it.number}`} item={it} />
            ))}
          </ul>
          {items.length > SHOWN && (
            <button
              type="button"
              onClick={() => setAll((v) => !v)}
              className="flex w-full items-center justify-center gap-1.5 border-t border-hairline py-3 text-[12.5px] font-medium text-ink-3 transition-colors hover:text-ink"
            >
              {all ? "Show fewer" : `Show all ${items.length}`}
              <ChevronDown className={cn("size-3.5 transition-transform", all && "rotate-180")} />
            </button>
          )}
        </>
      )}
    </Panel>
  );
}

function AttentionRow({ item }: { item: AttentionItem }) {
  const Icon = item.kind === "pr" ? GitPullRequest : CircleDot;
  const since = parseApiDate(item.waiting_since);
  const days = since ? Math.floor((Date.now() - since.getTime()) / 86_400_000) : 0;
  return (
    <li>
      <a
        href={item.url}
        target="_blank"
        rel="noreferrer"
        className="group flex items-center gap-4 px-6 py-3.5 transition-colors hover:bg-white/[0.025]"
      >
        <Icon className="size-4 shrink-0 text-ink-3" aria-label={item.kind === "pr" ? "Pull request" : "Issue"} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13.5px] font-medium text-ink group-hover:text-indigo-lift">{item.title}</p>
          <p className="mt-0.5 truncate text-[12px] text-ink-3">
            {item.repo} #{item.number} · by {item.author} ·{" "}
            {item.replied ? "new comment" : "opened"} {relativeTime(item.waiting_since)}
          </p>
        </div>
        <Tooltip content={`Waiting since ${formatDate(item.waiting_since)}`}>
          <span
            className={cn(
              "tnum shrink-0 rounded-md px-2 py-1 text-[11.5px] font-medium",
              days >= 14 ? "bg-warning/12 text-warning" : "bg-white/[0.04] text-ink-2",
            )}
          >
            {daysSince(item.waiting_since)}
          </span>
        </Tooltip>
        <ExternalLink className="size-3.5 shrink-0 text-ink-3 opacity-0 transition-opacity group-hover:opacity-100" />
      </a>
    </li>
  );
}

/* ── Open work: small figures in one strip ────────────────────────────────── */

export function OpenWorkStrip({ data, loading }: { data: Attention | undefined; loading?: boolean }) {
  const t = data?.totals;
  const cells = [
    {
      label: "Open issues",
      value: t ? comma(t.open_issues) : undefined,
      hint: "Issues only. GitHub's own count mixes in pull requests.",
    },
    {
      label: "Open pull requests",
      value: t ? comma(t.open_prs) : undefined,
      sub: t && t.bot_prs_open ? `${comma(t.bot_prs_open)} from bots` : undefined,
      hint: "Bots: Dependabot, Renovate and similar.",
    },
    {
      label: "Typical time to close an issue",
      value: t ? durationLabel(t.median_issue_close_hours) : undefined,
      hint: "Median over issues others opened: the 30 most recently closed in each repository.",
    },
    {
      label: "Typical time to merge a PR",
      value: t ? durationLabel(t.median_pr_merge_hours) : undefined,
      hint: "Median over pull requests others opened: the 30 most recently merged in each repository.",
    },
  ];
  return (
    <Panel className="grid grid-cols-2 divide-hairline lg:grid-cols-4 lg:divide-x">
      {cells.map((c, i) => (
        <div
          key={c.label}
          className={cn("px-6 py-5", i < 2 && "border-b border-hairline lg:border-b-0", i % 2 === 0 && "border-r border-hairline lg:border-r-0")}
        >
          <Tooltip content={c.hint}>
            <p className="w-fit cursor-default text-[12px] text-ink-3">{c.label}</p>
          </Tooltip>
          {loading || c.value === undefined ? (
            <Skeleton className="mt-2 h-7 w-20" />
          ) : (
            <p className="tnum mt-1.5 text-[22px] leading-tight font-semibold text-ink">
              {c.value}
              {c.sub && <span className="ml-2 text-[12px] font-normal text-ink-3">{c.sub}</span>}
            </p>
          )}
        </div>
      ))}
    </Panel>
  );
}

/* ── Repository health checklist ──────────────────────────────────────────── */

export function HygienePanel({ data, loading }: { data: RepoHygiene | undefined; loading?: boolean }) {
  const checks: { key: string; label: string; detail: string; repos: RepoLink[] }[] = data
    ? [
        {
          key: "stale",
          label: "Not touched in a year",
          detail: "Archive them if they're done, so visitors know.",
          repos: data.stale,
        },
        {
          key: "desc",
          label: "No description",
          detail: "The first thing people read in search and on your profile.",
          repos: data.no_description,
        },
        {
          key: "license",
          label: "Public, without a license",
          detail: "Without one, nobody may legally reuse the code.",
          repos: data.no_license,
        },
        {
          key: "topics",
          label: "Public, without topics",
          detail: "Topics are how people find repositories by subject.",
          repos: data.no_topics,
        },
      ]
    : [];
  const issues = checks.reduce((n, c) => n + (c.repos.length ? 1 : 0), 0);

  return (
    <Panel>
      <PanelHeader
        title="Repository upkeep"
        description={
          data
            ? `${comma(data.checked)} repositories checked${data.archived ? `, ${comma(data.archived)} archived` : ""}. Forks left out.`
            : "Checks over the repositories you own"
        }
        action={
          data && checks.length ? (
            issues ? (
              <Badge tone="warning">{issues} to look at</Badge>
            ) : (
              <Badge tone="positive">All good</Badge>
            )
          ) : undefined
        }
      />
      {loading || !data ? (
        <div className="space-y-2 px-6 pb-6">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-12" />
          ))}
        </div>
      ) : (
        <ul className="divide-y divide-hairline border-t border-hairline">
          {checks.map((c) => (
            <HygieneRow key={c.key} label={c.label} detail={c.detail} repos={c.repos} />
          ))}
        </ul>
      )}
    </Panel>
  );
}

function HygieneRow({ label, detail, repos }: { label: string; detail: string; repos: RepoLink[] }) {
  const [open, setOpen] = useState(false);
  const ok = repos.length === 0;
  return (
    <li>
      <button
        type="button"
        disabled={ok}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-3.5 px-6 py-3.5 text-left transition-colors enabled:hover:bg-white/[0.025]"
      >
        <span
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-full",
            ok ? "bg-positive/12 text-positive" : "bg-warning/12 text-warning",
          )}
        >
          {ok ? <Check className="size-3.5" aria-label="Passing" /> : <AlertCircle className="size-3.5" aria-label="Needs a look" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] font-medium text-ink">{label}</span>
          <span className="block truncate text-[12px] text-ink-3">{detail}</span>
        </span>
        <span className={cn("tnum text-[13px] font-medium", ok ? "text-ink-3" : "text-ink")}>
          {ok ? "None" : comma(repos.length)}
        </span>
        {!ok && <ChevronDown className={cn("size-3.5 text-ink-3 transition-transform", open && "rotate-180")} />}
      </button>
      {open && !ok && (
        <div className="flex flex-wrap gap-1.5 px-6 pb-4 pl-[60px]">
          {repos.map((r) => (
            <a
              key={r.name}
              href={r.html_url}
              target="_blank"
              rel="noreferrer"
              className="rounded-md border border-hairline bg-white/[0.03] px-2 py-1 text-[12px] text-ink-2 transition-colors hover:border-hairline-strong hover:text-ink"
            >
              {r.name}
            </a>
          ))}
        </div>
      )}
    </li>
  );
}

/* ── Where your work went ─────────────────────────────────────────────────── */

const WORK_ROWS = 8;

export function WorkByRepoPanel({ data, loading }: { data: ContributionsByRepo | undefined; loading?: boolean }) {
  const [all, setAll] = useState(false);
  const repos = data?.repos ?? [];
  const shown = all ? repos : repos.slice(0, WORK_ROWS);
  const max = Math.max(1, ...repos.map((r) => r.total));
  const outsidePct = data && data.total ? Math.round((data.outside_total / data.total) * 100) : 0;

  return (
    <Panel>
      <PanelHeader
        title="Where your work went"
        description={
          data && data.total
            ? `Last 12 months, by repository. ${outsidePct}% went to repositories you don't own.`
            : "Last 12 months of commits, pull requests, issues and reviews, by repository"
        }
      />
      {loading ? (
        <div className="space-y-3 px-6 pb-6">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-9" />
          ))}
        </div>
      ) : !repos.length ? (
        <p className="px-6 pb-6 text-[13px] text-ink-3">This fills in after the next sync.</p>
      ) : (
        <>
          <ul className="space-y-3.5 px-6 pb-6">
            {shown.map((r) => (
              <li key={r.name} className="space-y-1.5">
                <div className="flex items-center justify-between gap-3 text-[13px]">
                  <a
                    href={r.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex min-w-0 items-center gap-2 text-ink-2 hover:text-ink"
                  >
                    <span className="truncate">{r.name}</span>
                    {!r.own && (
                      <Badge tone="neutral" className="px-1.5 py-0 text-[10px]">
                        {r.owner}
                      </Badge>
                    )}
                  </a>
                  <Tooltip
                    content={[
                      r.commits && `${comma(r.commits)} commits`,
                      r.prs && `${comma(r.prs)} pull requests`,
                      r.issues && `${comma(r.issues)} issues`,
                      r.reviews && `${comma(r.reviews)} reviews`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  >
                    <span className="tnum shrink-0 cursor-default text-ink">{compact(r.total)}</span>
                  </Tooltip>
                </div>
                <div className="h-1.5 rounded-full bg-white/[0.05]">
                  <div
                    className="h-full rounded-full transition-[width] duration-700"
                    style={{ width: `${(r.total / max) * 100}%`, background: ACCENT, minWidth: 6 }}
                  />
                </div>
              </li>
            ))}
          </ul>
          {repos.length > WORK_ROWS && (
            <button
              type="button"
              onClick={() => setAll((v) => !v)}
              className="flex w-full items-center justify-center gap-1.5 border-t border-hairline py-3 text-[12.5px] font-medium text-ink-3 transition-colors hover:text-ink"
            >
              {all ? "Show fewer" : `Show all ${repos.length}`}
              <ChevronDown className={cn("size-3.5 transition-transform", all && "rotate-180")} />
            </button>
          )}
        </>
      )}
    </Panel>
  );
}
