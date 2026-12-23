"use client";

import { ArrowDown, ArrowUp, CalendarClock, Crown, GitFork, Globe2, MapPin, Minus, Star, TrendingUp, Users } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from "recharts";
import { axisProps, gridProps, TipBox } from "@/components/dashboard/charts";
import { Empty } from "@/components/ui/empty";
import { Panel, PanelHeader } from "@/components/ui/card";
import { Pagination } from "@/components/ui/data-table";
import { QueryGate } from "@/components/ui/error-state";
import { Tabs, TabsList, TabsTrigger, Tooltip } from "@/components/ui/overlays";
import { EmptyState, PageHeading, Skeleton } from "@/components/ui/primitives";
import { ACCENT, CHART_INK } from "@/lib/chart-palette";
import { comma, compact, dayLabel, formatDate, relativeTime, sizedAvatar } from "@/lib/format";
import { useRanks } from "@/lib/hooks";
import type { RankBoardRow, RankMetric, Ranks } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Where the account stands on GitHub: places by followers, most starred
 * repository and followers gained (world, country, state), its repositories by
 * stars and forks, how the places move day by day, and what that says. The leaderboards are one shared list, the same for
 * everyone; only the marked row and the places are the account's own.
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
            ? `Where you stand on GitHub · updated ${relativeTime(r.fetched_at)}. Country and state ranks use the location people add to their profile, so they're close, not exact.`
            : "Where you stand on GitHub"
        }
      />
      <QueryGate queries={[ranks]} what="your ranks">
        {ranks.isLoading || !r ? (
          <Loading />
        ) : !r.fetched_at ? (
          <EmptyState
            art="chart"
            title="Ranks arrive with the next sync"
            description="They're gathered once a day, during a sync: your place in the world, your country and your state, and your top repositories by stars."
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
      sub: [top(f.world, f.users), `${comma(f.count)} ${f.count === 1 ? "follower" : "followers"}`].filter(Boolean).join(" · "),
      hint: `Your place among ${comma(f.users)} GitHub accounts by followers.`,
    });
    for (const p of [f.country, f.region]) {
      if (p)
        tiles.push({
          icon: MapPin,
          label: `${p.name}, by followers`,
          value: `#${comma(p.rank)}`,
          sub: "By profile location",
          hint: `Among people whose GitHub profile places them in ${p.name}. Those who add no location can't be counted.`,
        });
    }
  }
  if (r.top)
    tiles.push({
      icon: Star,
      label: "World, by top repository",
      value: `#${comma(r.top.world)}`,
      sub: `${r.top.repo} · ${comma(r.top.count)} stars`,
      hint: `Your most starred repository against everyone else's, among ${comma(r.top.of)} developers with a repository of ${comma(r.min_top_stars)}+ stars.`,
    });
  if (r.gained && r.growth_days)
    tiles.push({
      icon: TrendingUp,
      label: "World, by growth",
      value: `#${comma(r.gained.world)}`,
      sub: `+${comma(r.gained.count)} followers in ${r.growth_days} days`,
      hint: `Followers gained between the last two weekly updates, among ${comma(r.gained.of)} developers who grew.`,
    });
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
      {!f?.country && f && r.list_ready && (
        <p className="-mt-3 text-[12.5px] text-ink-3">
          Add a location to your GitHub profile (for example &ldquo;Pune, India&rdquo;) to see your place in your
          country and state.
        </p>
      )}
      <Leaderboard r={r} />
      <Insights r={r} />
      {/* A line needs some days to say anything: until then the board does the talking. */}
      {r.history.filter((h) => h.world != null).length >= CHART_DAYS && <RankChart history={r.history} />}
      <RepoRanks r={r} />
      <p className="text-[12px] text-ink-3">
        Places matched with{" "}
        <a href="https://www.geonames.org" target="_blank" rel="noreferrer" className="hover:underline">
          GeoNames
        </a>{" "}
        (CC BY 4.0).
      </p>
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

