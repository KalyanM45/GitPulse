"use client";

/** The people behind a repository's stars: who starred it lately, and who took
 * their star back, found by comparing each sync's list with the one before. */

import Image from "next/image";
import Link from "next/link";
import { useState, type ReactNode } from "react";

import { Empty } from "@/components/dashboard/insights";
import { Panel, PanelHeader } from "@/components/ui/card";
import { Pagination, usePaged } from "@/components/ui/data-table";
import { ErrorState } from "@/components/ui/error-state";
import { Badge, Skeleton } from "@/components/ui/primitives";
import { comma, dayLabel, formatDate, relativeTime, sizedAvatar } from "@/lib/format";
import { useStargazers, useUnstarred } from "@/lib/hooks";
import { useBasePath } from "@/lib/paths";
import type { StarPerson, Stargazers, Unstarred } from "@/lib/types";

const PER_PAGE = 8;

function PersonRow({ p, detail, at, atTitle }: { p: StarPerson; detail: ReactNode; at: string; atTitle: string }) {
  return (
    <li className="flex items-center gap-3 px-6 py-2.5">
      <Image
        src={sizedAvatar(p.avatar_url, 32)}
        alt=""
        width={32}
        height={32}
        className="size-8 shrink-0 rounded-full ring-1 ring-hairline"
        loading="lazy"
        unoptimized
      />
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-center gap-2">
          <a
            href={p.html_url}
            target="_blank"
            rel="noopener noreferrer"
            className="truncate py-0.5 text-[13.5px] font-medium text-ink hover:text-indigo-lift"
          >
            {p.login}
          </a>
          {p.follows_you && (
            <span className="shrink-0 rounded-[4px] border border-hairline px-1.5 py-px text-[10.5px] leading-[15px] text-ink-3">
              Follows you
            </span>
          )}
        </p>
        {detail && <p className="truncate text-[12px] text-ink-3">{detail}</p>}
      </div>
      <span className="shrink-0 text-[12.5px] text-ink-3" title={atTitle}>
        {relativeTime(at)}
      </span>
    </li>
  );
}

function Rows() {
  return (
    <div className="space-y-2 px-6 pb-6">
      {Array.from({ length: 4 }, (_, i) => (
        <Skeleton key={i} className="h-11" />
      ))}
    </div>
  );
}

/** How long they'd had it: "Starred for 8 months", or "for 3 days". */
function kept(u: Unstarred) {
  const days = Math.max(0, Math.round((Date.parse(u.event_at) - Date.parse(u.starred_at)) / 86_400_000));
  const [n, unit] = days < 45 ? [days, "day"] : days < 700 ? [Math.round(days / 30.4), "month"] : [Math.round(days / 365), "year"];
  return n < 1 ? "Starred for less than a day" : `Starred for ${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** Everyone who took a star back: for one repository, or across all of them. */
export function UnstarredPanel({ repo }: { repo?: string }) {
  const [page, setPage] = useState(1);
  const base = useBasePath();
  const q = useUnstarred({ page, per_page: PER_PAGE, repo });
  const d = q.data;
  return (
    <Panel className="flex flex-col">
      <PanelHeader
        title="Unstarred"
        description={
          d?.tracked_since
            ? `People who took their star back since ${formatDate(d.tracked_since)}`
            : "People who took their star back"
        }
        action={d && d.total > 0 ? <Badge tone="neutral">{comma(d.total)}</Badge> : undefined}
      />
      {q.isError && !d ? (
        <ErrorState error={q.error} what="who unstarred" onRetry={() => q.refetch()} />
      ) : !d ? (
        <Rows />
      ) : !d.tracked_since ? (
        <Empty>The next full sync notes who stars you now. Anyone who leaves after that shows here.</Empty>
      ) : !d.total ? (
        <Empty>Nobody has taken a star back since tracking began.</Empty>
      ) : (
        <>
          <ul className="divide-y divide-hairline border-t border-hairline">
            {d.data.map((u) => (
              <PersonRow
                key={`${u.repo}:${u.github_id}:${u.event_at}`}
                p={u}
                at={u.event_at}
                atTitle={`Noticed ${formatDate(u.event_at)}`}
                detail={
                  <>
                    {!repo && (
                      <>
                        <Link href={`${base}/repositories/${encodeURIComponent(u.repo)}`} className="text-ink-2 underline decoration-ink-3/60 underline-offset-2 hover:text-indigo-lift">
                          {u.repo}
                        </Link>
                        {" · "}
                      </>
                    )}
                    {u.account_gone ? "Account no longer on GitHub" : kept(u)}
                  </>
                }
              />
            ))}
          </ul>
          {d.total > PER_PAGE && (
            <Pagination page={page} perPage={PER_PAGE} total={d.total} onPage={setPage} label="Unstarred pages" />
          )}
        </>
      )}
    </Panel>
  );
}

function facts(d: Stargazers) {
  const out: string[] = [];
  if (d.followers) out.push(`${comma(d.followers)} ${d.followers === 1 ? "follows" : "follow"} you`);
  if (d.star_others) out.push(`${comma(d.star_others)} also star${d.star_others === 1 ? "s" : ""} another of your repositories`);
  if (d.best_day && d.best_day.stars > 1) out.push(`best day ${dayLabel(d.best_day.date)}, ${comma(d.best_day.stars)} stars`);
  return out.join(" · ");
}

function NewestPanel({ d }: { d: Stargazers | undefined }) {
  const { shown, pager } = usePaged(d?.recent ?? [], PER_PAGE);
  return (
    <Panel className="flex flex-col">
      <PanelHeader title="Stargazers" description={(d && facts(d)) || "The newest people to star it"} />
      {!d ? (
        <Rows />
      ) : d.tracking === "waiting" ? (
        <Empty>The newest stargazers show after the next full sync.</Empty>
      ) : d.tracking === "too_many" ? (
        <Empty>This repository has too many stars to list the people behind them.</Empty>
      ) : d.names_hidden ? (
        <Empty>Only the owner sees who starred it.</Empty>
      ) : !shown.length ? (
        <Empty>No stars yet.</Empty>
      ) : (
        <>
          <ul className="divide-y divide-hairline border-t border-hairline">
            {shown.map((p) => (
              <PersonRow key={p.github_id} p={p} at={p.starred_at} atTitle={formatDate(p.starred_at)} detail={null} />
            ))}
          </ul>
          {pager}
        </>
      )}
    </Panel>
  );
}

export function StargazerPanels({ name }: { name: string }) {
  const q = useStargazers(name);
  const d = q.data;
  if (q.isError && !d) return <ErrorState error={q.error} what="stargazers" onRetry={() => q.refetch()} />;
  // Too many to compare, or a page for visitors: nothing to say about who left.
  const alone = d && (d.names_hidden || d.tracking === "too_many");
  return (
    <div className={alone ? undefined : "grid gap-6 xl:grid-cols-2"}>
      <NewestPanel d={d} />
      {!alone && <UnstarredPanel repo={name} />}
    </div>
  );
}
