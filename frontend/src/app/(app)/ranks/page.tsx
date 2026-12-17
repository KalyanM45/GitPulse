"use client";

import { ArrowDown, ArrowUp, CalendarClock, Crown, Globe2, MapPin, Minus, Star, Trophy, Users } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from "recharts";
import { axisProps, gridProps, TipBox } from "@/components/dashboard/charts";
import { Panel, PanelHeader } from "@/components/ui/card";
import { QueryGate } from "@/components/ui/error-state";
import { Tabs, TabsList, TabsTrigger, Tooltip } from "@/components/ui/overlays";
import { EmptyState, PageHeading, Skeleton } from "@/components/ui/primitives";
import { ACCENT, CHART_INK } from "@/lib/chart-palette";
import { comma, compact, dayLabel, formatDate, relativeTime, sizedAvatar } from "@/lib/format";
import { useRanks } from "@/lib/hooks";
import type { RankBoard, RankBoardRow, Ranks } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Where the account stands on GitHub: places by followers (world, country, city),
 * its top repositories by stars, how the places move day by day, and what that
 * says. The sync gathers them once a day with GitHub search, so they are close,
 * not exact.
 */

const DAY = 86_400_000;

/** "Top 0.4%": never "Top 0%", whole numbers past 10%. */
function top(rank: number, of: number | undefined) {
  if (!of) return null;
  const pct = Math.max(0.01, (rank / of) * 100);
  return `Top ${pct < 1 ? pct.toFixed(pct < 0.1 ? 2 : 1) : pct < 10 ? pct.toFixed(1).replace(/\.0$/, "") : Math.round(pct)}%`;
}

function yearsSince(at: string) {
  const y = (Date.now() - new Date(at).getTime()) / (365.25 * DAY);
  return y < 1 ? "Less than a year" : `${Math.floor(y)} ${Math.floor(y) === 1 ? "year" : "years"}`;
}

type Row = Ranks["history"][number];

/** The day's row at least `days` before the latest, if the history goes back that far. */
function before(history: Row[], days: number): Row | null {
  const last = history.at(-1);
  if (!last) return null;
  const cutoff = new Date(last.day).getTime() - days * DAY;
  for (let i = history.length - 2; i >= 0; i--) {
    if (new Date(history[i].day).getTime() <= cutoff && history[i].world != null) return history[i];
  }
  return null;
}

export default function RanksPage() {
  const ranks = useRanks();
  const r = ranks.data;

  return (
    <div className="space-y-8">
      <PageHeading
        title="Ranks"
        description={
          r?.fetched_at
            ? `Where you stand on GitHub · updated ${relativeTime(r.fetched_at)} · counted with GitHub search, so close, not exact`
            : "Where you stand on GitHub, counted with GitHub search"
        }
      />
      <QueryGate queries={[ranks]} what="your ranks">
        {ranks.isLoading || !r ? (
          <Loading />
        ) : !r.fetched_at ? (
          <EmptyState
            icon={<Trophy className="size-5" />}
            title="Ranks arrive with the next sync"
            description="They're gathered once a day, during a sync: your place by followers in the world, your country and your city, and your top repositories by stars."
          />
        ) : (
          <Content r={r} />
        )}
      </QueryGate>
    </div>
  );
}

function Loading() {
  return (
    <div className="space-y-6">
      <div className="grid gap-px overflow-hidden rounded-panel border border-hairline bg-hairline sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="bg-surface px-5 py-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-3 h-7 w-24" />
            <Skeleton className="mt-3 h-3 w-32" />
          </div>
        ))}
      </div>
      <Skeleton className="h-72" />
    </div>
  );
}

