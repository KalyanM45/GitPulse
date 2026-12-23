"use client";

/**
 * One repository over a chosen range: headline figures, what stood out, traffic
 * day by day, stars, commit activity, open work and where visitors come from.
 *
 * Every figure comes from stored sync data. Days that were not recorded stay gaps,
 * and comparisons with the previous period only show when both are well recorded.
 */

import {
  ArrowLeft,
  ExternalLink,
  Eye,
  Globe,
  Lightbulb,
  Download,
  GitCommit,
  GitPullRequest,
  CircleDot,
  Star,
  Trophy,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";

import { AttentionRow } from "@/components/dashboard/health";
import {
  Delta,
  RailList,
  RangeTabs,
  StatStrip,
  bucketTitle,
  rangeName,
  signed,
} from "@/components/dashboard/insights";
import { KpiGrid, type Kpi } from "@/components/dashboard/kpi";
import { StargazerPanels } from "@/components/repos/stargazers";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Panel, PanelHeader } from "@/components/ui/card";
import { usePaged } from "@/components/ui/data-table";
import { QueryGate } from "@/components/ui/error-state";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { Badge, EmptyState, Skeleton } from "@/components/ui/primitives";
import { bytes, comma, dayLabel, durationLabel, formatDate, languageColor, relativeTime } from "@/lib/format";
import { useRepoAnalytics } from "@/lib/hooks";
import { useBasePath } from "@/lib/paths";
import type { InsightRange, RepoAnalytics } from "@/lib/types";
import { cn } from "@/lib/utils";

const chartLoading = (h: string) =>
  function Loading() {
    return <Skeleton className={cn("mx-6 mb-6", h)} />;
  };
// Fetch the chart code as the page opens, alongside the data: left to the
// dynamic() calls below it would only start once the data had arrived.
if (typeof window !== "undefined") void import("@/components/dashboard/trend-charts");

const TrafficChart = dynamic(() => import("@/components/dashboard/trend-charts").then((m) => m.TrafficChart), {
  ssr: false,
  loading: chartLoading("h-80"),
});
const WeekdayBars = dynamic(() => import("@/components/dashboard/trend-charts").then((m) => m.WeekdayBars), {
  ssr: false,
  loading: () => <Skeleton className="h-56" />,
});
const CommitWeekBars = dynamic(() => import("@/components/dashboard/trend-charts").then((m) => m.CommitWeekBars), {
  ssr: false,
  loading: chartLoading("h-60"),
});
const StarHistory = dynamic(() => import("@/components/dashboard/charts").then((m) => m.StarHistory), {
  ssr: false,
  loading: () => <Skeleton className="h-48 w-full" />,
});

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const plural = (n: number, one: string, many = `${one}s`) => `${comma(n)} ${n === 1 ? one : many}`;
const pct = (share: number) => `${Math.round(share * 100)}%`;