const BOARD_PAGE = 10;

const METRICS: { key: RankMetric; label: string; title: string; unit: string }[] = [
  { key: "followers", label: "Followers", title: "followers", unit: "followers" },
  { key: "top", label: "Top repository", title: "most starred repository", unit: "stars on one repository" },
  { key: "gained", label: "Growth", title: "followers gained", unit: "new followers" },
];

const SCOPES = ["world", "country", "region"] as const;

/**
 * The top 100, by followers, most starred repository or followers gained, in the
 * world, your country or your state, ten a page. The lists are the same for everyone; your own place sits on
 * top: where you are in the list, or how far it is to get in.
 */
function Leaderboard({ r }: { r: Ranks }) {
  const [metric, setMetric] = useState<RankMetric>("followers");
  const [tab, setTab] = useState<(typeof SCOPES)[number]>("world");
  const [page, setPage] = useState(1);

  // A ranking opens once its own figures have been gathered.
  const metrics = METRICS.filter((m) => r.boards?.[m.key]);
  const boards = r.boards?.[metric];
  const names = { world: "World", country: r.followers?.country?.name, region: r.followers?.region?.name };
  const tabs = SCOPES.filter((k) => names[k] && boards?.[k]?.length);
  const scope = tabs.includes(tab) ? tab : tabs[0];
  const rows = scope ? boards?.[scope] : undefined;

  if (!rows)
    return (
      <Panel>
        <PanelHeader title="Leaderboard" />
        <Empty art="people" title="The leaderboard is on its way">
          It shows here after the next daily update.
        </Empty>
      </Panel>
    );

  const { unit, title } = METRICS.find((m) => m.key === metric)!;
  const own = r[metric];
  const rank = scope === "world" ? own?.world : own?.[scope]?.rank;
  const mine = rows.findIndex((u) => u.you);
  const last = rows.at(-1)!;
  const shown = rows.slice((page - 1) * BOARD_PAGE, page * BOARD_PAGE);
  const where = scope === "world" ? "" : ` in ${names[scope]}`;
  const about = {
    followers: `Developers with ${comma(r.min_followers)}+ followers${where}`,
    top: `Each developer's most starred repository${where}`,
    gained: `Followers gained in the last ${r.growth_days ?? 7} days${where}`,
  }[metric];

  return (
    <Panel className="overflow-hidden">
      <PanelHeader
        title={rows.length < 100 ? `Top by ${title}` : `Top 100 by ${title}`}
        description={
          <>
            {about}
            {r.list_at && (
              <span className="block">Compared with developers as of {formatDate(r.list_at)}. Updated weekly.</span>
            )}
          </>
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Tabs
              value={metric}
              onValueChange={(v) => {
                setMetric(v as RankMetric);
                setPage(1);
              }}
            >
              <TabsList>
                {metrics.map((m) => (
                  <TabsTrigger key={m.key} value={m.key}>
                    {m.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            {tabs.length > 1 && (
              <Tabs
                value={scope}
                onValueChange={(v) => {
                  setTab(v as (typeof SCOPES)[number]);
                  setPage(1);
                }}
              >
                <TabsList>
                  {tabs.map((k) => (
                    <TabsTrigger key={k} value={k}>
                      <span className="max-w-28 truncate">{names[k]}</span>
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            )}
          </div>
        }
      />

      {/* Your place, always on top */}
      <div className="mx-6 mb-4 flex items-center gap-4 rounded-[10px] border border-indigo-lift/25 bg-indigo-lift/[0.06] px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="text-[12px] text-ink-3">Your place</p>
          <p className="figure mt-0.5 text-[22px] leading-none font-medium text-ink">{rank != null ? `#${comma(rank)}` : "Not ranked"}</p>
        </div>
        <p className="min-w-0 flex-[2] text-right text-[12.5px] leading-snug text-ink-2">
          {mine >= 0 ? (
            <>
              {own ? `On this list with ${comma(own.count)} ${unit}. ` : "On this list. "}
              <button
                type="button"
                onClick={() => setPage(Math.floor(mine / BOARD_PAGE) + 1)}
                className="font-medium text-indigo-lift hover:underline"
              >
                Show me
              </button>
            </>
          ) : own ? (
            <>
              <span className="figure font-medium text-ink">{comma(Math.max(1, last.value - own.count + 1))}</span> more{" "}
              {unit} to enter this list
            </>
          ) : metric === "top" ? (
            `Ranked from ${comma(r.min_top_stars)} stars on one repository`
          ) : (
            `Ranked from ${comma(r.min_followers)} followers, when you gain some`
          )}
        </p>
      </div>

      <ol className="border-t border-hairline">
        {shown.map((u) => (
          <BoardRow key={u.login} u={u} lead={rows[0].value} />
        ))}
      </ol>
      <Pagination page={page} perPage={BOARD_PAGE} label="Leaderboard pages" total={rows.length} onPage={setPage} />
    </Panel>
  );
}

function BoardRow({ u, lead }: { u: RankBoardRow; lead: number }) {
  return (
    <li
      className={cn(
        "flex items-center gap-3 border-b border-hairline px-6 py-2 last:border-b-0",
        u.you && "bg-indigo-lift/[0.07]",
      )}
    >
      <span
        className={cn(
          "figure w-9 shrink-0 text-[13px] tabular-nums",
          u.you ? "font-medium text-indigo-lift" : u.rank <= 3 ? "font-medium text-ink" : "text-ink-3",
        )}
      >
        {u.rank}
      </span>
      {u.avatar_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={sizedAvatar(u.avatar_url, 24)}
          alt=""
          width={24}
          height={24}
          loading="lazy"
          decoding="async"
          className="size-6 shrink-0 rounded-full bg-hairline"
        />
      ) : (
        <span className="size-6 shrink-0 rounded-full bg-hairline" />
      )}
      <a
        href={`https://github.com/${u.login}`}
        target="_blank"
        rel="noreferrer"
        className="group min-w-0 flex-1 truncate text-[13px]"
      >
        <span className="text-ink group-hover:underline">{u.name || u.login}</span>
        {u.repo ? (
          <span className="ml-1.5 text-ink-3">{u.repo}</span>
        ) : u.name && u.name !== u.login && <span className="ml-1.5 hidden text-ink-3 sm:inline">@{u.login}</span>}
        {u.you && (
          <span className="ml-2 rounded-full bg-indigo-lift/15 px-1.5 py-px text-[11px] font-medium text-indigo-lift">
            You
          </span>
        )}
      </a>
      {/* Against the #1 account: how steep the table is at a glance */}
      <span className="hidden h-1 w-24 shrink-0 overflow-hidden rounded-full bg-hairline sm:block lg:w-48">
        <span
          className={cn("block h-full rounded-full", u.you ? "bg-indigo-lift" : "bg-ink-3/50")}
          style={{ width: `${Math.max(2, (u.value / lead) * 100)}%` }}
        />
      </span>
      <span className="figure w-20 shrink-0 text-right text-[13px] text-ink-2 tabular-nums">{comma(u.value)}</span>
    </li>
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
        <Empty title="Your rank line starts soon">Your world rank shows here after the next sync.</Empty>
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
      // Rounded down: 99.997% must read 99.99%, never 100%.
      text: `More followers than ${share >= 99.9 ? (Math.floor(share * 100) / 100).toFixed(2) : (Math.floor(share * 10) / 10).toFixed(1)}% of GitHub accounts.`,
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
  if (r.top) {
    const best = r.top.region ?? r.top.country;
    items.push({
      key: "top",
      icon: <MapPin className="size-3.5 text-indigo-lift" />,
      text: best
        ? `${r.top.repo} puts you #${comma(best.rank)} in ${best.name} by most starred repository.`
        : `${r.top.repo} puts you #${comma(r.top.world)} in the world by most starred repository.`,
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

  const [page, setPage] = useState(1);
  const shown = items.slice((page - 1) * INSIGHTS_PAGE, page * INSIGHTS_PAGE);
  // Up to four in one row; more in rows of three.
  const cols = items.length <= 4 ? Math.max(items.length, 1) : 3;

  return (
    <Panel className="overflow-hidden">
      <PanelHeader
        title="Insights"
        description={
          items.length < 3 ? "What your ranks say. More appear as the days of ranks add up." : "What your ranks say"
        }
      />
      <ul
        className={cn(
          "grid gap-px border-t border-hairline bg-hairline sm:grid-cols-2",
          ["lg:grid-cols-1", "lg:grid-cols-2", "lg:grid-cols-3", "lg:grid-cols-4"][cols - 1],
        )}
      >
        {shown.map((i) => (
          <li key={i.key} className="flex items-start gap-2.5 bg-surface px-6 py-4 text-[13px] leading-relaxed text-ink-2">
            {i.icon && <span className="mt-1 shrink-0">{i.icon}</span>}
            <span>{i.text}</span>
          </li>
        ))}
        {/* Fill the last row so the grid has no gaps */}
        {Array.from({ length: (cols - (shown.length % cols)) % cols }, (_, k) => (
          <li key={`pad-${k}`} aria-hidden className="hidden bg-surface lg:block" />
        ))}
      </ul>
      {items.length > INSIGHTS_PAGE && (
        <Pagination page={page} perPage={INSIGHTS_PAGE} label="Insights pages" total={items.length} onPage={setPage} />
      )}
    </Panel>
  );
}

const INSIGHTS_PAGE = 6;

const REPOS_PAGE = 10;

function RepoRanks({ r }: { r: Ranks }) {
  const first = r.history.find((x) => Object.keys(x.repos ?? {}).length);
  const [page, setPage] = useState(1);
  const shown = r.repos.slice((page - 1) * REPOS_PAGE, page * REPOS_PAGE);
  return (
    <Panel className="overflow-hidden">
      <PanelHeader
        title="Repositories by stars and forks"
        description={`Every public repository of yours with ${r.min_repo_stars}+ stars, against every public repository on GitHub`}
      />
      {r.repos.length === 0 ? (
        <Empty art="stars" title={`Ranked from ${r.min_repo_stars} stars`}>
          A repository shows here once it has that many. Below it, a place among hundreds of millions says little.
        </Empty>
      ) : (
        <>
        <ul className="divide-y divide-hairline border-t border-hairline">
          {shown.map((repo) => {
            const was = first?.repos?.[repo.name];
            const moved = was != null && first?.day !== r.history.at(-1)?.day ? was - repo.world : null;
            return (
              <li key={repo.name} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-6 py-3.5 text-[13px]">
                <span className="min-w-0 basis-full truncate font-medium text-ink sm:basis-0 sm:flex-1">{repo.name}</span>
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
                <span className="tnum flex w-40 items-center gap-1 text-ink">
                  {repo.by_forks != null && (
                    <>
                      <GitFork className="size-3.5 text-ink-3" />#{comma(repo.by_forks)}{" "}
                      <span className="text-ink-3">by forks</span>
                    </>
                  )}
                </span>
                {moved ? (
                  <span className={cn("tnum w-36 text-[12px] whitespace-nowrap", moved > 0 ? "text-positive" : "text-negative")}>
                    {moved > 0 ? "▲" : "▼"} {comma(Math.abs(moved))} since {dayLabel(first!.day)}
                  </span>
                ) : (
                  <span className="hidden w-36 sm:block" />
                )}
              </li>
            );
          })}
        </ul>
        {r.repos.length > REPOS_PAGE && (
          <Pagination page={page} perPage={REPOS_PAGE} label="Repository pages" total={r.repos.length} onPage={setPage} />
        )}
        </>
      )}
    </Panel>
  );
}
