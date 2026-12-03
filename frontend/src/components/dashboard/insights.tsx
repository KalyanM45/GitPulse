"use client";

/**
 * The dashboard's Trends section: how things moved over a chosen range (7/30/90
 * days or everything recorded): traffic, audience, stars, rising repositories and
 * where visitors come from, plus the contribution rhythm panel.
 *
 * Every figure is worked out from stored sync data. Where nothing was recorded
 * (no sync within GitHub's 14-day traffic window), charts show a gap marked
 * "Not recorded" rather than a zero, and comparisons are left out rather than guessed.
 */

import { motion } from "framer-motion";
import {
  ArrowDownRight,
  ArrowUpRight,
  CalendarDays,
  ExternalLink,
  Eye,
  Flame,
  Rocket,
  Star,
  Users,
  type LucideIcon,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useMemo, useState, type ReactNode } from "react";

import { LiftPanel, Panel, PanelHeader } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, Tooltip } from "@/components/ui/overlays";
import { Badge, Skeleton } from "@/components/ui/primitives";
import { ACCENT } from "@/lib/chart-palette";
import { comma, compact, dayLabel, languageColor, relativeTime } from "@/lib/format";
import { usePrefs } from "@/lib/prefs";
import type { InsightRange, Insights, TrendingRepo } from "@/lib/types";
import { cn } from "@/lib/utils";

const chartLoading = (h: string) => function Loading() {
  return <Skeleton className={cn("mx-6 mb-6", h)} />;
};
const TrafficChart = dynamic(() => import("./trend-charts").then((m) => m.TrafficChart), {
  ssr: false, loading: chartLoading("h-64"),
});
const TotalArea = dynamic(() => import("./trend-charts").then((m) => m.TotalArea), {
  ssr: false, loading: chartLoading("h-40"),
});
const GainLossBars = dynamic(() => import("./trend-charts").then((m) => m.GainLossBars), {
  ssr: false, loading: chartLoading("h-32"),
});
const WeekdayBars = dynamic(() => import("./trend-charts").then((m) => m.WeekdayBars), {
  ssr: false, loading: () => <Skeleton className="h-44" />,
});

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export const RANGES: { value: InsightRange; label: string }[] = [
  { value: 7, label: "7 days" },
  { value: 30, label: "30 days" },
  { value: 90, label: "90 days" },
  { value: 0, label: "All" },
];

const signed = (n: number) => (n > 0 ? `+${comma(n)}` : n < 0 ? `−${comma(-n)}` : "0");
const plural = (n: number, one: string, many = `${one}s`) => `${comma(n)} ${n === 1 ? one : many}`;