function Content({ r }: { r: Ranks }) {
  const f = r.followers;
  const tiles: Tile[] = [];
  if (f) {
    tiles.push({
      icon: Globe2,
      label: "World, by followers",
      value: `#${comma(f.world)}`,
      sub: [top(f.world, f.users), `${comma(f.count)} followers`].filter(Boolean).join(" · "),
      hint: `Your place among ${comma(f.users)} GitHub accounts by followers.`,
    });
    for (const p of [f.country, f.region]) {
      if (p)
        tiles.push({
          icon: MapPin,
          label: `${p.name}, by followers`,
          value: `#${comma(p.rank)}`,
          sub: [top(p.rank, p.users), p.users ? `of ${comma(p.users)} accounts` : null].filter(Boolean).join(" · "),
          hint: `Among accounts whose profile location mentions ${p.name}. From the location on your GitHub profile.`,
        });
    }
  }
  if (r.account) {
    tiles.push({
      icon: CalendarClock,
      label: "Account number",
      value: `#${comma(r.account.id)}`,
      sub: `${yearsSince(r.account.created_at)} on GitHub`,
      hint: `Joined ${formatDate(r.account.created_at)}. About ${comma(r.account.newest_id)} accounts exist today.`,
    });
  }

  return (
    <div className="space-y-6">
      <Tiles tiles={tiles} />
      {!f?.country && f && (
        <p className="-mt-3 text-[12.5px] text-ink-3">
          Add a location to your GitHub profile (for example &ldquo;Pune, India&rdquo;) to see your place in your
          country and city.
        </p>
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Leaderboard r={r} />
        <Insights r={r} />
      </div>
      {/* A line needs some days to say anything: until then the board does the talking. */}
      {r.history.filter((h) => h.world != null).length >= CHART_DAYS && <RankChart history={r.history} />}
      <RepoRanks r={r} />
    </div>
  );
}

interface Tile {
  icon: typeof Users;
  label: string;
  value: string;
  sub?: string;
  hint: string;
}

function Tiles({ tiles }: { tiles: Tile[] }) {
  return (
    <div
      className={cn(
        "grid gap-px overflow-hidden rounded-panel border border-hairline bg-hairline",
        "grid-cols-1 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(200px,1fr))]",
      )}
    >
      {tiles.map(({ icon: Icon, ...t }) => (
        <div key={t.label} className="min-w-0 bg-surface px-5 py-4">
          <span className="flex items-center gap-1.5 text-[12.5px] text-ink-3">
            <Icon className="size-3.5" />
            <span className="truncate">{t.label}</span>
          </span>
          <Tooltip content={t.hint}>
            <p className="figure mt-2 w-fit max-w-full cursor-default truncate text-[26px] leading-none font-medium text-ink">
              {t.value}
            </p>
          </Tooltip>
          {t.sub && <p className="mt-2 truncate text-[12px] leading-snug text-ink-3">{t.sub}</p>}
        </div>
      ))}
    </div>
  );
}

/** Days of world ranks before the rank-over-time chart shows. */
const CHART_DAYS = 7;

/**
 * Leaderboards by followers, one tab a place: your own row pinned on top, then
 * the top ten and the accounts just above and below you.
 */
function Leaderboard({ r }: { r: Ranks }) {
  const f = r.followers;
  const tabs = [
    { key: "world", label: "World", board: r.boards?.world },
    { key: "country", label: f?.country?.name, board: r.boards?.country },
    { key: "region", label: f?.region?.name, board: r.boards?.region },
  ].filter((t): t is { key: string; label: string; board: RankBoard } => !!t.label && !!t.board?.near.length);
  const [tab, setTab] = useState("world");
  const current = tabs.find((t) => t.key === tab) ?? tabs[0];
  const me = current?.board.near.find((u) => u.you);
  // Places between the last of the top ten and the first account near you.
  const lastTop = current?.board.top.at(-1);
  const gap = lastTop && current ? current.board.near[0].rank - lastTop.rank - 1 : 0;

  return (
    <Panel>
      <PanelHeader
        title="Leaderboard by followers"
        description="The top accounts and the ones right around you"
        action={
          tabs.length > 1 && (
            <Tabs value={current.key} onValueChange={setTab}>
              <TabsList>
                {tabs.map((t) => (
                  <TabsTrigger key={t.key} value={t.key}>
                    <span className="max-w-28 truncate">{t.label}</span>
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          )
        }
      />
      {!current ? (
        <div className="mx-6 mb-6 flex h-56 items-center justify-center rounded-[8px] border border-dashed border-hairline-strong px-6">
          <p className="max-w-sm text-center text-[13px] leading-relaxed text-ink-3">
            The leaderboard fills in at the next sync: the top accounts by followers and the ones right around you.
          </p>
        </div>
      ) : (
        <div className="px-3 pb-4">
          {/* With the top ten first, your own row is pinned above them to be seen first. */}
          {me && current.board.top.length > 0 && (
            <div className="mb-2">
              <BoardRow u={me} pinned />
            </div>
          )}
          <ol>
            {current.board.top.map((u) => (
              <BoardRow key={u.login} u={u} />
            ))}
            {gap > 0 && (
              <li aria-hidden className="flex items-center gap-3 px-3 py-1.5 text-ink-3">
                <span className="h-px flex-1 bg-hairline" />
                <span className="text-[11.5px]">{comma(gap)} more</span>
                <span className="h-px flex-1 bg-hairline" />
              </li>
            )}
            {current.board.near.map((u) => (
              <BoardRow key={u.login} u={u} />
            ))}
          </ol>
        </div>
      )}
    </Panel>
  );
}

function BoardRow({ u, pinned }: { u: RankBoardRow; pinned?: boolean }) {
  const Row = pinned ? "div" : "li";
  return (
    <Row
      className={cn(
        "flex items-center gap-3 rounded-[8px] px-3 py-1.5",
        u.you && "bg-indigo-lift/10",
        pinned && "border border-indigo-lift/30 py-2.5",
      )}
    >
      <span
        className={cn(
          "figure w-14 shrink-0 text-right text-[12.5px] tabular-nums",
          u.rank <= 3 && !u.you ? "font-medium text-ink" : "text-ink-3",
          u.you && "font-medium text-indigo-lift",
        )}
      >
        {u.rank === 1 && !u.you ? <Crown className="ml-auto size-3.5 text-amber-500" aria-label="#1" /> : `#${comma(u.rank)}`}
      </span>
      {u.avatar_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={sizedAvatar(u.avatar_url, 24)} alt="" className="size-6 shrink-0 rounded-full bg-hairline" loading="lazy" />
      ) : (
        <span className="size-6 shrink-0 rounded-full bg-hairline" />
      )}
      <a
        href={`https://github.com/${u.login}`}
        target="_blank"
        rel="noreferrer"
        className="min-w-0 flex-1 truncate text-[13px] text-ink hover:underline"
      >
        {u.name || u.login}
        {u.name && u.name !== u.login && <span className="ml-1.5 text-ink-3">@{u.login}</span>}
        {u.you && <span className="ml-1.5 text-[11.5px] font-medium text-indigo-lift">You</span>}
      </a>
      <span className="figure shrink-0 text-[12.5px] text-ink-2 tabular-nums">{comma(u.followers)}</span>
    </Row>
  );
}

function RankChart({ history }: { history: Ranks["history"] }) {
  const data = useMemo(
    () =>
      history
        .filter((h) => h.world != null)
        .map((h) => ({ t: new Date(h.day).getTime(), day: h.day, world: h.world!, followers: h.followers })),
    [history],
  );
  return (
    <Panel>
      <PanelHeader title="World rank over time" description="Higher on the chart is a better place" />
      {data.length === 0 ? (
        <div className="mx-6 mb-6 flex h-56 items-center justify-center rounded-[8px] border border-dashed border-hairline-strong px-6">
          <p className="max-w-sm text-center text-[13px] leading-relaxed text-ink-3">
            Your world rank shows here after the next sync.
          </p>
        </div>
      ) : (
        <div className="h-64 px-3 pb-5">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid {...gridProps} />
              <XAxis
                dataKey="t"
                type="number"
                scale="time"
                // One day so far: a day either side, so the point sits in the middle.
                domain={([a, b]: readonly number[]) => (a === b ? [a - DAY, b + DAY] : [a, b])}
                ticks={data.length === 1 ? [data[0].t] : undefined}
                {...axisProps}
                tickFormatter={(t: number) => dayLabel(new Date(t).toISOString())}
                minTickGap={28}
              />
              <YAxis
                {...axisProps}
                reversed
                width={52}
                domain={([a, b]: readonly number[]) =>
                  a === b ? [Math.max(1, Math.floor(a * 0.95)), Math.ceil(b * 1.05)] : [a, b]
                }
                allowDecimals={false}
                tickFormatter={(v: number) => `#${compact(v)}`}
              />
              <RTooltip
                cursor={{ stroke: CHART_INK.axis, strokeDasharray: "3 3" }}
                content={({ active, payload }) => {
                  if (!active || !payload?.length) return null;
                  const p = payload[0].payload as (typeof data)[number];
                  return (
                    <TipBox
                      title={dayLabel(p.day)}
                      rows={[
                        { label: "World rank", value: `#${comma(p.world)}` },
                        ...(p.followers != null ? [{ label: "Followers", value: comma(p.followers) }] : []),
                      ]}
                    />
                  );
                }}
              />
              <Line
                type="monotone"
                dataKey="world"
                stroke={ACCENT}
                strokeWidth={2}
                dot={data.length < 8 ? { r: 3.5, fill: ACCENT, stroke: ACCENT } : false}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </Panel>
  );
}

function Move({ places, span }: { places: number; span: string }) {
  if (places === 0)
    return (
      <>
        <Minus className="size-3.5 text-ink-3" /> Same place as {span}
      </>
    );
  const up = places > 0;
  return (
    <>
      {up ? <ArrowUp className="size-3.5 text-positive" /> : <ArrowDown className="size-3.5 text-negative" />}
      {up ? "Up" : "Down"} {comma(Math.abs(places))} {Math.abs(places) === 1 ? "place" : "places"} since {span}
    </>
  );
}

/** What the figures say, in plain sentences. */
function Insights({ r }: { r: Ranks }) {
  const f = r.followers;
  const h = r.history;
  const last = h.at(-1);
  const items: { key: string; icon: ReactNode; text: ReactNode }[] = [];

  if (f && f.users) {
    const share = (1 - f.world / f.users) * 100;
    items.push({
      key: "share",
      icon: <Users className="size-3.5 text-indigo-lift" />,
      text: `More followers than ${share >= 99.9 ? share.toFixed(2) : share.toFixed(1)}% of GitHub accounts.`,
    });
  }
  for (const [days, span] of [
    [7, "last week"],
    [30, "a month ago"],
  ] as const) {
    const old = before(h, days);
    if (old?.world != null && last?.world != null) {
      const places = old.world - last.world;
      const gained = last.followers != null && old.followers != null ? last.followers - old.followers : null;
      items.push({
        key: `move-${days}`,
        icon: null,
        text: (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <Move places={places} span={span} />
            {gained ? <span className="text-ink-3">({gained > 0 ? "+" : "−"}{comma(Math.abs(gained))} followers)</span> : null}
          </span>
        ),
      });
    }
  }
  const ranked = h.filter((x) => x.world != null);
  if (ranked.length >= 2) {
    const best = ranked.reduce((a, b) => (b.world! < a.world! ? b : a));
    items.push({
      key: "best",
      icon: <Crown className="size-3.5 text-warning" />,
      text:
        best.day === last?.day
          ? `Your best world rank so far is today's: #${comma(best.world!)}.`
          : `Your best world rank was #${comma(best.world!)}, on ${dayLabel(best.day)}.`,
    });
  }
  if (f?.country?.users) {
    items.push({
      key: "country",
      icon: <MapPin className="size-3.5 text-indigo-lift" />,
      text: `${top(f.country.rank, f.country.users)} in ${f.country.name}, ahead of ${comma(Math.max(0, f.country.users - f.country.rank))} accounts there.`,
    });
  }
  if (r.account && r.account.newest_id) {
    const older = (1 - r.account.id / r.account.newest_id) * 100;
    items.push({
      key: "account",
      icon: <CalendarClock className="size-3.5 text-indigo-lift" />,
      text: `Your account is older than ${older >= 99 ? older.toFixed(1) : Math.round(older)}% of GitHub accounts.`,
    });
  }
  const repo = r.repos[0];
  if (repo) {
    items.push({
      key: "repo",
      icon: <Star className="size-3.5 text-warning" />,
      text: `${repo.name} ranks #${comma(repo.world)} of all public repositories${
        repo.language ? `, #${comma(repo.language.rank)} in ${repo.language.name}` : ""
      }.`,
    });
  }

  return (
    <Panel>
      <PanelHeader title="Insights" description="What your ranks say" />
      <ul className="space-y-3 px-6 pb-6 text-[13px] leading-relaxed text-ink-2">
        {items.map((i) => (
          <li key={i.key} className="flex items-start gap-2.5">
            {i.icon && <span className="mt-1 shrink-0">{i.icon}</span>}
            <span>{i.text}</span>
          </li>
        ))}
        {items.length < 3 && (
          <li className="text-ink-3">More insights appear as the days of ranks add up.</li>
        )}
      </ul>
    </Panel>
  );
}

const SHOWN_REPOS = 10;

function RepoRanks({ r }: { r: Ranks }) {
  const first = r.history.find((x) => Object.keys(x.repos ?? {}).length);
  const [all, setAll] = useState(false);
  const shown = all ? r.repos : r.repos.slice(0, SHOWN_REPOS);
  return (
    <Panel>
      <PanelHeader
        title="Repositories by stars"
        description={`Every public repository of yours with ${r.min_repo_stars}+ stars, against every public repository on GitHub`}
      />
      {r.repos.length === 0 ? (
        <p className="px-6 pb-6 text-[13px] text-ink-3">
          A repository shows here once it has {r.min_repo_stars} stars: below that, a place among hundreds of millions
          says little.
        </p>
      ) : (
        <>
        <ul className="divide-y divide-hairline border-t border-hairline">
          {shown.map((repo) => {
            const was = first?.repos?.[repo.name];
            const moved = was != null && first?.day !== r.history.at(-1)?.day ? was - repo.world : null;
            return (
              <li key={repo.name} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-6 py-3.5 text-[13px]">
                <span className="min-w-0 flex-1 truncate font-medium text-ink">{repo.name}</span>
                <span className="tnum flex items-center gap-1 text-ink-3">
                  <Star className="size-3.5" />
                  {comma(repo.stars)}
                </span>
                <span className="tnum w-32 text-ink">
                  #{comma(repo.world)} <span className="text-ink-3">overall</span>
                </span>
                <span className="tnum w-44 truncate text-ink">
                  {repo.language ? (
                    <>
                      #{comma(repo.language.rank)} <span className="text-ink-3">in {repo.language.name}</span>
                    </>
                  ) : (
                    <span className="text-ink-3">No language</span>
                  )}
                </span>
                {moved ? (
                  <span className={cn("tnum w-36 text-[12px] whitespace-nowrap", moved > 0 ? "text-positive" : "text-negative")}>
                    {moved > 0 ? "▲" : "▼"} {comma(Math.abs(moved))} since {dayLabel(first!.day)}
                  </span>
                ) : (
                  <span className="w-36" />
                )}
              </li>
            );
          })}
        </ul>
        {r.repos.length > SHOWN_REPOS && (
          <button
            type="button"
            onClick={() => setAll((v) => !v)}
            className="w-full border-t border-hairline px-6 py-3 text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-white/[0.03] hover:text-ink"
          >
            {all ? "Show fewer" : `Show all ${r.repos.length} repositories`}
          </button>
        )}
        </>
      )}
    </Panel>
  );
}
