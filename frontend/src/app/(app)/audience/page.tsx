"use client";

import { ArrowLeftRight, ExternalLink, Mail, PartyPopper, SearchX, UserRound, Users } from "lucide-react";
import Image from "next/image";
import { useEffect, useState } from "react";
import { HistoryDrawer } from "@/components/audience/history-drawer";
import { AudiencePanel, RangeTabs } from "@/components/dashboard/insights";
import { Panel, PanelHeader } from "@/components/ui/card";
import { Column, DataTable, Pagination } from "@/components/ui/data-table";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, Tooltip } from "@/components/ui/overlays";
import { ErrorState, StaleNote } from "@/components/ui/error-state";
import { EmptyState, PageHeading, SearchInput, Skeleton, StatusPill } from "@/components/ui/primitives";
import type { InsightRange, NotableBy, NotableFollowers } from "@/lib/types";
import { cn } from "@/lib/utils";
import { comma, formatDate, relativeTime, sizedAvatar } from "@/lib/format";
import { usePrefs } from "@/lib/prefs";
import { safeDisplayName } from "@/lib/name-filter";
import {
  isEvent,
  isRepeat,
  useAudience,
  useDebounced,
  useFollowerStats,
  useInsights,
  useNotableFollowers,
  type AudienceRow,
  type AudienceView,
} from "@/lib/hooks";

const COPY: Record<AudienceView, { title: string; empty: string; emptyHint: string }> = {
  followers: {
    title: "Followers",
    empty: "No followers yet",
    emptyHint: "Run a sync to pull your audience from GitHub.",
  },
  following: {
    title: "Following",
    empty: "Not following anyone",
    emptyHint: "Run a sync to pull the accounts you follow.",
  },
  repeat: {
    title: "Back and forth",
    empty: "No back-and-forth yet",
    emptyHint: "People who follow and unfollow more than once show up here, from the second change on.",
  },
  unfollowed: {
    title: "Lost followers",
    empty: "Nobody has unfollowed you",
    emptyHint: "Everyone who followed you is still here.",
  },
};

/** One line under the tabs, so each view says exactly who is in it. */
const EXPLAIN: Record<AudienceView, string> = {
  followers: "Everyone following you now, newest first.",
  following: "Every account you follow.",
  repeat: "People who followed and unfollowed you more than once. Most changes first.",
  unfollowed: "People who unfollowed you and haven't come back.",
};

/** The middle of a follower row: their public email, then small chips for
 * followers, following and repositories, from the public profile GitPulse reads
 * during syncs. Empty until it's been read. */