function rangeName(days: InsightRange) {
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

/* ── Highlight cards ───────────────────────────────────────────────────────── */

/** Change vs the previous period. Status colour always comes with an arrow and a
 * sign, never colour alone. */
function Delta({ change, label }: { change: number | null; label: string }) {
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

function Highlight({
  label,
  icon: Icon,
  value,
  exact,
  extra,
  sub,
  loading,
}: {
  label: string;
  icon: LucideIcon;
  value: ReactNode;
  exact?: string;
  extra?: ReactNode;
  sub?: ReactNode;
  loading?: boolean;
}) {
  return (
    <LiftPanel className="p-5">
      <div className="flex items-start justify-between">
        <span className="text-[12px] font-medium tracking-wide text-ink-3">{label}</span>
        <span className="flex size-8 items-center justify-center rounded-lg border border-hairline bg-white/[0.03] text-indigo-lift">
          <Icon className="size-3.5" />
        </span>
      </div>
      <div className="mt-4 flex min-h-9 flex-wrap items-center gap-2">
        {loading ? (
          <Skeleton className="h-9 w-24" />
        ) : (
          <>
            <Tooltip content={exact ?? ""}>
              <span className="inline-block max-w-full cursor-default truncate text-[28px] leading-none font-semibold tracking-[-0.02em] text-ink tnum">
                {value}
              </span>
            </Tooltip>
            {extra}
          </>
        )}
      </div>
      {!loading && sub && <p className="mt-2 truncate text-[12px] text-ink-3">{sub}</p>}
    </LiftPanel>
  );
}

function Highlights({ data, loading }: { data: Insights | undefined; loading: boolean }) {
  const { prefs } = usePrefs();
  const fmt = prefs.exactNumbers ? comma : compact;
  const days = data?.range.days ?? 30;
  const t = data?.traffic;
  const a = data?.audience;

  // Rising repo: most stars gained; if none gained any, the most viewed.
  const rising = useMemo(() => {
    const list = data?.trending ?? [];
    const byStars = [...list].sort((x, y) => y.stars_gained - x.stars_gained)[0];
    if (byStars && byStars.stars_gained > 0) return { repo: byStars, by: "stars" as const };
    const byViews = list[0];
    return byViews && byViews.views > 0 ? { repo: byViews, by: "views" as const } : null;
  }, [data?.trending]);

  const r = data?.rhythm;
  const compare = days === 0 ? "" : ` vs the ${days} days before`;

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(190px,1fr))]">
      <Highlight
        label="Repository views"
        icon={Eye}
        loading={loading}
        value={t ? fmt(t.views) : "—"}
        exact={t ? `${comma(t.views)} views` : undefined}
        extra={t && <Delta change={t.views_change} label={`${comma(t.previous_views)} views${compare}`} />}
        sub={t && `${fmt(t.clones)} clones · ${t.recorded_days}d recorded`}
      />
      <Highlight
        label="Follower change"
        icon={Users}
        loading={loading}
        value={a ? (a.tracking_since ? signed(a.net) : "—") : "—"}
        exact={a ? `${comma(a.total)} followers now` : undefined}
        sub={
          a &&
          (a.tracking_since
            ? `${comma(a.gained)} new · ${comma(a.lost)} lost${
                a.previous_net !== null ? ` · ${signed(a.previous_net)} before` : ""
              }`
            : "Tracked from your first sync")
        }
      />
      <Highlight
        label="Stars gained"
        icon={Star}
        loading={loading}
        value={data ? signed(data.stars.gained) : "—"}
        exact={data?.stars.total != null ? `${comma(data.stars.total)} stars in total` : undefined}
        sub={data && (data.stars.total != null ? `${comma(data.stars.total)} in total` : "Counted from your first sync")}
      />
      <Highlight
        label="Rising repository"
        icon={Rocket}
        loading={loading}
        value={<span className="text-[18px] tracking-tight">{rising?.repo.name ?? "—"}</span>}
        exact={rising?.repo.name}
        sub={
          rising
            ? rising.by === "stars"
              ? `${signed(rising.repo.stars_gained)} stars · ${fmt(rising.repo.views)} views`
              : `Most viewed · ${fmt(rising.repo.views)} views`
            : `No new stars or views ${rangeName(days)}`
        }
      />
      <Highlight
        label="Contribution streak"
        icon={Flame}
        loading={loading}
        value={r ? plural(r.current_streak, "day") : "—"}
        exact={
          r && r.longest_streak > 0
            ? `Longest: ${plural(r.longest_streak, "day")}, ${dayLabel(r.longest_start)} – ${dayLabel(r.longest_end, true)}`
            : undefined
        }
        sub={r && (r.longest_streak > 0 ? `Longest ${plural(r.longest_streak, "day")}` : "No contributions yet")}
      />
    </div>
  );
}

/* ── Traffic over time ─────────────────────────────────────────────────────── */

function TrafficPanel({ data, loading }: { data: Insights | undefined; loading: boolean }) {
  const [metric, setMetric] = useState<"views" | "clones">("views");
  const t = data?.traffic;
  const unrecorded = t ? t.days.length - t.recorded_days : 0;
  return (
    <Panel>
      <PanelHeader
        title="Traffic over time"
        description={
          t
            ? `${comma(t[metric])} ${metric} across all repositories ${rangeName(data!.range.days)}` +
              (unrecorded > 0 ? ` · ${plural(unrecorded, "day")} not recorded` : "")
            : "Daily views and clones across all repositories"
        }
        action={
          <Tabs value={metric} onValueChange={(v) => setMetric(v as "views" | "clones")}>
            <TabsList>
              <TabsTrigger value="views">Views</TabsTrigger>
              <TabsTrigger value="clones">Clones</TabsTrigger>
            </TabsList>
          </Tabs>
        }
      />
      {loading || !t ? (
        <Skeleton className="mx-6 mb-6 h-64" />
      ) : t.recorded_days === 0 ? (
        <Empty>No traffic recorded in this range yet. GitHub keeps 14 days; each sync saves them.</Empty>
      ) : (
        <TrafficChart traffic={t} metric={metric} />
      )}
    </Panel>
  );
}

