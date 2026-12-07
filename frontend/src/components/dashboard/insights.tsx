"use client";

/**
 * The dashboard's trend panels: how things moved over a chosen range (7/30/90 days
 * or everything recorded): traffic, audience, stars and rising repositories, plus
 * where visitors come from and the contribution rhythm.
 *
 * Layout: every chart gets the panel's full width and a summary row of the figures
 * it shows, so the number and its shape sit together; lists that belong to a chart
 * (newest followers, top star gainers) sit in a column beside it on wide screens
 * and below it on narrow ones.
 *
 * Every figure is worked out from stored sync data; comparisons with the previous
 * period are left out when either period is too incompletely recorded to compare.
 */

import { motion } from "framer-motion";
import { ArrowDownRight, ArrowUpRight, ChevronRight, ExternalLink, Lightbulb } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";

import { Panel, PanelHeader } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, Tooltip } from "@/components/ui/overlays";
import { Badge, Skeleton } from "@/components/ui/primitives";
import { ACCENT } from "@/lib/chart-palette";
import { comma, dayLabel, followDate, languageColor, sizedAvatar } from "@/lib/format";
import type { InsightRange, Insights, TrendingRepo } from "@/lib/types";
import { useBasePath } from "@/lib/paths";
import { cn } from "@/lib/utils";

const chartLoading = (h: string) =>
  function Loading() {
    return <Skeleton className={cn("mx-6 mb-6", h)} />;
  };
const TrafficChart = dynamic(() => import("./trend-charts").then((m) => m.TrafficChart), {
  ssr: false,
  loading: chartLoading("h-80"),
});
const TotalArea = dynamic(() => import("./trend-charts").then((m) => m.TotalArea), {
  ssr: false,
  loading: chartLoading("h-72"),
});
const GainLossBars = dynamic(() => import("./trend-charts").then((m) => m.GainLossBars), {
  ssr: false,
  loading: chartLoading("h-72"),
});
const WeekdayBars = dynamic(() => import("./trend-charts").then((m) => m.WeekdayBars), {
  ssr: false,
  loading: () => <Skeleton className="h-56" />,
});

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export const RANGES: { value: InsightRange; label: string }[] = [
  { value: 7, label: "7 days" },
  { value: 30, label: "30 days" },
  { value: 90, label: "90 days" },
  { value: 0, label: "All time" },
];

export const signed = (n: number) => (n > 0 ? `+${comma(n)}` : n < 0 ? `−${comma(-n)}` : "0");
const plural = (n: number, one: string, many = `${one}s`) => `${comma(n)} ${n === 1 ? one : many}`;

/** "Daily", "Weekly" or "Fortnightly": how the chart groups a range this long. */
export function bucketTitle(bucketDays: number) {
  return bucketDays <= 1 ? "Daily" : bucketDays === 7 ? "Weekly" : "Fortnightly";
}

export function rangeName(days: InsightRange) {
  return days === 0 ? "since tracking began" : `in the last ${days} days`;
}

/* ── Range control ─────────────────────────────────────────────────────────── */

