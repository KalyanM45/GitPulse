"use client";

import {
  BookMarked,
  Eye,
  GitCommitHorizontal,
  GitPullRequest,
  MessageSquare,
  Star,
  UserRound,
  Users,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";

import { AttentionPanel, HygienePanel, OpenWorkStrip } from "@/components/dashboard/health";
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
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { PageHeading, Skeleton } from "@/components/ui/primitives";
import { comma, dayLabel } from "@/lib/format";
import { useBasePath } from "@/lib/paths";
import type { InsightRange } from "@/lib/types";
import {
  useAttention,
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
  const contrib = useContributions();
  // One range for the whole page: every figure and chart that can follow it does.
  // (Referrers and popular pages can't: GitHub keeps only 14 days of them.)
  const [range, setRange] = useState<InsightRange>(30);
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

  const t = attention.data?.totals;
  const pv = ins?.profile_views;
  // Eight cards in two even rows: reach over the chosen range, then what needs doing now.
  const kpis: Kpi[] = [
    {
      label: "Followers",
      value: ins?.audience.total,
      icon: Users,
      sub: ins
        ? ins.audience.tracking_since
          ? `${signed(ins.audience.net)} ${within}`
          : "Changes tracked from your first sync"
        : undefined,
    },
    {
      label: "Stars",
      value: ins?.stars.total ?? repos.data?.total_stars,
      icon: Star,
      sub: ins ? `+${comma(ins.stars.gained)} ${within}` : undefined,
    },
    {
      label: "Repository views",
      value: ins?.traffic.views,
      icon: Eye,
      sub: ins
        ? ins.traffic.views_change != null
          ? `${ins.traffic.views_change >= 0 ? "+" : "−"}${Math.abs(Math.round(ins.traffic.views_change * 100))}% vs the ${range} days before`
          : `${comma(ins.traffic.clones)} clones ${within}`
        : undefined,
    },
    {
      label: "Profile views",
      value: pv?.tracking_since ? pv.gained : undefined,
      icon: UserRound,
      sub: pv
        ? pv.tracking_since
          ? `${within}${pv.total != null ? ` · ${comma(pv.total)} all time` : ""}`
          : "Add a view counter to your README"
        : undefined,
    },
    {
      label: "Contributions",
      value: ins?.rhythm.contributions,
      icon: GitCommitHorizontal,
      sub: ins ? `on ${comma(ins.rhythm.active_days)} days ${within}` : undefined,
    },
    {
      label: "Needs your reply",
      value: t?.waiting,
      icon: MessageSquare,
      tone: t && t.waiting > 0 ? "negative" : "positive",
      sub: t ? (t.waiting ? "Issues and PRs waiting on you" : "Nobody is waiting on you") : undefined,
    },
    {
      label: "Open pull requests",
      value: t?.open_prs,
      icon: GitPullRequest,
      sub: t ? (t.bot_prs_open ? `${comma(t.bot_prs_open)} from bots` : `${comma(t.open_issues)} open issues`) : undefined,
    },
    {
      label: "Repositories",
      value: repos.data?.total_repos,
      icon: BookMarked,
      sub: repos.data
        ? `${comma(repos.data.public_repos)} public · ${comma(repos.data.private_repos)} private`
        : undefined,
    },
  ];

  const r = insights.data?.range;

  return (
    <div className="space-y-14">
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

      <div className="space-y-6">
        <KpiGrid fourUp kpis={kpis} loading={insights.isLoading || repos.isLoading || attention.isLoading} />
        <HighlightsPanel data={ins} loading={insights.isLoading} />
      </div>

      <Section title="Needs attention" description="What is waiting on you, and what could use a tidy-up">
        <OpenWorkStrip data={attention.data} loading={attention.isLoading} />
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <AttentionPanel data={attention.data} loading={attention.isLoading} />
          <HygienePanel data={repos.data?.hygiene} loading={repos.isLoading} />
        </div>
      </Section>

      <Section title="Trends" description={`How things moved ${within}`}>
        <TrendsPanels
          data={insights.data}
          loading={insights.isLoading}
          updating={insights.isPlaceholderData && insights.isFetching}
        />
      </Section>

      <Section title="Repositories" description="What you own, what people read and how they find it">
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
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
          <Panel>
            <PanelHeader title="Languages" description="Your repositories by main language. Forks left out." />
            <LanguageDonut by="count" languages={repos.data?.primary_languages} loading={repos.isLoading} />
          </Panel>
        </div>
        <SourcesPanels data={insights.data} loading={insights.isLoading} />
      </Section>

      <Section title="Contributions" description="Commits, issues, pull requests and reviews">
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
                <Tabs value={String(activeYear)} onValueChange={(v) => setYear(Number(v))}>
                  <TabsList>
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
        <RhythmPanel data={insights.data} loading={insights.isLoading} />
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
    <section aria-labelledby={id} className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b border-hairline pb-4">
        <div className="space-y-1">
          <h2 id={id} className="text-[19px] font-semibold tracking-tight text-ink">
            {title}
          </h2>
          {description && <p className="text-[13px] text-ink-3">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}