/* ── Audience growth and star growth ───────────────────────────────────────── */

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="mx-6 mb-6 flex h-40 items-center justify-center rounded-xl border border-hairline bg-white/[0.02] px-6">
      <p className="max-w-sm text-center text-[13px] leading-relaxed text-ink-3">{children}</p>
    </div>
  );
}

function SubHead({ children }: { children: ReactNode }) {
  return <p className="px-6 pb-1 text-[11px] font-medium tracking-wider text-ink-3 uppercase">{children}</p>;
}

function AudiencePanel({ data, loading }: { data: Insights | undefined; loading: boolean }) {
  const a = data?.audience;
  return (
    <Panel>
      <PanelHeader
        title="Audience growth"
        description={
          a?.tracking_since
            ? `Followers ${rangeName(data!.range.days)} · changes are seen at each sync, tracked since ${dayLabel(a.tracking_since, true)}`
            : "Followers gained and lost over time"
        }
      />
      {loading || !a ? (
        <Skeleton className="mx-6 mb-6 h-72" />
      ) : !a.tracking_since ? (
        <Empty>Follower changes are tracked from your first sync onwards.</Empty>
      ) : (
        <>
          <SubHead>Followers</SubHead>
          <TotalArea data={a.series} field="followers" label="Followers" />
          <SubHead>Gained and lost</SubHead>
          <GainLossBars audience={a} />
          {a.recent.length > 0 && <RecentFollowers rows={a.recent} />}
        </>
      )}
    </Panel>
  );
}