export function RangeTabs({ value, onChange }: { value: InsightRange; onChange: (v: InsightRange) => void }) {
  return (
    <Tabs value={String(value)} onValueChange={(v) => onChange(Number(v) as InsightRange)}>
      <TabsList>
        {RANGES.map((r) => (
          <TabsTrigger key={r.value} value={String(r.value)}>
            {r.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

/* ── Shared pieces ─────────────────────────────────────────────────────────── */

/** Change vs the previous period. Status colour always comes with an arrow and a
 * sign, never colour alone. */
export function Delta({ change, label }: { change: number | null; label: string }) {
  if (change === null) return null;
  const pct = Math.round(change * 1000) / 10;
  const up = pct > 0;
  const flat = pct === 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <Tooltip content={label}>
      <span
        className={cn(
          "inline-flex cursor-default items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium tnum",
          flat ? "bg-white/[0.05] text-ink-3" : up ? "bg-positive/12 text-positive" : "bg-negative/12 text-negative",
        )}
      >
        {!flat && <Icon className="size-3" aria-hidden />}
        {up ? "+" : flat ? "" : "−"}
        {Math.abs(pct)}%
      </span>
    </Tooltip>
  );
}

export type StatItem = { label: string; value: ReactNode; extra?: ReactNode; sub?: ReactNode };

/** The figures a chart shows, in one ruled row above it: two columns on phones,
 * one row of up to four from small tablets up. */
export function StatStrip({ items, loading }: { items: StatItem[]; loading?: boolean }) {
  return (
    <dl className="mx-6 mb-4 grid grid-cols-2 overflow-hidden rounded-xl border border-hairline bg-white/[0.02] sm:grid-cols-4">
      {items.map((s, i) => (
        <div
          key={s.label}
          className={cn(
            "min-w-0 border-hairline px-4 py-3.5",
            i % 2 === 1 && "border-l",
            i >= 2 && "border-t sm:border-t-0",
            i >= 1 && "sm:border-l",
          )}
        >
          <dt className="truncate text-[11px] font-medium tracking-wider text-ink-3 uppercase">{s.label}</dt>
          <dd className="mt-1.5 flex min-h-7 flex-wrap items-center gap-2">
            {loading ? (
              <Skeleton className="h-6 w-16" />
            ) : (
              <>
                <span className="truncate text-[20px] leading-none font-semibold tracking-tight text-ink tnum">{s.value}</span>
                {s.extra}
              </>
            )}
          </dd>
          {!loading && s.sub && <p className="mt-1 truncate text-[11.5px] text-ink-3">{s.sub}</p>}
        </div>
      ))}
    </dl>
  );
}

export function Empty({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("mx-6 mb-6 flex h-56 items-center justify-center rounded-xl border border-hairline bg-white/[0.02] px-6", className)}>
      <p className="max-w-sm text-center text-[13px] leading-relaxed text-ink-3">{children}</p>
    </div>
  );
}

export function SideTitle({ children }: { children: ReactNode }) {
  return <p className="mb-3 text-[11px] font-medium tracking-wider text-ink-3 uppercase">{children}</p>;
}

/** Chart on the left, a related list on the right (below on narrow screens). */
function WithSide({ chart, side }: { chart: ReactNode; side: ReactNode }) {
  return (
    <div className="grid border-t border-hairline lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="min-w-0 pt-5 pb-1">{chart}</div>
      <aside className="border-t border-hairline px-6 py-5 lg:border-t-0 lg:border-l">{side}</aside>
    </div>
  );
}

/* ── Traffic over time ─────────────────────────────────────────────────────── */

function TrafficPanel({ data, loading }: { data: Insights | undefined; loading: boolean }) {
  const [metric, setMetric] = useState<"views" | "clones">("views");
  const t = data?.traffic;
  const days = data?.range.days ?? 30;
  const compare = days === 0 ? "" : ` in the ${days} days before`;

  const summary = useMemo(() => {
    if (!t) return null;
    const uniq = metric === "views" ? "views_uniques" : "clones_uniques";
    const recorded = t.days.filter((d) => d[metric] !== null);
    const unique = recorded.reduce((n, d) => n + (d[uniq] ?? 0), 0);
    const peak = recorded.reduce<(typeof recorded)[number] | null>(
      (best, d) => (best === null || (d[metric] ?? 0) > (best[metric] ?? 0) ? d : best),
      null,
    );
    return { unique, peak, avg: recorded.length ? Math.round(t[metric] / recorded.length) : 0 };
  }, [t, metric]);

  const change = t ? (metric === "views" ? t.views_change : t.clones_change) : null;
  const prev = t ? (metric === "views" ? t.previous_views : t.previous_clones) : null;

  return (
    <Panel>
      <PanelHeader
        title="Traffic"
        description={`${bucketTitle(data?.range.bucket_days ?? 1)} ${metric} across all your repositories ${rangeName(days)}`}
        action={
          <Tabs value={metric} onValueChange={(v) => setMetric(v as "views" | "clones")}>
            <TabsList>
              <TabsTrigger value="views">Views</TabsTrigger>
              <TabsTrigger value="clones">Clones</TabsTrigger>
            </TabsList>
          </Tabs>
        }
      />
      <StatStrip
        loading={loading || !t}
        items={[
          {
            label: `Total ${metric}`,
            value: t ? comma(t[metric]) : "—",
            extra: <Delta change={change} label={`${comma(prev ?? 0)} ${metric}${compare}`} />,
          },
          { label: metric === "views" ? "Unique visitors" : "Unique cloners", value: summary ? comma(summary.unique) : "—" },
          { label: "Daily average", value: summary ? comma(summary.avg) : "—" },
          {
            label: "Busiest day",
            value: summary?.peak ? comma(summary.peak[metric] ?? 0) : "—",
            sub: summary?.peak ? dayLabel(summary.peak.date) : undefined,
          },
        ]}
      />
      {loading || !t ? (
        <Skeleton className="mx-6 mb-6 h-80" />
      ) : t.recorded_days === 0 ? (
        <Empty>No traffic in this range yet. Each sync saves the last 14 days GitHub keeps.</Empty>
      ) : (
        <div className="border-t border-hairline pt-5">
          <TrafficChart traffic={t} metric={metric} bucketDays={data?.range.bucket_days ?? 1} />
        </div>
      )}
    </Panel>
  );
}

/* ── Audience ──────────────────────────────────────────────────────────────── */

function AudiencePanel({ data, loading }: { data: Insights | undefined; loading: boolean }) {
  const [view, setView] = useState<"total" | "flow">("total");
  const a = data?.audience;
  const days = data?.range.days ?? 30;
  const tracked = !!a?.tracking_since;

  return (
    <Panel>
      <PanelHeader
        title="Audience"
        description={
          tracked
            ? `Followers ${rangeName(days)} · tracked since ${dayLabel(a!.tracking_since!)}`
            : "Followers gained and lost over time"
        }
        action={
          tracked && (
            <Tabs value={view} onValueChange={(v) => setView(v as "total" | "flow")}>
              <TabsList>
                <TabsTrigger value="total">Followers</TabsTrigger>
                <TabsTrigger value="flow">Gained and lost</TabsTrigger>
              </TabsList>
            </Tabs>
          )
        }
      />
      <StatStrip
        loading={loading || !a}
        items={[
          { label: "Followers", value: a ? comma(a.total) : "—" },
          { label: "Net change", value: a && tracked ? signed(a.net) : "—",
            sub: a?.previous_net != null ? `${signed(a.previous_net)} the period before` : undefined },
          { label: "Gained", value: a && tracked ? comma(a.gained) : "—" },
          { label: "Unfollows", value: a && tracked ? comma(a.lost) : "—", sub: a && tracked ? "Includes people who came back" : undefined },
        ]}
      />
      {loading || !a ? (
        <Skeleton className="mx-6 mb-6 h-72" />
      ) : !tracked ? (
        <Empty>Follower changes are tracked from your first sync onwards.</Empty>
      ) : (
        <WithSide
          chart={
            view === "total" ? (
              <div className="pb-5">
                <TotalArea data={a.series} field="followers" label="Followers" />
              </div>
            ) : (
              <GainLossBars audience={a} />
            )
          }
          side={<RecentFollowers rows={a.recent} />}
        />
      )}
    </Panel>
  );
}

function RecentFollowers({ rows }: { rows: Insights["audience"]["recent"] }) {
  return (
    <>
      <SideTitle>Newest followers</SideTitle>
      {rows.length === 0 ? (
        <p className="text-[12.5px] leading-relaxed text-ink-3">No new followers since tracking began.</p>
      ) : (
        <ul className="-mx-2 space-y-0.5">
          {rows.map((f) => (
            <li key={f.login + f.event_at}>
              <a
                href={f.html_url}
                target="_blank"
                rel="noopener noreferrer"
                className="group flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-white/[0.035]"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={sizedAvatar(f.avatar_url, 32)} alt="" className="size-8 shrink-0 rounded-full border border-hairline" loading="lazy" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium text-ink">{f.login}</p>
                  <p className="truncate text-[11.5px] text-ink-3">{followDate(f.event_at)}</p>
                </div>
                {!f.still_following && <Badge tone="warning">Left</Badge>}
              </a>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/* ── Stars ─────────────────────────────────────────────────────────────────── */

function StarsPanel({ data, loading }: { data: Insights | undefined; loading: boolean }) {
  const s = data?.stars;
  const days = data?.range.days ?? 30;
  const known = s?.series.filter((p) => p.stars !== null).length ?? 0;
  const gainers = useMemo(
    () =>
      [...(data?.trending ?? [])]
        .filter((r) => r.stars_gained > 0)
        .sort((x, y) => y.stars_gained - x.stars_gained),
    [data?.trending],
  );
  const top = gainers[0];
  const maxGain = top?.stars_gained ?? 1;

  return (
    <Panel>
      <PanelHeader title="Stars" description={`Total stars across your repositories ${rangeName(days)}`} />
      <StatStrip
        loading={loading || !s}
        items={[
          { label: "Total stars", value: s?.total != null ? comma(s.total) : "—" },
          { label: "Gained", value: s ? signed(s.gained) : "—" },
          { label: "Repos gaining", value: comma(gainers.length) },
          { label: "Top gainer", value: top ? <span className="text-[15px]">{top.name}</span> : "—",
            sub: top ? `${signed(top.stars_gained)} stars` : undefined },
        ]}
      />
      {loading || !s ? (
        <Skeleton className="mx-6 mb-6 h-72" />
      ) : known < 2 ? (
        <Empty>Star growth needs at least two syncs to draw.</Empty>
      ) : (
        <WithSide
          chart={
            <div className="pb-5">
              <TotalArea data={s.series} field="stars" label="Stars" />
            </div>
          }
          side={
            <>
              <SideTitle>Most new stars</SideTitle>
              {gainers.length === 0 ? (
                <p className="text-[12.5px] leading-relaxed text-ink-3">No repository gained stars {rangeName(days)}.</p>
              ) : (
                <ul className="space-y-3.5">
                  {gainers.slice(0, 6).map((r) => (
                    <li key={r.name}>
                      <div className="flex items-baseline justify-between gap-3">
                        <a
                          href={r.html_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="truncate text-[13px] font-medium text-ink hover:text-indigo-lift"
                        >
                          {r.name}
                        </a>
                        <span className="shrink-0 text-[12.5px] text-ink-2 tnum">+{comma(r.stars_gained)}</span>
                      </div>
                      <div className="mt-1.5 h-1 rounded-full bg-white/[0.05]">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${(r.stars_gained / maxGain) * 100}%`, background: ACCENT }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </>
          }
        />
      )}
    </Panel>
  );
}

/* ── Trending repositories ─────────────────────────────────────────────────── */

const TGRID = "grid grid-cols-[minmax(0,1fr)_120px_80px_72px_80px_72px] items-center gap-4";

function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2 || !values.some((v) => v > 0)) return <span className="h-7 w-28" />;
  const max = Math.max(...values, 1);
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 112},${26 - (v / max) * 24}`).join(" ");
  return (
    <svg viewBox="0 0 112 28" className="h-7 w-28" aria-hidden preserveAspectRatio="none">
      <polyline points={pts} fill="none" stroke={ACCENT} strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Head({ children, right }: { children: ReactNode; right?: boolean }) {
  return (
    <div role="columnheader" className={cn("text-[10.5px] font-medium tracking-wider text-ink-3 uppercase", right && "text-right")}>
      {children}
    </div>
  );
}

const MotionLink = motion.create(Link);

function TrendingPanel({ data, loading }: { data: Insights | undefined; loading: boolean }) {
  const base = useBasePath();
  const [by, setBy] = useState<"views" | "stars">("views");
  const rows = useMemo(() => {
    const list = data?.trending ?? [];
    const key = (r: TrendingRepo) => (by === "views" ? r.views : r.stars_gained);
    return [...list].filter((r) => key(r) > 0).sort((a, b) => key(b) - key(a) || b.views - a.views).slice(0, 8);
  }, [data?.trending, by]);
  const max = Math.max(...rows.map((r) => (by === "views" ? r.views : r.stars_gained)), 1);

  return (
    <Panel>
      <PanelHeader
        title="Trending repositories"
        description={`What drew the most attention ${rangeName(data?.range.days ?? 30)}`}
        action={
          <Tabs value={by} onValueChange={(v) => setBy(v as "views" | "stars")}>
            <TabsList>
              <TabsTrigger value="views">Most viewed</TabsTrigger>
              <TabsTrigger value="stars">Most starred</TabsTrigger>
            </TabsList>
          </Tabs>
        }
      />
      {loading || !data ? (
        <div className="space-y-1 px-4 pb-4">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-14" />
          ))}
        </div>
      ) : !rows.length ? (
        <Empty>
          {by === "views" ? "No views recorded" : "No new stars"} {rangeName(data.range.days)}.
        </Empty>
      ) : (
        <div className="overflow-x-auto px-4 pb-4">
          <div role="table" className="min-w-[680px]">
            <div role="row" className={cn(TGRID, "border-b border-hairline px-3 pb-3")}>
              <Head>Repository</Head>
              <Head>Daily views</Head>
              <Head right>Views</Head>
              <Head right>Clones</Head>
              <Head right>New stars</Head>
              <Head right>Stars</Head>
            </div>
            <div role="rowgroup" className="pt-1.5">
              {rows.map((r, i) => (
                <MotionLink
                  key={r.name}
                  role="row"
                  href={`${base}/repositories/${encodeURIComponent(r.name)}`}
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.4, delay: i * 0.04, ease: [0.16, 1, 0.3, 1] }}
                  className={cn(TGRID, "group relative rounded-xl px-3 py-3 transition-colors hover:bg-white/[0.035]")}
                >
                  <span
                    aria-hidden
                    className="absolute inset-y-2 left-0 -z-10 rounded-r-full bg-indigo-2/[0.07] transition-[width] duration-500"
                    style={{ width: `${((by === "views" ? r.views : r.stars_gained) / max) * 100}%` }}
                  />
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="w-5 shrink-0 text-right text-[12px] text-ink-3 tnum">{i + 1}</span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[13.5px] font-medium text-ink">{r.name}</span>
                        {r.is_private && <Badge tone="warning">Private</Badge>}
                        <ChevronRight className="size-3.5 shrink-0 text-ink-3 opacity-0 transition-opacity group-hover:opacity-100" />
                      </div>
                      {r.language && (
                        <span className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-ink-3">
                          <span className="size-2 rounded-full" style={{ background: languageColor(r.language) }} aria-hidden />
                          {r.language}
                        </span>
                      )}
                    </div>
                  </div>
                  <Sparkline values={r.spark} />
                  <span className="text-right text-[13px] text-ink-2 tnum">{comma(r.views)}</span>
                  <span className="text-right text-[13px] text-ink-3 tnum">{comma(r.clones)}</span>
                  <span className={cn("text-right text-[13px] tnum", r.stars_gained > 0 ? "text-ink-2" : "text-ink-3")}>
                    {r.stars_gained > 0 ? `+${comma(r.stars_gained)}` : "0"}
                  </span>
                  <span className="text-right text-[13px] text-ink-3 tnum">{comma(r.stars)}</span>
                </MotionLink>
              ))}
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}

/* ── Where visitors come from ──────────────────────────────────────────────── */

export function RailList({
  rows,
  loading,
  empty,
  first,
}: {
  rows: { key: string; title: ReactNode; meta?: ReactNode; count: number; uniques: number }[] | undefined;
  loading: boolean;
  empty: string;
  first: string;
}) {
  if (loading || !rows) {
    return (
      <div className="space-y-1 px-4 pb-4">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-11" />
        ))}
      </div>
    );
  }
  if (!rows.length) return <Empty>{empty}</Empty>;
  const max = Math.max(...rows.map((r) => r.count), 1);
  return (
    <ul className="px-4 pb-4">
      <li className="grid grid-cols-[minmax(0,1fr)_64px_64px] gap-3 border-b border-hairline px-3 pb-3">
        <Head>{first}</Head>
        <Head right>Views</Head>
        <Head right>Unique</Head>
      </li>
      {rows.slice(0, 8).map((r) => (
        <li key={r.key} className="relative grid grid-cols-[minmax(0,1fr)_64px_64px] items-center gap-3 rounded-xl px-3 py-2.5">
          <span
            aria-hidden
            className="absolute inset-y-1.5 left-0 -z-10 rounded-r-full bg-indigo-2/[0.07]"
            style={{ width: `${(r.count / max) * 100}%` }}
          />
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium text-ink">{r.title}</p>
            {r.meta && <p className="truncate text-[11.5px] text-ink-3">{r.meta}</p>}
          </div>
          <span className="text-right text-[13px] text-ink-2 tnum">{comma(r.count)}</span>
          <span className="text-right text-[13px] text-ink-3 tnum">{comma(r.uniques)}</span>
        </li>
      ))}
    </ul>
  );
}

const SOURCES_EMPTY = "Fills in after the next sync. GitHub shares the last 14 days of referrers.";

/** Referrers and popular pages: GitHub only keeps the last 14 days of these, so
 * they don't follow the range switch. */
export function SourcesPanels({ data, loading }: { data: Insights | undefined; loading: boolean }) {
  const s = data?.sources;
  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <Panel>
        <PanelHeader
          title="Top referrers"
          description={
            s?.referrers.length
              ? `Sites that sent ${comma(s.referral_views)} views · last 14 days (GitHub's limit)`
              : "Sites that send visitors to your repositories · last 14 days (GitHub's limit)"
          }
        />
        <RailList
          first="Site"
          loading={loading}
          empty={SOURCES_EMPTY}
          rows={s?.referrers.map((r) => ({
            key: r.referrer,
            title: r.referrer,
            meta: plural(r.repos, "repository", "repositories"),
            count: r.count,
            uniques: r.uniques,
          }))}
        />
      </Panel>
      <Panel>
        <PanelHeader title="Popular pages" description="Most visited pages of your repositories · last 14 days (GitHub's limit)" />
        <RailList
          first="Page"
          loading={loading}
          empty={SOURCES_EMPTY}
          rows={s?.paths.map((p) => {
            // "/owner/repo/blob/main/README.md" → "blob/main/README.md"; the bare repo path is its home page.
            const sub = p.path.split("/").slice(3).join("/");
            return {
              key: p.repo + p.path,
              title: p.repo,
              meta: sub ? `/${sub}` : "Repository home",
              count: p.count,
              uniques: p.uniques,
            };
          })}
        />
      </Panel>
    </div>
  );
}

/* ── The Trends group ──────────────────────────────────────────────────────── */

export function TrendsPanels({
  data,
  loading,
  updating,
}: {
  data: Insights | undefined;
  loading: boolean;
  /** Showing the previous range while the new one loads. */
  updating: boolean;
}) {
  return (
    <div className={cn("space-y-6 transition-opacity duration-300", updating && "opacity-60")} aria-busy={updating}>
      <TrafficPanel data={data} loading={loading} />
      <AudiencePanel data={data} loading={loading} />
      <ProfileViewsPanel data={data} loading={loading} />
      <StarsPanel data={data} loading={loading} />
      <TrendingPanel data={data} loading={loading} />
    </div>
  );
}

/* ── Contribution rhythm (over the selected range; the current streak is always live) ── */

function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-xl border border-hairline bg-white/[0.02] px-4 py-4">
      <p className="text-[11px] font-medium tracking-wider text-ink-3 uppercase">{label}</p>
      <p className="mt-2 text-[22px] leading-none font-semibold tracking-tight text-ink tnum">{value}</p>
      {sub && <p className="mt-2 truncate text-[11.5px] text-ink-3">{sub}</p>}
    </div>
  );
}

export function RhythmPanel({ data, loading }: { data: Insights | undefined; loading: boolean }) {
  const r = data?.rhythm;
  return (
    <Panel>
      <PanelHeader
        title="Contribution rhythm"
        description={
          r?.busiest_weekday != null && data
            ? `${data.range.days === 0 ? "Across everything recorded" : `Over the last ${data.range.days} days`}, you contribute most on ${WEEKDAY_NAMES[r.busiest_weekday]}s`
            : "Streaks and the days you work on"
        }
      />
      {loading || !r ? (
        <Skeleton className="mx-6 mb-6 h-56" />
      ) : (
        <div className="grid gap-8 px-6 pb-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
          <div className="grid grid-cols-2 content-start gap-3">
            <Stat
              label="Current streak"
              value={plural(r.current_streak, "day")}
              sub={r.current_streak > 0 ? "Keep it going" : "Contribute today to start one"}
            />
            <Stat
              label="Longest streak"
              value={plural(r.longest_streak, "day")}
              sub={r.longest_start ? `${dayLabel(r.longest_start)} – ${dayLabel(r.longest_end)}` : undefined}
            />
            <Stat
              label="Active days"
              value={r.days ? `${comma(r.active_days)} of ${comma(r.days)}` : comma(r.active_days)}
              sub={`${comma(r.contributions)} contributions`}
            />
            <Stat
              label="Best day"
              value={r.best_day ? comma(r.best_day.count) : "—"}
              sub={r.best_day ? dayLabel(r.best_day.date) : undefined}
            />
          </div>
          <div className="min-w-0">
            <SideTitle>Average contributions per weekday</SideTitle>
            <WeekdayBars avg={r.weekday_avg} busiest={r.busiest_weekday} />
          </div>
        </div>
      )}
    </Panel>
  );
}

/* ── Profile views (komarev counter in the profile README) ─────────────────── */

const ProfileBars = dynamic(() => import("./trend-charts").then((m) => m.ProfileViewBars), {
  ssr: false,
  loading: chartLoading("h-64"),
});

/** For an API that predates profile views (frontend deployed first). */
const NO_PROFILE_VIEWS: Insights["profile_views"] = {
  enabled: false, source: null, total: null, gained: 0, previous_gained: null, series: [], buckets: [], tracking_since: null,
};

function ProfileViewsPanel({ data, loading }: { data: Insights | undefined; loading: boolean }) {
  const p = data ? (data.profile_views ?? NO_PROFILE_VIEWS) : undefined;
  const days = data?.range.days ?? 30;
  const tracking = !!p?.tracking_since;
  // The first read is only a baseline: a day's gain needs a read the day before.
  const knownDays = p?.series.filter((d) => d.views != null).length ?? 0;
  const change =
    p && p.previous_gained != null && p.previous_gained > 0 ? (p.gained - p.previous_gained) / p.previous_gained : null;
  return (
    <Panel>
      <PanelHeader
        title="Profile views"
        description={
          tracking
            ? `Visits to your GitHub profile page ${rangeName(days)} · read daily from your README's view counter`
            : "Visits to your GitHub profile page"
        }
      />
      {loading || !p ? (
        <Skeleton className="mx-6 mb-6 h-64" />
      ) : !p.enabled && !tracking ? (
        <Empty className="h-auto py-8">
          GitHub doesn&apos;t share profile visits. To track them, add a view counter to your profile README (the
          repository named after your username), for example{" "}
          <code className="rounded bg-white/[0.06] px-1 py-0.5 text-[12px] text-ink-2">
            ![](https://komarev.com/ghpvc/?username=YOUR-USERNAME)
          </code>
          . GitPulse picks it up at the next sync.
        </Empty>
      ) : (
        <>
          <StatStrip
            items={[
              {
                label: "Views",
                value: knownDays ? comma(p.gained) : "—",
                extra: <Delta change={change} label={`${comma(p.previous_gained ?? 0)} views in the ${days} days before`} />,
              },
              { label: "All-time count", value: p.total != null ? comma(p.total) : "—", sub: "As the counter shows it" },
              {
                label: "Daily average",
                value: knownDays ? comma(Math.round(p.gained / knownDays)) : "—",
              },
              {
                label: "Tracking since",
                value: p.tracking_since ? dayLabel(p.tracking_since) : "—",
              },
            ]}
          />
          {knownDays ? (
            <div className="border-t border-hairline pt-5">
              <ProfileBars views={p} bucketDays={data!.range.bucket_days} />
            </div>
          ) : (
            <Empty>
              {tracking
                ? `Counting started ${dayLabel(p.tracking_since!)}. GitPulse reads your counter once a day, so daily views show from the next day's read.`
                : "Your view counter was found. GitPulse starts counting at the next sync."}
            </Empty>
          )}
        </>
      )}
    </Panel>
  );
}

/* ── Highlights: what changed, in plain sentences ─────────────────────────── */

/** A handful of sentences worked out from the range's data. Each line only
 * appears when the figures behind it exist; nothing is estimated. */
export function HighlightsPanel({ data, loading }: { data: Insights | undefined; loading: boolean }) {
  const lines = useMemo(() => (data ? highlights(data) : []), [data]);
  return (
    <Panel>
      <PanelHeader
        title="Highlights"
        description={data ? `What stood out ${rangeName(data.range.days)}` : "What stood out"}
      />
      {loading || !data ? (
        <div className="space-y-3 px-6 pb-6">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-5 w-3/4" />
          ))}
        </div>
      ) : !lines.length ? (
        <p className="px-6 pb-6 text-[13px] text-ink-3">Nothing to report yet. Highlights fill in as syncs record data.</p>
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

function pctText(change: number) {
  const pct = Math.round(Math.abs(change) * 100);
  return `${change >= 0 ? "up" : "down"} ${pct}%`;
}

function highlights(d: Insights): string[] {
  const out: string[] = [];
  const span = d.range.days === 0 ? "" : ` than the ${d.range.days} days before`;
  const t = d.traffic;
  if (t.recorded_days > 0) {
    out.push(
      t.views_change != null
        ? `Repository views are ${pctText(t.views_change)}: ${comma(t.views)}, against ${comma(t.previous_views ?? 0)}${span.replace(" than", " in")}.`
        : `Your repositories had ${plural(t.views, "view")} and ${plural(t.clones, "clone")}.`,
    );
    const peak = t.days.reduce<(typeof t.days)[number] | null>(
      (b, x) => (x.views !== null && (b === null || x.views > (b.views ?? 0)) ? x : b),
      null,
    );
    if (peak && peak.views) out.push(`Your busiest day for views was ${dayLabel(peak.date)}, with ${comma(peak.views)}.`);
  }
  const a = d.audience;
  if (a.tracking_since && (a.gained || a.lost)) {
    out.push(`You gained ${plural(a.gained, "follower")} and lost ${comma(a.lost)}, a net change of ${signed(a.net)}.`);
  }
  if (d.stars.gained > 0) {
    const top = [...d.trending].sort((x, y) => y.stars_gained - x.stars_gained)[0];
    out.push(
      top && top.stars_gained > 0
        ? `You picked up ${plural(d.stars.gained, "star")}; ${top.name} gained the most (${signed(top.stars_gained)}).`
        : `You picked up ${plural(d.stars.gained, "star")}.`,
    );
  }
  const mostViewed = [...d.trending].sort((x, y) => y.views - x.views)[0];
  if (mostViewed && mostViewed.views > 0) {
    out.push(`${mostViewed.name} drew the most visitors, with ${plural(mostViewed.views, "view")}.`);
  }
  const ref = d.sources.referrers[0];
  if (ref) out.push(`${ref.referrer} sent you the most traffic in the last 14 days (${plural(ref.count, "view")}).`);
  const p = d.profile_views ?? NO_PROFILE_VIEWS;
  if (p.tracking_since && p.gained > 0) out.push(`Your GitHub profile was viewed ${plural(p.gained, "time")}.`);
  const r = d.rhythm;
  if (r.contributions > 0) {
    out.push(
      `You made ${plural(r.contributions, "contribution")} on ${plural(r.active_days, "day")}` +
        (r.busiest_weekday != null ? `, most often on ${WEEKDAY_NAMES[r.busiest_weekday]}s.` : "."),
    );
  }
  if (r.current_streak >= 2) out.push(`You're on a ${r.current_streak}-day contribution streak.`);
  return out;
}