export function RepoPage({ name }: { name: string }) {
  const [days, setDays] = useState<InsightRange>(30);
  const q = useRepoAnalytics(name, days);
  const base = useBasePath();
  const d = q.data;
  const loading = !d;
  // The range on screen can lag the tabs while the next one loads.
  const fetchingRange = q.isFetching && d?.range.days !== days;

  // A private repository has no public audience: only collaborators can view it and
  // nobody new can star it, so its page leads with the work. Anything recorded while
  // it was public (views, stars, referrers) still shows; only empty panels hide.
  const isPrivate = !!d?.repo.is_private;
  const hasViews = !!d && d.traffic.views > 0;
  const hasStars = !!d && (d.repo.stars > 0 || d.star_history.some((p) => p.stars > 0));
  const hasSources = !!d && (d.repo.referrers.length > 0 || d.repo.popular_paths.length > 0);

  const notFound = q.isError && (q.error as { status?: number } | null)?.status === 404;
  if (notFound) {
    return (
      <div className="space-y-8">
        <BackLink href={`${base}/repositories`} />
        <Panel>
          <EmptyState
            art="search"
            title="Repository not found"
            description={`There is no repository called ${name} in your account. It may have been renamed or deleted on GitHub.`}
          />
        </Panel>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <Header data={d} name={name} base={base} days={days} onDays={setDays} />
      <QueryGate queries={[q]} what="this repository">
        <div className={cn("space-y-6 transition-opacity", fetchingRange && "opacity-60")}>
          <KpiGrid fourUp kpis={isPrivate ? privateKpis(d!) : kpis(d)} loading={loading} />
          <HighlightsPanel data={d} />
          {isPrivate ? (
            <>
              <CommitsPanel data={d} />
              <TrafficPanel data={d} clonesOnly={!hasViews} />
              {(hasStars || hasViews) && (
                <div className={cn("grid gap-6", hasStars && hasViews && "xl:grid-cols-2")}>
                  {hasStars && <StarsPanel data={d} />}
                  {hasViews && <WeekdayPanel data={d} />}
                </div>
              )}
            </>
          ) : (
            <>
              <TrafficPanel data={d} />
              <div className="grid gap-6 xl:grid-cols-2">
                <StarsPanel data={d} />
                <WeekdayPanel data={d} />
              </div>
              {hasStars && <StargazerPanels name={name} />}
              <CommitsPanel data={d} />
            </>
          )}
          <div className="grid gap-6 xl:grid-cols-2">
            <OpenWorkPanel data={d} />
            <WaitingPanel data={d} />
          </div>
          {(!isPrivate || hasSources) && <div className="grid gap-6 xl:grid-cols-2">
            <Panel className="flex flex-col">
              <PanelHeader title="Referrers" description="Sites that sent visitors in the last 14 days" />
              <RailList
                loading={loading}
                first="Source"
                empty="No referrers right now"
                rows={d?.repo.referrers.map((r) => ({ key: r.referrer, title: r.referrer, count: r.count, uniques: r.uniques }))}
              />
            </Panel>
            <Panel className="flex flex-col">
              <PanelHeader title="Popular pages" description="The most viewed pages in the last 14 days" />
              <RailList
                loading={loading}
                first="Page"
                empty="No page views right now"
                rows={d?.repo.popular_paths.map((p) => ({
                  key: p.path,
                  title: pageTitle(p.path, d.repo.full_name),
                  meta: p.title,
                  count: p.count,
                  uniques: p.uniques,
                }))}
              />
            </Panel>
          </div>}
          {/* A repository with no code (only docs or links) has no languages to show. */}
          {d && !Object.keys(d.repo.languages).length ? (
            <FactsPanel data={d} />
          ) : (
            <div className="grid gap-6 xl:grid-cols-2">
              <LanguagesPanel data={d} />
              <FactsPanel data={d} />
            </div>
          )}
        </div>
      </QueryGate>
    </div>
  );
}

/* ── Header ────────────────────────────────────────────────────────────────── */

function BackLink({ href }: { href: string }) {
  return (
    <Link href={href} className="inline-flex items-center gap-1.5 text-[13px] text-ink-3 transition-colors hover:text-ink">
      <ArrowLeft className="size-3.5" />
      Repositories
    </Link>
  );
}

function Header({
  data,
  name,
  base,
  days,
  onDays,
}: {
  data: RepoAnalytics | undefined;
  name: string;
  base: string;
  days: InsightRange;
  onDays: (v: InsightRange) => void;
}) {
  const r = data?.repo;
  return (
    <div className="space-y-4">
      <BackLink href={`${base}/repositories`} />
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-3xl font-semibold tracking-[-0.02em] break-all text-ink">{name}</h1>
            {r?.is_private && <Badge tone="warning">Private</Badge>}
            {r?.is_fork && <Badge tone="neutral">Fork</Badge>}
            {r?.is_archived && <Badge tone="neutral">Archived</Badge>}
          </div>
          {r ? (
            <p className="max-w-2xl text-[15px] leading-relaxed text-ink-3">{r.description || "No description"}</p>
          ) : (
            <Skeleton className="h-5 w-80" />
          )}
          {r && r.topics.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {r.topics.slice(0, 8).map((t) => (
                <Badge key={t} tone="brand">
                  {t}
                </Badge>
              ))}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {r?.homepage && (
            <Button asChild variant="ghost" size="sm">
              <a href={r.homepage} target="_blank" rel="noopener noreferrer">
                <Globe className="size-3.5" />
                Website
              </a>
            </Button>
          )}
          {r && (
            <Button asChild variant="secondary" size="sm">
              <a href={r.html_url} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="size-3.5" />
                Open on GitHub
              </a>
            </Button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline pb-4">
        <p className="text-[13px] text-ink-3">
          {data
            ? `${rangeName(data.range.days).replace(/^./, (c) => c.toUpperCase())} · ${dayLabel(data.range.start)} to ${dayLabel(data.range.end)}`
            : "Loading…"}
        </p>
        <RangeTabs value={days} onChange={onDays} />
      </div>
    </div>
  );
}

/* ── Headline figures ──────────────────────────────────────────────────────── */

function kpis(d: RepoAnalytics | undefined): Kpi[] {
  const t = d?.traffic;
  const s = d?.standing;
  return [
    {
      label: "Views",
      value: t?.views,
      icon: Eye,
      sub: t ? plural(t.views_uniques, "unique visitor") : undefined,
    },
    {
      label: "Clones",
      value: t?.clones,
      icon: Download,
      sub: t ? plural(t.clones_uniques, "unique cloner") : undefined,
    },
    {
      label: "Stars",
      value: d?.repo.stars,
      icon: Star,
      sub: d ? `${signed(d.stars.gained)} ${rangeName(d.range.days)}` : undefined,
      tone: d && d.stars.gained > 0 ? "positive" : "brand",
    },
    {
      label: "Rank by views",
      value: s?.rank ?? undefined,
      icon: Trophy,
      hint: "Where this repository places among yours by views in this range",
      sub: s
        ? s.rank
          ? `of ${comma(s.repos_viewed)} viewed · ${pct(s.share ?? 0)} of all views`
          : "No views in this range"
        : undefined,
    },
  ];
}

function privateKpis(d: RepoAnalytics): Kpi[] {
  const r = d.repo;
  const t = d.traffic;
  return [
    {
      label: "Commits",
      value: r.commits_last_year,
      icon: GitCommit,
      sub: r.pushed_at ? `in the last year · last push ${relativeTime(r.pushed_at)}` : "in the last year",
    },
    {
      label: "Clones",
      value: t.clones,
      icon: Download,
      hint: "Only people with access can clone a private repository, so this counts your own machines, collaborators and CI runs",
      sub: `${comma(t.clones_uniques)} unique cloners ${rangeName(d.range.days)}`,
    },
    t.views > 0
      ? { label: "Views", value: t.views, icon: Eye, hint: "Only people with access can view a private repository", sub: plural(t.views_uniques, "unique visitor") }
      : { label: "Open issues", value: r.open_issues_only ?? 0, icon: CircleDot, sub: "As of the last sync" },
    r.stars > 0
      ? { label: "Stars", value: r.stars, icon: Star, sub: "Kept from when it was public" }
      : { label: "Open pull requests", value: r.open_prs ?? 0, icon: GitPullRequest, sub: "As of the last sync" },
  ];
}

/* ── What stood out ────────────────────────────────────────────────────────── */

function highlights(d: RepoAnalytics): string[] {
  const out: string[] = [];
  const t = d.traffic;
  const r = d.repo;
  const before = d.range.days ? ` in the ${d.range.days} days before` : "";

  if (t.recorded_days > 0) {
    if (t.views_change != null) {
      const p = Math.round(Math.abs(t.views_change) * 100);
      out.push(
        `Views are ${t.views_change >= 0 ? "up" : "down"} ${p}%: ${comma(t.views)}, against ${comma(t.previous_views ?? 0)}${before}.`,
      );
    }
    const peak = t.days.reduce<(typeof t.days)[number] | null>(
      (b, x) => (x.views !== null && (b === null || x.views > (b.views ?? 0)) ? x : b),
      null,
    );
    if (peak?.views) out.push(`The busiest day was ${dayLabel(peak.date)}, with ${plural(peak.views, "view")}.`);
    const wd = d.weekday_views;
    if (wd.busiest != null && t.recorded_days >= 14) {
      out.push(`Visitors come most on ${WEEKDAY_NAMES[wd.busiest]}s, about ${comma(Math.round(wd.avg[wd.busiest]))} views a day.`);
    }
    if (t.views_uniques > 0 && t.clones_uniques > 0) {
      out.push(`${plural(t.clones_uniques, "person", "people")} cloned it, from ${comma(t.views_uniques)} unique visitors.`);
    }
  }
  if (d.standing.rank) {
    out.push(
      d.standing.rank === 1
        ? `Your most viewed repository ${rangeName(d.range.days)}, with ${pct(d.standing.share ?? 0)} of all your views.`
        : `Number ${d.standing.rank} of ${d.standing.repos_viewed} repositories by views, with ${pct(d.standing.share ?? 0)} of all your views.`,
    );
  }
  if (d.stars.gained > 0) out.push(`It picked up ${plural(d.stars.gained, "star")} ${rangeName(d.range.days)}.`);
  const ref = r.referrers[0];
  if (ref) out.push(`${ref.referrer} sent the most visitors in the last 14 days (${plural(ref.count, "view")}).`);
  if (r.commits_last_year > 0) out.push(`${plural(r.commits_last_year, "commit")} in the last year; the last push was ${relativeTime(r.pushed_at)}.`);
  else if (r.pushed_at) out.push(`No commits in the last year; the last push was ${relativeTime(r.pushed_at)}.`);
  return out;
}

function HighlightsPanel({ data }: { data: RepoAnalytics | undefined }) {
  const lines = useMemo(() => (data ? highlights(data) : []), [data]);
  return (
    <Panel>
      <PanelHeader title="Highlights" description={data ? `What stood out ${rangeName(data.range.days)}` : "What stood out"} />
      {!data ? (
        <div className="space-y-3 px-6 pb-6">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-5 w-3/4" />
          ))}
        </div>
      ) : !lines.length ? (
        <Empty compact art="stars" title="Nothing to report yet">Highlights fill in as syncs record data.</Empty>
      ) : (
        <ul className="grid gap-x-8 gap-y-3 px-6 pb-6 md:grid-cols-2">
          {lines.map((l) => (
            <li key={l} className="flex min-w-0 items-start gap-2.5 text-[13.5px] leading-relaxed [overflow-wrap:anywhere] text-ink-2">
              <Lightbulb className="mt-1 size-3.5 shrink-0 text-indigo-lift" aria-hidden />
              <span>{l}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/* ── Traffic ───────────────────────────────────────────────────────────────── */

function TrafficPanel({ data, clonesOnly = false }: { data: RepoAnalytics | undefined; clonesOnly?: boolean }) {
  const [picked, setMetric] = useState<"views" | "clones">("views");
  const metric = clonesOnly ? "clones" : picked;
  const t = data?.traffic;
  const days = data?.range.days ?? 30;

  const summary = useMemo(() => {
    if (!t) return null;
    const recorded = t.days.filter((x) => x[metric] !== null);
    const peak = recorded.reduce<(typeof recorded)[number] | null>(
      (best, x) => (best === null || (x[metric] ?? 0) > (best[metric] ?? 0) ? x : best),
      null,
    );
    return { peak, avg: recorded.length ? Math.round(t[metric] / recorded.length) : 0 };
  }, [t, metric]);

  const change = t ? (metric === "views" ? t.views_change : t.clones_change) : null;
  const prev = t ? (metric === "views" ? t.previous_views : t.previous_clones) : null;

  return (
    <Panel>
      <PanelHeader
        title={clonesOnly ? "Clones" : "Traffic"}
        description={
          clonesOnly
            ? `${bucketTitle(data?.range.bucket_days ?? 1)} clones ${rangeName(days)}, by people and machines with access`
            : `${bucketTitle(data?.range.bucket_days ?? 1)} ${metric} ${rangeName(days)}`
        }
        action={
          !clonesOnly && <Tabs value={metric} onValueChange={(v) => setMetric(v as "views" | "clones")}>
            <TabsList>
              <TabsTrigger value="views">Views</TabsTrigger>
              <TabsTrigger value="clones">Clones</TabsTrigger>
            </TabsList>
          </Tabs>
        }
      />
      <StatStrip
        loading={!t}
        items={[
          {
            label: `Total ${metric}`,
            value: t ? comma(t[metric]) : "—",
            extra: <Delta change={change} label={`${comma(prev ?? 0)} ${metric} in the ${days} days before`} />,
          },
          {
            label: metric === "views" ? "Unique visitors" : "Unique cloners",
            value: t ? comma(metric === "views" ? t.views_uniques : t.clones_uniques) : "—",
          },
          { label: "Daily average", value: summary ? comma(summary.avg) : "—" },
          {
            label: "Busiest day",
            value: summary?.peak ? comma(summary.peak[metric] ?? 0) : "—",
            sub: summary?.peak ? dayLabel(summary.peak.date) : undefined,
          },
        ]}
      />
      {!t ? (
        <Skeleton className="mx-6 mb-6 h-80" />
      ) : t.recorded_days === 0 ? (
        <Empty title="No traffic in this range yet">Each sync saves the last 14 days GitHub keeps.</Empty>
      ) : t.recorded_days === 1 ? (
        // One point is a lone dot, not a chart: the figures above already say it.
        <Empty title="One day recorded so far">The chart starts with the second day.</Empty>
      ) : (
        <div className="border-t border-hairline pt-5">
          <TrafficChart traffic={t} metric={metric} bucketDays={data?.range.bucket_days ?? 1} />
        </div>
      )}
    </Panel>
  );
}

/* ── Stars and weekday pattern ─────────────────────────────────────────────── */

function StarsPanel({ data }: { data: RepoAnalytics | undefined }) {
  const first = data?.star_history[0];
  if (data && !data.repo.stars && !data.star_history.some((p) => p.stars > 0))
    return (
      <Panel className="flex flex-col">
        <PanelHeader title="Star history" description="Stars over the life of the repository" />
        <Empty art="stars" title="Waiting for its first star">The chart, and who starred it, appear with the first one.</Empty>
      </Panel>
    );
  return (
    <Panel>
      <PanelHeader
        title="Star history"
        description={first ? `Since ${formatDate(first.captured_at)}` : "Stars over the life of the repository"}
        action={data && <Badge tone={data.stars.gained > 0 ? "positive" : "neutral"}>{signed(data.stars.gained)} {rangeName(data.range.days)}</Badge>}
      />
      <div className="px-6 pb-6">
        <StarHistory points={data?.star_history} loading={!data} />
      </div>
    </Panel>
  );
}

function WeekdayPanel({ data }: { data: RepoAnalytics | undefined }) {
  const wd = data?.weekday_views;
  const any = !!wd && wd.avg.some((v) => v > 0);
  return (
    <Panel>
      <PanelHeader
        title="Views by weekday"
        description={
          wd?.busiest != null ? `Average views a day ${rangeName(data!.range.days)}; ${WEEKDAY_NAMES[wd.busiest]} is busiest` : "Average views a day"
        }
      />
      <div className="px-6 pb-6">
        {!data ? (
          <Skeleton className="h-56" />
        ) : !any ? (
          <Empty className="mx-0 mb-0" title="No views in this range yet">The busiest day of the week shows once people visit.</Empty>
        ) : (
          <WeekdayBars avg={wd!.avg} busiest={wd!.busiest} />
        )}
      </div>
    </Panel>
  );
}

/* ── Commit activity ───────────────────────────────────────────────────────── */

function CommitsPanel({ data }: { data: RepoAnalytics | undefined }) {
  const r = data?.repo;
  const weeks = r?.commit_weeks ?? [];
  const busiest = weeks.reduce<(typeof weeks)[number] | null>((b, w) => (b === null || w.total > b.total ? w : b), null);
  const active = weeks.filter((w) => w.total > 0).length;
  return (
    <Panel>
      <PanelHeader title="Commit activity" description="Commits per week on the default branch over the last year" />
      <StatStrip
        loading={!r}
        items={[
          { label: "All commits", value: r ? comma(r.commits_total) : "—" },
          { label: "Last 52 weeks", value: r ? comma(r.commits_last_year) : "—" },
          {
            label: "Active weeks",
            value: weeks.length ? `${active} of ${weeks.length}` : "—",
          },
          {
            label: "Last push",
            value: r?.pushed_at ? relativeTime(r.pushed_at) : "—",
            sub: r?.pushed_at ? formatDate(r.pushed_at) : undefined,
          },
        ]}
      />
      {!r ? (
        <Skeleton className="mx-6 mb-6 h-60" />
      ) : !weeks.length ? (
        <Empty compact art="clock" title="Weekly commits are on their way">They fill in after the next sync.</Empty>
      ) : (
        <div className="border-t border-hairline pt-5 pb-2">
          <CommitWeekBars weeks={weeks} />
          {busiest && busiest.total > 0 && (
            <p className="px-6 pt-2 pb-4 text-[12px] text-ink-3">
              Busiest week: {dayLabel(busiest.week)}, with {plural(busiest.total, "commit")}.
            </p>
          )}
        </div>
      )}
    </Panel>
  );
}

/* ── Open work ─────────────────────────────────────────────────────────────── */

function FactRow({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: string; tone?: "warning" }) {
  return (
    <div className="flex items-center justify-between gap-3 px-6 py-3">
      <dt className="text-[13px] text-ink-3">{label}</dt>
      <dd className={cn("text-right text-[13px] font-medium tnum", tone === "warning" ? "text-warning" : "text-ink")}>
        {value}
        {hint && <span className="ml-1.5 font-normal text-ink-3">{hint}</span>}
      </dd>
    </div>
  );
}

function OpenWorkPanel({ data }: { data: RepoAnalytics | undefined }) {
  const r = data?.repo;
  return (
    <Panel>
      <PanelHeader title="Issues, pull requests and releases" description="As of the last sync" />
      {!r ? (
        <div className="space-y-2 px-6 pb-6">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-8" />
          ))}
        </div>
      ) : !r.health_synced_at ? (
        <Empty art="clock" title="Almost there">These figures fill in after the next sync.</Empty>
      ) : (
        <dl className="divide-y divide-hairline border-t border-hairline">
          <FactRow label="Open issues" value={comma(r.open_issues_only ?? 0)} />
          <FactRow
            label="Open pull requests"
            value={comma(r.open_prs ?? 0)}
            hint={r.bot_prs_open ? `${comma(r.bot_prs_open)} from bots` : undefined}
          />
          <FactRow label="Typical time to close an issue" value={durationLabel(r.median_issue_close_hours)} />
          <FactRow label="Typical time to merge a pull request" value={durationLabel(r.median_pr_merge_hours)} />
          <FactRow
            label="Latest release"
            value={
              r.latest_release ? (
                <a href={r.latest_release.url} target="_blank" rel="noreferrer" className="hover:text-indigo-lift">
                  {r.latest_release.tag}
                </a>
              ) : (
                "None"
              )
            }
            hint={r.latest_release?.published_at ? relativeTime(r.latest_release.published_at) : undefined}
          />
          {!!r.releases_count && (
            <FactRow label="Release downloads" value={comma(r.release_downloads ?? 0)} hint={`across ${plural(r.releases_count, "release")}`} />
          )}
        </dl>
      )}
    </Panel>
  );
}

function WaitingPanel({ data }: { data: RepoAnalytics | undefined }) {
  const items = data?.waiting ?? [];
  const { shown, pager } = usePaged(items, 5, undefined, { label: "Needs your reply pages", className: "mt-auto" });
  return (
    <Panel className="flex flex-col">
      <PanelHeader
        title="Needs your reply"
        description="Issues and pull requests others opened, where you haven't had the last word"
        action={items.length > 0 ? <Badge tone="warning">{comma(items.length)} waiting</Badge> : undefined}
      />
      {!data ? (
        <div className="space-y-2 px-6 pb-6">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-14" />
          ))}
        </div>
      ) : !items.length ? (
        <Empty art="clear" title="You're all caught up">Nobody is waiting on you here.</Empty>
      ) : (
        <ul className="divide-y divide-hairline border-t border-hairline">
          {shown.map((it) => (
            <AttentionRow key={`${it.kind}#${it.number}`} item={it} />
          ))}
        </ul>
      )}
      {pager}
    </Panel>
  );
}

/* ── Languages and facts ───────────────────────────────────────────────────── */

function LanguagesPanel({ data }: { data: RepoAnalytics | undefined }) {
  const langs = useMemo(() => {
    const all = Object.entries(data?.repo.languages ?? {}).sort((a, b) => b[1] - a[1]);
    const top = all.slice(0, 6);
    const rest = all.slice(6).reduce((s, [, v]) => s + v, 0);
    return rest > 0 ? [...top, ["Other", rest] as [string, number]] : top;
  }, [data]);
  const total = langs.reduce((s, [, v]) => s + v, 0);
  return (
    <Panel>
      <PanelHeader title="Languages" description="Share of code by size" />
      {!data ? (
        <Skeleton className="mx-6 mb-6 h-40" />
      ) : !langs.length ? (
        <Empty art="list" title="No languages found">GitHub found no code in this repository.</Empty>
      ) : (
        <div className="px-6 pb-6">
          {/* 2px gaps so segments never touch. */}
          <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full">
            {langs.map(([n, v]) => (
              <span key={n} style={{ width: `${(v / total) * 100}%`, background: n === "Other" ? "#5b6472" : languageColor(n) }} />
            ))}
          </div>
          <ul className="mt-4 space-y-2">
            {langs.map(([n, v]) => (
              <li key={n} className="flex items-center gap-2.5 text-[13px]">
                <span className="size-2.5 rounded-full" style={{ background: n === "Other" ? "#5b6472" : languageColor(n) }} aria-hidden />
                <span className="text-ink-2">{n}</span>
                <span className="ml-auto text-ink-3 tnum">
                  {((v / total) * 100).toFixed(1)}% · {bytes(v)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

function FactsPanel({ data }: { data: RepoAnalytics | undefined }) {
  const r = data?.repo;
  return (
    <Panel>
      <PanelHeader title="About" description={data?.last_sync ? `Last synced ${relativeTime(data.last_sync)}` : "Repository details"} />
      {!r ? (
        <Skeleton className="mx-6 mb-6 h-40" />
      ) : (
        <dl className="divide-y divide-hairline border-t border-hairline">
          <FactRow label="Created" value={formatDate(r.created_at)} hint={relativeTime(r.created_at)} />
          <FactRow
            label="Forks"
            value={comma(r.forks)}
            hint={
              r.active_forks_count
                ? `${r.active_forks_count >= 30 ? "30 or more" : comma(r.active_forks_count)} worked on since`
                : undefined
            }
          />
          {r.active_forks?.[0] && (
            <FactRow
              label="Latest fork worked on"
              value={
                <a href={r.active_forks[0].url} target="_blank" rel="noreferrer" className="break-all hover:text-indigo-lift">
                  {r.active_forks[0].full_name}
                </a>
              }
              hint={relativeTime(r.active_forks[0].pushed_at)}
            />
          )}
          <FactRow label="Watchers" value={comma(r.watchers)} />
          <FactRow label="Branches" value={comma(r.branches)} />
          <FactRow label="Size" value={bytes(r.size * 1024)} />
          <FactRow label="License" value={r.license || "None"} tone={!r.license && !r.is_private ? "warning" : undefined} />
        </dl>
      )}
    </Panel>
  );
}

/** "/owner/repo/blob/main/README.md" → "README.md"; the repository root → "Repository home". */
function pageTitle(path: string, fullName: string) {
  const rest = path.replace(new RegExp(`^/${fullName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i"), "");
  if (!rest || rest === "/") return "Repository home";
  const page = rest.replace(/^\/(blob|tree)\/[^/]+\//, "/").replace(/^\//, "");
  return page.charAt(0).toUpperCase() + page.slice(1);
}