function RecentFollowers({ rows }: { rows: Insights["audience"]["recent"] }) {
  return (
    <div className="border-t border-hairline px-6 pt-4 pb-5">
      <p className="mb-3 text-[11px] font-medium tracking-wider text-ink-3 uppercase">Newest followers</p>
      <ul className="grid gap-2 sm:grid-cols-2">
        {rows.map((f) => (
          <li key={f.login + f.event_at}>
            <a
              href={f.html_url}
              target="_blank"
              rel="noopener noreferrer"
              className="group flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-white/[0.035]"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={f.avatar_url} alt="" className="size-7 shrink-0 rounded-full border border-hairline" loading="lazy" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12.5px] font-medium text-ink">{f.login}</p>
                <p className="text-[11px] text-ink-3">{relativeTime(f.event_at)}</p>
              </div>
              {!f.still_following && <Badge tone="warning">Left</Badge>}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function StarsPanel({ data, loading }: { data: Insights | undefined; loading: boolean }) {
  const s = data?.stars;
  const known = s?.series.filter((p) => p.stars !== null).length ?? 0;
  return (
    <Panel>
      <PanelHeader
        title="Star growth"
        description={
          s && s.total != null
            ? `${signed(s.gained)} ${rangeName(data!.range.days)} · ${comma(s.total)} stars across your repositories`
            : "Total stars across your repositories"
        }
      />
      {loading || !s ? (
        <Skeleton className="mx-6 mb-6 h-72" />
      ) : known < 2 ? (
        <Empty>Star growth needs at least two syncs to draw.</Empty>
      ) : (
        <TotalArea data={s.series} field="stars" label="Stars" height="h-72" />
      )}
    </Panel>
  );
}

/* ── Trending repositories ─────────────────────────────────────────────────── */

const TGRID = "grid grid-cols-[minmax(0,1fr)_96px_72px_64px_64px_64px] items-center gap-3";

function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2 || !values.some((v) => v > 0)) return <span className="h-6 w-24" />;
  const max = Math.max(...values, 1);
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 96},${22 - (v / max) * 20}`).join(" ");
  return (
    <svg viewBox="0 0 96 24" className="h-6 w-24" aria-hidden preserveAspectRatio="none">
      <polyline points={pts} fill="none" stroke={ACCENT} strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Head({ children, right }: { children: ReactNode; right?: boolean }) {
  return (
    <div role="columnheader" className={cn("text-[10px] font-medium tracking-wider text-ink-3 uppercase", right && "text-right")}>
      {children}
    </div>
  );
}

function TrendingPanel({ data, loading }: { data: Insights | undefined; loading: boolean }) {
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
        description={`What drew attention ${rangeName(data?.range.days ?? 30)}`}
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
          {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12" />)}
        </div>
      ) : !rows.length ? (
        <Empty>
          {by === "views" ? "No views recorded" : "No new stars"} {rangeName(data.range.days)}.
        </Empty>
      ) : (
        <div className="overflow-x-auto px-4 pb-4">
          <div role="table" className="min-w-[600px]">
            <div role="row" className={cn(TGRID, "border-b border-hairline px-3 pb-2.5")}>
              <Head>Repository</Head>
              <Head>Daily views</Head>
              <Head right>Views</Head>
              <Head right>Clones</Head>
              <Head right>New stars</Head>
              <Head right>Stars</Head>
            </div>
            <div role="rowgroup" className="pt-1">
              {rows.map((r, i) => (
                <motion.a
                  key={r.name}
                  role="row"
                  href={r.html_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.4, delay: i * 0.04, ease: [0.16, 1, 0.3, 1] }}
                  className={cn(TGRID, "group relative rounded-xl px-3 py-2.5 transition-colors hover:bg-white/[0.035]")}
                >
                  <span
                    aria-hidden
                    className="absolute inset-y-1.5 left-0 -z-10 rounded-r-full bg-indigo-2/[0.07] transition-[width] duration-500"
                    style={{ width: `${((by === "views" ? r.views : r.stars_gained) / max) * 100}%` }}
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[13px] font-medium text-ink">{r.name}</span>
                      {r.is_private && <Badge tone="warning">Private</Badge>}
                      <ExternalLink className="size-3 shrink-0 text-ink-3 opacity-0 transition-opacity group-hover:opacity-100" />
                    </div>
                    {r.language && (
                      <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-ink-3">
                        <span className="size-2 rounded-full" style={{ background: languageColor(r.language) }} aria-hidden />
                        {r.language}
                      </span>
                    )}
                  </div>
                  <Sparkline values={r.spark} />
                  <span className="tnum text-right text-[12.5px] text-ink-2">{comma(r.views)}</span>
                  <span className="tnum text-right text-[12.5px] text-ink-3">{comma(r.clones)}</span>
                  <span className={cn("tnum text-right text-[12.5px]", r.stars_gained > 0 ? "text-ink-2" : "text-ink-3")}>
                    {r.stars_gained > 0 ? `+${comma(r.stars_gained)}` : "0"}
                  </span>
                  <span className="tnum text-right text-[12.5px] text-ink-3">{comma(r.stars)}</span>
                </motion.a>
              ))}
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}

/* ── Where visitors come from ──────────────────────────────────────────────── */

function RailList({
  rows,
  loading,
  empty,
}: {
  rows: { key: string; title: ReactNode; meta?: ReactNode; count: number; uniques: number; href?: string }[] | undefined;
  loading: boolean;
  empty: string;
}) {
  if (loading || !rows) {
    return (
      <div className="space-y-1 px-4 pb-4">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-10" />)}
      </div>
    );
  }
  if (!rows.length) return <Empty>{empty}</Empty>;
  const max = Math.max(...rows.map((r) => r.count), 1);
  return (
    <ul className="px-4 pb-4">
      <li className="grid grid-cols-[minmax(0,1fr)_64px_64px] gap-3 border-b border-hairline px-3 pb-2.5">
        <Head>Source</Head>
        <Head right>Views</Head>
        <Head right>Unique</Head>
      </li>
      {rows.map((r) => (
        <li key={r.key} className="relative grid grid-cols-[minmax(0,1fr)_64px_64px] items-center gap-3 rounded-xl px-3 py-2.5">
          <span
            aria-hidden
            className="absolute inset-y-1.5 left-0 -z-10 rounded-r-full bg-indigo-2/[0.07]"
            style={{ width: `${(r.count / max) * 100}%` }}
          />
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium text-ink">{r.title}</p>
            {r.meta && <p className="truncate text-[11px] text-ink-3">{r.meta}</p>}
          </div>
          <span className="tnum text-right text-[12.5px] text-ink-2">{comma(r.count)}</span>
          <span className="tnum text-right text-[12.5px] text-ink-3">{comma(r.uniques)}</span>
        </li>
      ))}
    </ul>
  );
}

const SOURCES_EMPTY = "Fills in after the next sync. GitHub shares the last 14 days of referrers.";

function SourcesPanels({ data, loading }: { data: Insights | undefined; loading: boolean }) {
  const s = data?.sources;
  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <Panel>
        <PanelHeader
          title="Top referrers"
          description={
            s?.referrers.length
              ? `Sites that sent ${comma(s.referral_views)} views · last 14 days (GitHub's window)`
              : "Sites that send visitors to your repositories · last 14 days"
          }
        />
        <RailList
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
        <PanelHeader title="Popular pages" description="Most visited pages of your repositories · last 14 days" />
        <RailList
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

/* ── The section ───────────────────────────────────────────────────────────── */

export function TrendsSection({
  days,
  onDaysChange,
  data,
  loading,
  updating,
}: {
  days: InsightRange;
  onDaysChange: (d: InsightRange) => void;
  data: Insights | undefined;
  loading: boolean;
  /** Showing the previous range while the new one loads. */
  updating: boolean;
}) {
  return (
    <section aria-labelledby="trends-heading" className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h2 id="trends-heading" className="text-[17px] font-semibold tracking-tight text-ink">Trends</h2>
          <p className="flex items-center gap-1.5 text-[13px] text-ink-3">
            <CalendarDays className="size-3.5" aria-hidden />
            {data ? `${dayLabel(data.range.start, true)} – ${dayLabel(data.range.end, true)}` : "How things moved over time"}
          </p>
        </div>
        <RangeTabs value={days} onChange={onDaysChange} />
      </div>

      <div className={cn("space-y-6 transition-opacity duration-300", updating && "opacity-60")} aria-busy={updating}>
        <Highlights data={data} loading={loading} />
        <TrafficPanel data={data} loading={loading} />
        <div className="grid gap-6 xl:grid-cols-2">
          <AudiencePanel data={data} loading={loading} />
          <StarsPanel data={data} loading={loading} />
        </div>
        <TrendingPanel data={data} loading={loading} />
        <SourcesPanels data={data} loading={loading} />
      </div>
    </section>
  );
}

/* ── Contribution rhythm (last 365 days; not tied to the range) ────────────── */

function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-xl border border-hairline bg-white/[0.02] px-4 py-3.5">
      <p className="text-[11px] font-medium tracking-wider text-ink-3 uppercase">{label}</p>
      <p className="mt-1.5 text-[22px] leading-none font-semibold tracking-tight text-ink tnum">{value}</p>
      {sub && <p className="mt-1.5 truncate text-[11.5px] text-ink-3">{sub}</p>}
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
          r?.busiest_weekday != null
            ? `Over the last year you contribute most on ${WEEKDAY_NAMES[r.busiest_weekday]}s`
            : "Streaks and the days you work on, over the last year"
        }
      />
      {loading || !r ? (
        <Skeleton className="mx-6 mb-6 h-48" />
      ) : (
        <div className="grid gap-6 px-6 pb-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
          <div className="grid grid-cols-2 gap-3">
            <Stat
              label="Current streak"
              value={plural(r.current_streak, "day")}
              sub={r.current_streak > 0 ? "Keep it going" : "Contribute today to start one"}
            />
            <Stat
              label="Longest streak"
              value={plural(r.longest_streak, "day")}
              sub={r.longest_start ? `${dayLabel(r.longest_start)} – ${dayLabel(r.longest_end, true)}` : undefined}
            />
            <Stat
              label="Active days"
              value={comma(r.active_days)}
              sub={`${comma(r.contributions)} contributions in a year`}
            />
            <Stat
              label="Best day"
              value={r.best_day ? comma(r.best_day.count) : "—"}
              sub={r.best_day ? dayLabel(r.best_day.date, true) : undefined}
            />
          </div>
          <div className="min-w-0">
            <p className="mb-2 text-[11px] font-medium tracking-wider text-ink-3 uppercase">Average per weekday</p>
            <WeekdayBars avg={r.weekday_avg} busiest={r.busiest_weekday} />
          </div>
        </div>
      )}
    </Panel>
  );
}
