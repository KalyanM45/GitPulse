"use client";

/**
 * The "act on it" parts of the Overview: what is waiting for your reply, the state
 * of open work, upkeep of your repositories, and where your contributions went.
 */

import {
  ChevronDown,
  CircleDot,
  ExternalLink,
  GitPullRequest,
} from "lucide-react";
import { useState } from "react";
import { EmptyArt } from "@/components/ui/empty";
import { Panel, PanelHeader } from "@/components/ui/card";
import { usePaged } from "@/components/ui/data-table";
import { Badge, Skeleton } from "@/components/ui/primitives";
import { Tooltip } from "@/components/ui/overlays";
import { comma, compact, daysSince, durationLabel, formatDate, relativeTime } from "@/lib/format";
import type { Attention, AttentionItem, RepoHygiene, RepoLink } from "@/lib/types";
import { cn } from "@/lib/utils";

/* ── Needs your reply ─────────────────────────────────────────────────────── */

const SHOWN = 6;
/** Row height, so every page of the list (and the card) is the same height. */
const ROW_H = "h-[68px]";

export function AttentionPanel({ data, loading }: { data: Attention | undefined; loading?: boolean }) {
  const items = data?.items ?? [];
  const { shown, pager } = usePaged(items, SHOWN);

  return (
    <Panel className="flex flex-col">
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
          <EmptyArt name={data?.totals.repos_checked ? "clear" : "clock"} className="h-16 w-20" />
          <div>
            <p className="text-[14px] font-medium text-ink">
              {data?.totals.repos_checked ? "You're all caught up" : "Nothing checked yet"}
            </p>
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
            {/* A short last page keeps the full height, so the card doesn't jump. */}
            {pager &&
              Array.from({ length: SHOWN - shown.length }, (_, i) => (
                <li key={`pad-${i}`} aria-hidden className={cn(ROW_H, "box-content border-transparent!")} />
              ))}
          </ul>
          {pager && <div className="mt-auto">{pager}</div>}
        </>
      )}
    </Panel>
  );
}

export function AttentionRow({ item }: { item: AttentionItem }) {
  const Icon = item.kind === "pr" ? GitPullRequest : CircleDot;
  return (
    <li>
      <a
        href={item.url}
        target="_blank"
        rel="noreferrer"
        className={cn("group flex items-center gap-4 px-6 transition-colors hover:bg-white/[0.025]", ROW_H)}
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
          {/* Plain figure: the panel's "N waiting" badge carries the warning and
              the list is already longest-first, so the rows stay neutral. */}
          <span className="figure shrink-0 cursor-default text-right text-[12.5px] text-ink-2">
            {daysSince(item.waiting_since)}
          </span>
        </Tooltip>
        <ExternalLink className="size-3.5 shrink-0 text-ink-3 opacity-0 transition-opacity group-hover:opacity-100" />
      </a>
    </li>
  );
}

/* ── Open work: small figures in one strip ────────────────────────────────── */

/** Below this many items a median says more about one person than about you. */
const MIN_FOR_TYPICAL = 3;

/** A "typical time" cell: the median, how many items it rests on, and no figure
 * at all when there are too few to call anything typical. */
function typical(
  label: string,
  hours: number | null | undefined,
  count: number | null | undefined,
  [one, many]: [string, string],
  hint: string,
  ready: boolean,
) {
  if (!ready) return { label, value: undefined, hint };
  if (count != null && count < MIN_FOR_TYPICAL)
    return {
      label,
      value: "Too few",
      sub: count === 0 ? `none yet` : `only ${count} ${count === 1 ? one : many}`,
      hint,
    };
  return {
    label,
    value: durationLabel(hours ?? null),
    sub: count ? `from ${comma(count)} ${count === 1 ? one : many}` : undefined,
    hint,
  };
}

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
    typical(
      "Typical time to close an issue",
      t?.median_issue_close_hours,
      t?.issue_close_count,
      ["issue", "issues"],
      "Median over issues others opened: the 30 most recently closed in each repository.",
      !!t,
    ),
    typical(
      "Typical time to merge a PR",
      t?.median_pr_merge_hours,
      t?.pr_merge_count,
      ["PR", "PRs"],
      "Median over pull requests others opened and someone else merged (not their own author): the 30 most recently merged in each repository.",
      !!t,
    ),
  ];
  return (
    <div className="grid grid-cols-2 gap-px overflow-hidden rounded-panel border border-hairline bg-hairline lg:grid-cols-4">
      {cells.map((c) => (
        <div key={c.label} className="min-w-0 bg-surface px-5 py-4">
          <Tooltip content={c.hint}>
            <p className="w-fit cursor-default text-[12.5px] text-ink-3">{c.label}</p>
          </Tooltip>
          {loading || c.value === undefined ? (
            <Skeleton className="mt-2 h-7 w-20" />
          ) : (
            <p className="figure mt-2 text-[22px] leading-none font-medium text-ink">
              {c.value}
              {c.sub && <span className="ml-2 text-[12px] font-normal tracking-normal text-ink-3">{c.sub}</span>}
            </p>
          )}
        </div>
      ))}
    </div>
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
    <Panel className="flex flex-col">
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

/** Repository names per page in an opened upkeep check: five rows of two. */
const CHIPS = 10;

function HygieneRow({ label, detail, repos }: { label: string; detail: string; repos: RepoLink[] }) {
  const [open, setOpen] = useState(false);
  const ok = repos.length === 0;
  const { shown, pager } = usePaged(repos, CHIPS);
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
          role="img"
          aria-label={ok ? "Passing" : "Needs a look"}
          className={cn("size-1.5 shrink-0 rounded-full", ok ? "bg-positive" : "bg-warning")}
        />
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
        <>
        {/* Fixed cells, and a short last page padded to full: paging never changes the height. */}
        <div className="grid grid-cols-2 gap-1.5 px-6 pb-4 pl-[60px]">
          {shown.map((r) => (
            <a
              key={r.name}
              href={r.html_url}
              target="_blank"
              rel="noreferrer"
              title={r.name}
              className="h-7 truncate rounded-md border border-hairline bg-white/[0.03] px-2 text-[12px] leading-[26px] text-ink-2 transition-colors hover:border-hairline-strong hover:text-ink"
            >
              {r.name}
            </a>
          ))}
          {pager && Array.from({ length: CHIPS - shown.length }, (_, i) => <span key={`pad-${i}`} aria-hidden className="h-7" />)}
        </div>
        {pager}
        </>
      )}
    </li>
  );
}