function AboutCell({ row }: { row: AudienceRow }) {
  if (isEvent(row) || isRepeat(row)) return null;
  const chips = (
    [
      [row.followers_count, "follower", "followers"],
      [row.following_count, "following", "following"],
      [row.public_repos, "repo", "repos"],
    ] as const
  ).filter(([n]) => typeof n === "number");
  if (!row.email && !chips.length) return <span className="text-[12.5px] text-ink-3/60">—</span>;
  return (
    <div className="min-w-0 space-y-1.5">
      {row.email && (
        <a
          href={`mailto:${row.email}`}
          onClick={(e) => e.stopPropagation()}
          className="flex w-fit max-w-full items-center gap-1.5 truncate text-[12.5px] text-ink-2 hover:text-ink hover:underline"
        >
          <Mail className="size-3 shrink-0 text-ink-3" />
          <span className="truncate">{row.email}</span>
        </a>
      )}
      {chips.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {chips.map(([n, one, many]) => (
            <span
              key={many}
              className="rounded-[4px] border border-hairline bg-white/[0.03] px-1.5 py-px text-[11px] leading-[16px] text-ink-3"
            >
              <span className="tabular-nums text-ink-2">{comma(n!)}</span> {n === 1 ? one : many}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function times(n: number) {
  return n === 1 ? "once" : n === 2 ? "twice" : `${n} times`;
}

/** "Follows you" / "You follow": the other direction of the relationship, which
 * the tab alone doesn't say. Quiet on purpose; it marks, it doesn't decorate. */
function RelationMark({ row }: { row: AudienceRow }) {
  const label =
    "follows_you" in row && row.follows_you ? "Follows you" : "you_follow" in row && row.you_follow ? "You follow" : null;
  if (!label) return null;
  return (
    <span className="shrink-0 rounded-[4px] border border-hairline px-1.5 py-px text-[10.5px] leading-[15px] text-ink-3">
      {label}
    </span>
  );
}

function UserCell({ row }: { row: AudienceRow }) {
  const previous =
    "previous_logins" in row && row.previous_logins?.length
      ? row.previous_logins[row.previous_logins.length - 1]
      : null;
  // A display name that is a slur or profanity isn't shown; the login leads instead.
  const name = safeDisplayName(row.name);

  return (
    <div className="flex min-w-0 items-center gap-3">
      <Image
        src={sizedAvatar(row.avatar_url, 32)}
        alt=""
        width={32}
        height={32}
        className="size-8 shrink-0 rounded-full ring-1 ring-hairline"
        loading="lazy"
        // Served straight from GitHub's CDN, already the right size and format.
        // Passing 24 of these through Next's image optimiser on first paint adds
        // a cold optimisation per unique avatar and buys nothing.
        unoptimized
      />
      <div className="min-w-0">
        {/* Display name leads when there is one; the handle is the identifier
            underneath. Plenty of profiles have no name — then the handle leads
            alone rather than showing an empty row. */}
        {name ? (
          <>
            <p className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[13.5px] font-medium text-ink">{name}</span>
              <RelationMark row={row} />
            </p>
            <p className="truncate text-[11.5px] text-ink-3">
              @{row.login}
              {previous && <span className="text-ink-3/70"> · formerly @{previous}</span>}
            </p>
          </>
        ) : (
          <>
            <p className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[13.5px] font-medium text-ink">{row.login}</span>
              <RelationMark row={row} />
            </p>
            {previous && (
              <p className="truncate text-[11.5px] text-ink-3">formerly @{previous}</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** Followers with the biggest audiences of their own: the people whose follow
 * carries reach. Ranked by their follower count, read from GitHub during syncs. */
const NOTABLE_COPY: Record<NotableBy, { blurb: string; unit: [string, string] }> = {
  followers: { blurb: "Followers with the most followers of their own.", unit: ["follower", "followers"] },
  commits: { blurb: "Followers with the most public commits in the last 12 months.", unit: ["commit", "commits"] },
};

function NotablePanel({
  data,
  loading,
  failed,
  by,
  onBy,
}: {
  data?: NotableFollowers;
  loading: boolean;
  failed: boolean;
  by: NotableBy;
  onBy: (by: NotableBy) => void;
}) {
  const rows = data?.data ?? [];
  const copy = NOTABLE_COPY[by];
  const reading = data ? data.checked < data.total : false;
  if (failed) return null;
  return (
    <Panel>
      <PanelHeader
        title="Notable followers"
        description={
          data && rows.length && reading
            ? `${copy.blurb} Read so far for ${comma(data.checked)} of ${comma(data.total)}; the rest fill in over the next syncs.`
            : copy.blurb
        }
        action={
          <Tabs value={by} onValueChange={(v) => onBy(v as NotableBy)}>
            <TabsList>
              <TabsTrigger value="followers">Most followed</TabsTrigger>
              <TabsTrigger value="commits">Most commits</TabsTrigger>
            </TabsList>
          </Tabs>
        }
      />
      {loading ? (
        <div className="grid gap-px border-t border-hairline sm:grid-cols-2">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="px-6 py-3"><Skeleton className="h-9 w-full" /></div>
          ))}
        </div>
      ) : !rows.length ? (
        <p className="border-t border-hairline px-6 py-5 text-[12.5px] text-ink-3">
          {data && data.total
            ? "Shows up after the next sync, which reads each follower's profile."
            : "No followers yet."}
        </p>
      ) : (
        <ol className="grid grid-cols-1 border-t border-hairline sm:grid-cols-2">
          {rows.map((f, i) => {
            const name = safeDisplayName(f.name);
            const meta = [f.company?.replace(/^@/, ""), f.location].filter(Boolean).join(" · ");
            return (
              <li
                key={f.login}
                className={cn(
                  "min-w-0 border-hairline",
                  i > 0 && "border-t",
                  i === 1 && "sm:border-t-0",
                  i % 2 === 1 && "sm:border-l",
                )}
              >
                <a
                  href={f.html_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-w-0 items-center gap-3 px-4 py-3 transition-colors hover:bg-white/[0.025] sm:px-6"
                >
                  <span className="figure w-4 shrink-0 text-right text-[12px] text-ink-3">{i + 1}</span>
                  <Image
                    src={sizedAvatar(f.avatar_url, 32)}
                    alt=""
                    width={32}
                    height={32}
                    className="size-8 shrink-0 rounded-full ring-1 ring-hairline"
                    loading="lazy"
                    unoptimized
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-medium text-ink">{name || f.login}</span>
                    <span className="block truncate text-[11.5px] text-ink-3">
                      {name ? `@${f.login}` : ""}
                      {name && meta ? " · " : ""}
                      {meta}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    {(() => {
                      const n = (by === "commits" ? f.commits_year : f.followers_count) ?? 0;
                      return (
                        <>
                          <span className="figure block text-[13.5px] text-ink">{comma(n)}</span>
                          <span className="block text-[11px] text-ink-3">{n === 1 ? copy.unit[0] : copy.unit[1]}</span>
                        </>
                      );
                    })()}
                  </span>
                </a>
              </li>
            );
          })}
        </ol>
      )}
    </Panel>
  );
}

export default function AudiencePage() {
  const [view, setView] = useState<AudienceView>("followers");
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [historyFor, setHistoryFor] = useState<string | null>(null);

  const { prefs } = usePrefs();
  const perPage = prefs.pageSize;
  const debounced = useDebounced(search);

  // Searching, switching tabs, or resizing the page must reset to page 1 —
  // otherwise you land on a page that no longer exists.
  useEffect(() => {
    setPage(1);
  }, [debounced, view, perPage]);

  const stats = useFollowerStats();
  const statsFailed = stats.isError && !stats.data;
  // Growth follows its own range; the lists below are always "now".
  const [range, setRange] = useState<InsightRange>(0);
  const insights = useInsights(range);
  const [notableBy, setNotableBy] = useState<NotableBy>("followers");
  const notable = useNotableFollowers(notableBy);
  const q = useAudience(view, { page, per_page: perPage, search: debounced });

  const rows = q.data?.data ?? [];
  const total = q.data?.total ?? 0;
  // isFetching (not isLoading) — with keepPreviousData the old page stays mounted,
  // so this is what tells us a refresh is in flight.
  const busy = q.isFetching;

  const repeatColumns: Column<AudienceRow>[] =
    view === "repeat"
      ? [
          {
            id: "pattern",
            header: "Pattern",
            width: 230,
            cell: (row) =>
              isRepeat(row) ? (
                <span className="text-[12.5px] text-ink-2">
                  Followed {times(row.follows)}, left {times(row.unfollows)}
                </span>
              ) : null,
          },
          {
            id: "status",
            header: "Now",
            width: 140,
            cell: (row) =>
              isRepeat(row) ? (
                row.following_now ? (
                  <StatusPill tone="positive">Following</StatusPill>
                ) : (
                  <StatusPill tone="neutral">Not following</StatusPill>
                )
              ) : null,
          },
        ]
      : [];

  const columns: Column<AudienceRow>[] = [
    {
      id: "user",
      header: "User",
      minWidth: 200,
      cell: (row) => <UserCell row={row} />,
    },
    ...repeatColumns,
    ...(view === "followers"
      ? [{ id: "about", header: "About", minWidth: 220, mobile: false, cell: (row: AudienceRow) => <AboutCell row={row} /> }]
      : []),
    // No status column: the tab already says what these rows are. Repeating
    // "Follower" on all 1,217 rows of the Followers tab is pure noise.
    {
      id: "when",
      header: view === "unfollowed" ? "Unfollowed" : view === "repeat" ? "Last change" : "Followed",
      width: 150,
      mobileWidth: 92,
      cell: (row) => {
        if (isRepeat(row))
          return (
            <Tooltip content={`Noticed ${formatDate(row.last_at)}`}>
              <span className="cursor-default text-[12.5px] text-ink-2">{relativeTime(row.last_at)}</span>
            </Tooltip>
          );
        // Their first sync's followers were already there: no follow time to give.
        if (!isEvent(row) && row.is_initial)
          return (
            <span className="text-[12.5px] text-ink-3" title="Already following when tracking began">
              Before tracking
            </span>
          );
        const at = isEvent(row) ? row.event_at : row.captured_at;
        return (
          <Tooltip content={`Noticed ${formatDate(at)}`}>
            <span className="cursor-default text-[12.5px] text-ink-2">{relativeTime(at)}</span>
          </Tooltip>
        );
      },
    },
    {
      id: "actions",
      header: "",
      srLabel: "Open on GitHub",
      width: 56,
      mobile: false,
      align: "right",
      cell: (row) => (
        <Button size="icon" variant="ghost" asChild className="size-8">
          <a
            href={row.html_url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${row.login} on GitHub`}
            onClick={(e) => e.stopPropagation()}
          >
            <ExternalLink className="size-3.5" />
          </a>
        </Button>
      ),
    },
  ];

  const st = stats.data;
  const tabs: { view: AudienceView; label: string; value: number | undefined; sub?: string }[] = [
    {
      view: "followers",
      label: "Followers",
      value: st?.total_followers,
      sub: st ? `${comma(st.fans)} you don't follow back` : undefined,
    },
    {
      view: "following",
      label: "Following",
      value: st?.total_following,
      sub: st ? `${comma(st.mutual)} follow you back` : undefined,
    },
    {
      view: "repeat",
      label: "Back and forth",
      value: st?.repeat,
      sub: st ? (st.repeat ? `${comma(st.repeat_following_now)} following you now` : "Followed and left more than once") : undefined,
    },
    {
      view: "unfollowed",
      label: "Lost",
      value: st?.total_unfollowed_events,
      sub: "Left and haven't come back",
    },
  ];

  return (
    <div className="space-y-8">
      <PageHeading
        title="Audience"
        description="Who follows you, who you follow, who left, and who keeps coming and going."
        action={<RangeTabs value={range} onChange={setRange} />}
      />

      <AudiencePanel data={insights.data} loading={insights.isLoading} withRecent={false} title="Growth" />

      <NotablePanel
        data={notable.data}
        loading={notable.isLoading}
        failed={notable.isError && !notable.data}
        by={notableBy}
        onBy={setNotableBy}
      />

      <Panel className="overflow-hidden">
        {/* The figures are the tabs: one control, not a row of cards plus a tab bar. */}
        <div role="tablist" aria-label="Audience lists" className="grid grid-cols-2 border-b border-hairline lg:grid-cols-4">
          {tabs.map((t, i) => {
            const active = view === t.view;
            return (
              <button
                key={t.view}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setView(t.view)}
                className={cn(
                  "relative min-w-0 border-hairline px-5 py-4 text-left transition-colors",
                  i % 2 === 1 && "border-l",
                  i >= 2 && "border-t lg:border-t-0",
                  i >= 1 && "lg:border-l",
                  active ? "bg-white/[0.03]" : "hover:bg-white/[0.02]",
                )}
              >
                <span className={cn("block text-[12.5px]", active ? "text-ink" : "text-ink-3")}>{t.label}</span>
                {t.value === undefined && statsFailed ? (
                  <span className="figure mt-2 block text-[22px] leading-none text-ink-3" title="Couldn't load this figure">—</span>
                ) : t.value === undefined ? (
                  <Skeleton className="mt-2 h-6 w-14" />
                ) : (
                  <span className={cn("figure mt-2 block text-[22px] leading-none font-medium", active ? "text-ink" : "text-ink-2")}>
                    {comma(t.value)}
                  </span>
                )}
                {t.sub && <span className="mt-2 block truncate text-[12px] text-ink-3">{t.sub}</span>}
                {active && <span aria-hidden className="absolute inset-x-0 -bottom-px h-0.5 bg-indigo-2" />}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-5 py-3">
          <p className="text-[12.5px] text-ink-3">{EXPLAIN[view]} Select a row for its full history.</p>
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search by username…"
            busy={busy && !!debounced}
            className="w-full sm:w-64"
          />
        </div>
        {q.isError && q.data && !q.isFetching && (
          <div className="border-b border-hairline px-5 py-3">
            <StaleNote error={q.error} updatedAt={q.dataUpdatedAt} onRetry={() => q.refetch()} />
          </div>
        )}

        <DataTable
          columns={columns}
          rows={rows}
          loading={q.isLoading}
          rowKey={(r) => String(r.github_id ?? r.login)}
          onRowClick={(r) => setHistoryFor(r.login)}
          empty={
            q.isError ? (
              <ErrorState error={q.error} what={`your ${COPY[view].title.toLowerCase()}`} onRetry={() => q.refetch()} />
            ) : debounced ? (
              <EmptyState
                icon={<SearchX className="size-6" />}
                title={`No results for “${debounced}”`}
                description="Try a different username."
                action={
                  <Button variant="secondary" size="sm" onClick={() => setSearch("")}>
                    Clear search
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={
                  view === "unfollowed" ? (
                    <PartyPopper className="size-6" />
                  ) : view === "repeat" ? (
                    <ArrowLeftRight className="size-6" />
                  ) : view === "following" ? (
                    <UserRound className="size-6" />
                  ) : (
                    <Users className="size-6" />
                  )
                }
                title={COPY[view].empty}
                description={COPY[view].emptyHint}
              />
            )
          }
        />

        <Pagination page={page} perPage={perPage} total={total} onPage={setPage} />
      </Panel>


      <HistoryDrawer login={historyFor} onClose={() => setHistoryFor(null)} />
    </div>
  );
}
