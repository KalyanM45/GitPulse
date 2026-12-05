"use client";

import { ArrowLeftRight, ExternalLink, Handshake, PartyPopper, SearchX, UserMinus, UserRound, Users } from "lucide-react";
import Image from "next/image";
import { useEffect, useState, type ReactNode } from "react";
import { HistoryDrawer } from "@/components/audience/history-drawer";
import { Panel } from "@/components/ui/card";
import { Column, DataTable, Pagination } from "@/components/ui/data-table";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { ErrorState, StaleNote } from "@/components/ui/error-state";
import { EmptyState, PageHeading, SearchInput, Skeleton, StatusPill } from "@/components/ui/primitives";
import { changeWindow, comma, formatDateTime, relativeTime, sizedAvatar } from "@/lib/format";
import { usePrefs } from "@/lib/prefs";
import {
  isEvent,
  isRepeat,
  useAudience,
  useDebounced,
  useFollowerStats,
  useProfile,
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

function times(n: number) {
  return n === 1 ? "once" : n === 2 ? "twice" : `${n} times`;
}

function UserCell({ row }: { row: AudienceRow }) {
  const previous =
    "previous_logins" in row && row.previous_logins?.length
      ? row.previous_logins[row.previous_logins.length - 1]
      : null;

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
        {row.name ? (
          <>
            <p className="truncate text-[13.5px] font-medium text-ink">{row.name}</p>
            <p className="truncate text-[11.5px] text-ink-3">
              @{row.login}
              {previous && <span className="text-ink-3/70"> · formerly @{previous}</span>}
            </p>
          </>
        ) : (
          <>
            <p className="truncate text-[13.5px] font-medium text-ink">{row.login}</p>
            {previous && (
              <p className="truncate text-[11.5px] text-ink-3">formerly @{previous}</p>
            )}
          </>
        )}
      </div>
    </div>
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
  const profile = useProfile();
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
    // No status column: the tab already says what these rows are. Repeating
    // "Follower" on all 1,217 rows of the Followers tab is pure noise.
    {
      id: "when",
      header: view === "unfollowed" ? "Unfollowed" : view === "repeat" ? "Last change" : "Followed",
      width: 190,
      cell: (row) => {
        if (isRepeat(row))
          return (
            <span className="text-[12.5px] text-ink-3" title={formatDateTime(row.last_at)}>
              {relativeTime(row.last_at)}
            </span>
          );
        // Their first sync's followers were already there: no follow time to give.
        if (!isEvent(row) && row.is_initial)
          return (
            <span className="text-[12.5px] text-ink-3" title="Already following when tracking began">
              Before tracking
            </span>
          );
        const w = changeWindow(isEvent(row) ? row.event_at : row.captured_at, row.since_at);
        return (
          <span className="text-[12.5px] text-ink-3" title={w.title}>
            {w.label}
          </span>
        );
      },
    },
    {
      id: "actions",
      header: "",
      width: 150,
      align: "right",
      cell: (row) => (
        <div className="flex items-center justify-end gap-1">
          <Button
            size="sm"
            variant="ghost"
            onClick={(e) => {
              e.stopPropagation();
              setHistoryFor(row.login);
            }}
          >
            History
          </Button>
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
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-8">
      <PageHeading
        title="Audience"
        description="Who follows you, who you follow, who left, and who keeps coming and going."
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Summary
          failed={statsFailed}
          label="Followers"
          value={stats.data?.total_followers}
          sub={stats.data ? `${comma(stats.data.total_followed_events)} new since tracking began` : undefined}
          icon={<Users className="size-3.5" />}
          active={view === "followers"}
          onClick={() => setView("followers")}
        />
        <Summary
          failed={statsFailed}
          label="Following"
          value={stats.data?.total_following}
          sub={stats.data ? `${comma(stats.data.mutual)} follow you back` : undefined}
          icon={<Handshake className="size-3.5" />}
          active={view === "following"}
          onClick={() => setView("following")}
        />
        <Summary
          failed={statsFailed}
          label="Lost followers"
          value={stats.data?.total_unfollowed_events}
          sub="Unfollowed you and haven't come back"
          icon={<UserMinus className="size-3.5" />}
          active={view === "unfollowed"}
          onClick={() => setView("unfollowed")}
        />
        <Summary
          failed={statsFailed}
          label="Back and forth"
          value={stats.data?.repeat}
          sub={
            stats.data
              ? stats.data.repeat
                ? `${comma(stats.data.repeat_following_now)} following you right now`
                : "Followed and unfollowed more than once"
              : undefined
          }
          icon={<ArrowLeftRight className="size-3.5" />}
          active={view === "repeat"}
          onClick={() => setView("repeat")}
        />
      </div>

      <Panel className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-hairline px-5 py-4">
          <Tabs value={view} onValueChange={(v) => setView(v as AudienceView)} className="max-w-full min-w-0">
            <TabsList className="max-w-full overflow-x-auto">
              <TabsTrigger value="followers" count={stats.data?.total_followers}>
                Followers
              </TabsTrigger>
              <TabsTrigger value="following" count={profile.data?.following}>
                Following
              </TabsTrigger>
              <TabsTrigger value="repeat" count={stats.data?.repeat}>
                Back and forth
              </TabsTrigger>
              <TabsTrigger value="unfollowed" count={stats.data?.total_unfollowed_events}>
                Lost
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search by username…"
            busy={busy && !!debounced}
            className="w-full sm:w-72"
          />
        </div>
        <p className="border-b border-hairline px-5 py-2.5 text-[12.5px] text-ink-3">{EXPLAIN[view]}</p>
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

/** A figure at the top that doubles as a shortcut to its tab. */
function Summary({
  failed,
  label,
  value,
  sub,
  icon,
  active,
  onClick,
}: {
  failed?: boolean;
  label: string;
  value: number | undefined;
  sub?: string;
  icon: ReactNode;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={
        "group rounded-card border bg-glass px-5 py-4 text-left backdrop-blur-2xl transition-colors " +
        (active ? "border-indigo-2/40 bg-indigo-2/[0.07]" : "border-hairline hover:border-hairline-strong")
      }
    >
      <span className="flex items-center justify-between text-[12px] text-ink-3">
        {label}
        <span className={active ? "text-indigo-lift" : "text-ink-3 group-hover:text-ink-2"}>{icon}</span>
      </span>
      {value === undefined && failed ? (
        <span className="mt-1.5 block text-[24px] leading-tight font-semibold text-ink-3" title="Couldn't load this figure">
          —
        </span>
      ) : value === undefined ? (
        <Skeleton className="mt-2 h-7 w-16" />
      ) : (
        <span className="tnum mt-1.5 block text-[24px] leading-tight font-semibold text-ink">{comma(value)}</span>
      )}
      {sub && <span className="mt-1 block truncate text-[11.5px] text-ink-3">{sub}</span>}
    </button>
  );
}
