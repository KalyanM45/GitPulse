"use client";

import {
  Eye,
  GitCommitHorizontal,
  Star,
  UserRound,
  Users,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";

import { AttentionPanel, HygienePanel, OpenWorkStrip } from "@/components/dashboard/health";
import { StandingStrip } from "@/components/dashboard/standing";
import { ContributionHeatmap } from "@/components/dashboard/heatmap";
import {
  HighlightsPanel,
  RangeTabs,
  RhythmPanel,
  SourcesPanels,
  TrendsPanels,
  rangeName,
  signed,
} from "@/components/dashboard/insights";
import { KpiGrid, type Kpi } from "@/components/dashboard/kpi";
import { TopRepos } from "@/components/dashboard/top-repos";
import { LastSynced } from "@/components/shell/topbar";
import { Panel, PanelHeader } from "@/components/ui/card";
import { QueryGate } from "@/components/ui/error-state";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { PageHeading, Skeleton } from "@/components/ui/primitives";
import { comma, dayLabel } from "@/lib/format";
import { useBasePath } from "@/lib/paths";
import { LockedSection } from "@/components/shared/sign-in-prompt";
import type { InsightRange } from "@/lib/types";
import {
  useAttention,
  usePulse,
  useContributionYear,
  useContributions,
  useInsights,
  useReposOverview,
} from "@/lib/hooks";

/**
 * Recharts is ~120kB of the dashboard's JavaScript and the donut isn't
 * visible on first paint — they sit below the KPI rows and the heatmap. Loading
 * them on their own chunk lets the numbers at the top render while the chart code
 * is still arriving. `ssr: false` because Recharts measures the DOM to size itself
 * and has nothing useful to render on the server anyway.
 */
const LanguageDonut = dynamic(
  () => import("@/components/dashboard/charts").then((m) => m.LanguageDonut),
  { ssr: false, loading: () => <Skeleton className="mx-6 mb-6 h-64" /> },
);

export default function DashboardPage() {
  // "" on the real dashboard, "/demo" in the demo: keeps links in the same section.
  const base = useBasePath();
  const repos = useReposOverview();
  const attention = useAttention();
  // Ranks and account age, gathered by the sync for Year in Pulse.
  const pulse = usePulse(undefined);
  const contrib = useContributions();
  // One range for the whole page: every figure and chart that can follow it does.
  // (Referrers and popular pages can't: GitHub keeps only 14 days of them.)
  // All time by default: the whole story first, then narrow down.
  const [range, setRange] = useState<InsightRange>(0);
  const insights = useInsights(range);
  const ins = insights.data;
  const within = rangeName(range);

  // Default to the most recent year we actually have data for — not `new Date()`,
  // which would 404 in January before the first sync of the year.
  const availableYears = useMemo(
    () =>
      (contrib.data?.years ?? [])
        .filter((y, i, all) => y.total_contributions > 0 || all.length === 1)
        .map((y) => y.year)
        .sort((a, b) => b - a),
    [contrib.data],
  );
  const [year, setYear] = useState<number | null>(null);
  const activeYear = year ?? availableYears[0];

  const yearData = useContributionYear(activeYear);

  const pv = ins?.profile_views;
  // Counter readings with a day's gain behind them; the first read is only a baseline.
  const pvDays = pv?.series.filter((d) => d.views != null).length ?? 0;
  // Only headline reach for the chosen range. Day-to-day checks (replies, open
  // PRs, upkeep) live in "Needs attention", at the bottom.
  // Recorded points only: a gap is not a zero, so it isn't drawn as one.
  const nums = (xs: (number | null | undefined)[] | undefined) =>
    (xs ?? []).filter((v): v is number => typeof v === "number");
  const tracked = !!ins?.audience.tracking_since;
  // No day with traffic recorded in the range (a shared profile never has any:
  // traffic is owner-only). A gap, not a zero.
  const noTraffic = !!ins && ins.traffic.recorded_days === 0;
  const kpis: Kpi[] = [
    {
      label: "Followers",
      value: ins?.audience.total,
      icon: Users,
      spark: nums(ins?.audience.series.map((d) => d.followers)),
      change: ins && tracked ? signed(ins.audience.net) : undefined,
      sub: ins ? (tracked ? within : "Changes tracked from your first sync") : undefined,
    },
    {
      label: "Stars",
      value: ins?.stars.total ?? repos.data?.total_stars,
      icon: Star,
      spark: nums(ins?.stars.series.map((d) => d.stars)),
      change: ins ? signed(ins.stars.gained) : undefined,
      sub: ins ? within : undefined,
    },
    {
      label: "Repository views",
      value: noTraffic ? undefined : ins?.traffic.views,
      icon: Eye,
      spark: nums(ins?.traffic.days.map((d) => d.views)),
      change:
        ins?.traffic.views_change != null
          ? `${ins.traffic.views_change >= 0 ? "+" : "−"}${Math.abs(Math.round(ins.traffic.views_change * 100))}%`
          : undefined,
      sub: ins
        ? noTraffic
          ? base === "/shared"
            ? "Owner-only: sign in with GitHub to see it"
            : "Not recorded in this range"
          : ins.traffic.views_change != null
            ? `vs the ${range} days before`
            : `${comma(ins.traffic.clones)} clones ${within}`
        : undefined,
    },
    {
      label: "Profile views",
      value: pv?.total ?? undefined,
      icon: UserRound,
      spark: nums(pv?.series.map((d) => d.views)),
      change: pv && pv.total != null && pvDays ? `+${comma(pv.gained)}` : undefined,
      sub: pv
        ? pv.total == null
          ? base === "/shared"
            ? "Owner-only: sign in with GitHub to see it"
            : "Add a view counter to your README"
          : pvDays
            ? within
            : "All time · daily gains start tomorrow"
        : undefined,
    },
    {
      label: "Contributions",
      value: ins?.rhythm.contributions,
      icon: GitCommitHorizontal,
      spark: ins?.rhythm.trend,
      sub: ins ? `on ${comma(ins.rhythm.active_days)} days ${within}` : undefined,
    },
  ];

  const r = insights.data?.range;

  return (
    <div className="space-y-10">
      <PageHeading
        title="Overview"
        description={
          <>
            {r ? `${dayLabel(r.start)} – ${dayLabel(r.end)}` : "Your reach and what needs you"}
            <span className="mx-2 text-ink-3">·</span>
            <LastSynced at={repos.data?.synced_at} />
          </>
        }
        action={<RangeTabs value={range} onChange={setRange} />}
      />

      <div className="space-y-4">
        <QueryGate queries={[insights]} what="your overview">
          <KpiGrid kpis={kpis} loading={insights.isLoading} />
          <HighlightsPanel data={ins} loading={insights.isLoading} />
        </QueryGate>
      </div>

      {base === "/shared" && (
        <LockedSection title="Traffic and profile views">
          Who views and clones each repository, where they come from, and who visits the profile. GitHub shows
          these only to the account owner.
        </LockedSection>
      )}

      <Section title="Trends" description={`How things moved ${within}`}>
        <QueryGate queries={[insights]} what="your trends">
          <TrendsPanels
            data={insights.data}
            loading={insights.isLoading}
            updating={insights.isPlaceholderData && insights.isFetching}
          />
        </QueryGate>
      </Section>

      <Section title="Repositories" description="What you own, what people read and how they find it">
        <QueryGate queries={[repos]} what="your repositories">
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <Panel>
            <PanelHeader
              title="Top repositories"
              description="Ranked by stars"
              action={
                <Button asChild variant="ghost" size="sm">
                  <Link href={`${base}/repositories`}>View all</Link>
                </Button>
              }
            />
            <TopRepos repos={repos.data?.most_starred} loading={repos.isLoading} />
          </Panel>
          <Panel className="flex flex-col">
            <PanelHeader title="Languages" description="Your repositories by main language. Forks left out." />
            <LanguageDonut by="count" languages={repos.data?.primary_languages} loading={repos.isLoading} />
          </Panel>
        </div>
        </QueryGate>
        <QueryGate queries={[insights]} what="where visitors come from" compact>
          <SourcesPanels data={insights.data} loading={insights.isLoading} />
        </QueryGate>
      </Section>

      <Section title="Contributions" description="Commits, issues, pull requests and reviews">
        <QueryGate queries={[contrib, yearData]} what="your contributions">
        <Panel>
          <PanelHeader
            title="Activity"
            description={
              yearData.data
                ? `${comma(yearData.data.total_contributions)} contributions in ${activeYear}`
                : "Every day you contributed"
            }
            action={
              availableYears.length > 1 && (
                <Tabs value={String(activeYear)} onValueChange={(v) => setYear(Number(v))} className="max-w-full min-w-0">
                  <TabsList className="max-w-full overflow-x-auto">
                    {availableYears.map((y) => (
                      <TabsTrigger key={y} value={String(y)}>
                        {y}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
              )
            }
          />
          <ContributionHeatmap weeks={yearData.data?.weeks} loading={contrib.isLoading || yearData.isLoading} />
        </Panel>
        </QueryGate>
        <QueryGate queries={[insights]} what="your contribution rhythm" compact>
          <RhythmPanel data={insights.data} loading={insights.isLoading} />
        </QueryGate>
      </Section>

      <Section title="Standing" description="Where you rank on GitHub. Ranks are counted with GitHub search, so close, not exact">
        <QueryGate queries={[pulse]} what="your ranks" compact>
          <StandingStrip recap={pulse.data} loading={pulse.isLoading} />
        </QueryGate>
      </Section>

      <Section title="Needs attention" description="What is waiting on you, and what could use a tidy-up">
        <QueryGate queries={[attention]} what="what needs your attention">
          <OpenWorkStrip data={attention.data} loading={attention.isLoading} />
        </QueryGate>
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <QueryGate queries={[attention]} what="issues and pull requests waiting on you" compact>
            <AttentionPanel data={attention.data} loading={attention.isLoading} />
          </QueryGate>
          <QueryGate queries={[repos]} what="repository upkeep" compact>
            <HygienePanel data={repos.data?.hygiene} loading={repos.isLoading} />
          </QueryGate>
        </div>
      </Section>

    </div>
  );
}

/** A titled group of panels: a heading row (with an optional control on the right)
 * over a hairline, then its panels. */
function Section({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = `section-${title.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <section aria-labelledby={id} className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 border-b border-hairline pb-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 id={id} className="text-[15px] font-semibold text-ink">
            {title}
          </h2>
          {description && <p className="text-[12.5px] text-ink-3">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}
