"use client";

import {
  BookMarked,
  Copy,
  Eye,
  GitCommitHorizontal,
  GitFork,
  Globe,
  // `Lock` alone collides with the DOM's Web Locks API type.
  Lock as LockIcon,
  Star,
  UserMinus,
  UserRoundCheck,
  Users,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";

import { ContributionHeatmap } from "@/components/dashboard/heatmap";
import { RangeTabs, RhythmPanel, SourcesPanels, TrendsPanels } from "@/components/dashboard/insights";
import { KpiGrid, type Kpi } from "@/components/dashboard/kpi";
import { TopRepos } from "@/components/dashboard/top-repos";
import { LastSynced } from "@/components/shell/topbar";
import { Panel, PanelHeader } from "@/components/ui/card";
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownTrigger,
} from "@/components/ui/overlays";
import { Button } from "@/components/ui/button";
import { PageHeading, Skeleton } from "@/components/ui/primitives";
import { comma, dayLabel } from "@/lib/format";
import { useBasePath } from "@/lib/paths";
import type { InsightRange } from "@/lib/types";
import {
  useContributionYear,
  useContributions,
  useFollowerStats,
  useInsights,
  useProfile,
  useReposOverview,
} from "@/lib/hooks";

/**
 * Recharts is ~120kB of the dashboard's JavaScript and neither of these charts is
 * visible on first paint — they sit below the KPI rows and the heatmap. Loading
 * them on their own chunk lets the numbers at the top render while the chart code
 * is still arriving. `ssr: false` because Recharts measures the DOM to size itself
 * and has nothing useful to render on the server anyway.
 */
const ContributionsByYear = dynamic(
  () => import("@/components/dashboard/charts").then((m) => m.ContributionsByYear),
  { ssr: false, loading: () => <Skeleton className="mx-6 mb-6 h-64" /> },
);
const LanguageDonut = dynamic(
  () => import("@/components/dashboard/charts").then((m) => m.LanguageDonut),
  { ssr: false, loading: () => <Skeleton className="mx-6 mb-6 h-64" /> },
);

export default function DashboardPage() {
  // "" on the real dashboard, "/demo" in the demo: keeps links in the same section.
  const base = useBasePath();
  const profile = useProfile();
  const stats = useFollowerStats();
  const repos = useReposOverview();
  const contrib = useContributions();
  const [range, setRange] = useState<InsightRange>(30);
  const insights = useInsights(range);

  // Default to the most recent year we actually have data for — not `new Date()`,
  // which would 404 in January before the first sync of the year.
  const availableYears = useMemo(
    () => (contrib.data?.years ?? []).map((y) => y.year).sort((a, b) => b - a),
    [contrib.data],
  );
  const [year, setYear] = useState<number | null>(null);
  const activeYear = year ?? availableYears[0];

  const yearData = useContributionYear(activeYear);

  const kpis: Kpi[] = [
    {
      label: "Followers",
      value: stats.data?.total_followers,
      icon: Users,
      tone: "brand",
      sub: "People following you",
    },
    {
      label: "Following",
      value: profile.data?.following,
      icon: UserRoundCheck,
      tone: "brand",
      sub: "Accounts you follow",
    },
    {
      label: "Lost followers",
      value: stats.data?.total_unfollowed_events,
      icon: UserMinus,
      tone: "negative",
      sub: "Unfollowed and not returned",
    },
  ];

  // Kept as its own row of three. Folding these into the audience row made six
  // cards, which wrapped and left "Private repos" orphaned on a line of its own.
  const countKpis: Kpi[] = [
    {
      label: "Repositories",
      value: repos.data?.total_repos,
      icon: BookMarked,
      tone: "brand",
      sub: "Owned by you",
    },
    {
      label: "Public repos",
      value: repos.data?.public_repos,
      icon: Globe,
      tone: "positive",
      sub: "Visible to everyone",
    },
    {
      label: "Private repos",
      value: repos.data?.private_repos,
      icon: LockIcon,
      tone: "negative",
      sub: "Visible only to you",
    },
  ];

  const repoKpis: Kpi[] = [
    {
      label: "Total stars",
      value: repos.data?.total_stars,
      icon: Star,
      tone: "brand",
      sub: repos.data ? `across ${comma(repos.data.total_repos)} repos` : undefined,
    },
    {
      label: "Forks",
      value: repos.data?.total_forks,
      icon: GitFork,
      sub: repos.data ? `${comma(repos.data.total_watchers)} watchers` : undefined,
    },
    {
      label: "Repository views",
      value: repos.data?.total_views,
      icon: Eye,
      // Say what the window actually is — this is accumulated history, not GitHub's 14 days.
      sub: repos.data
        ? `${comma(repos.data.total_views_unique)} unique · ${repos.data.traffic_days_recorded}d recorded`
        : undefined,
    },
    {
      label: "Clones",
      value: repos.data?.total_clones,
      icon: Copy,
      sub: repos.data ? `${comma(repos.data.total_clones_unique)} unique` : undefined,
    },
    {
      label: "Commits",
      value: repos.data?.total_commits,
      icon: GitCommitHorizontal,
      // All-time, with the last-52-weeks figure as context rather than as the headline.
      sub: repos.data
        ? `${comma(repos.data.total_commits_year)} in the last year`
        : undefined,
    },
  ];

  const r = insights.data?.range;

  return (
    <div className="space-y-14">
      <PageHeading
        title="Overview"
        description="Your audience, repositories and contribution history — all from the last sync."
        action={<LastSynced at={repos.data?.synced_at} />}
      />

      <Section title="Snapshot" description="Where things stand as of the last sync">
        <KpiGrid fourUp kpis={[...kpis, ...repoKpis]} loading={stats.isLoading || repos.isLoading} />
      </Section>

      <Section
        title="Trends"
        description={r ? `${dayLabel(r.start, true)} – ${dayLabel(r.end, true)}` : "How things moved over time"}
        action={<RangeTabs value={range} onChange={setRange} />}
      >
        <TrendsPanels
          data={insights.data}
          loading={insights.isLoading}
          updating={insights.isPlaceholderData && insights.isFetching}
        />
      </Section>

      <Section title="Repositories" description="What you own, what people read and how they find it">
        <KpiGrid kpis={countKpis} loading={repos.isLoading} />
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
            <PanelHeader title="Languages" description="Share of code across every repository you own" />
            <LanguageDonut languages={repos.data?.top_languages} loading={repos.isLoading} />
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
              availableYears.length > 0 && (
                <Dropdown>
                  <DropdownTrigger asChild>
                    <Button variant="secondary" size="sm">
                      {activeYear ?? "—"}
                    </Button>
                  </DropdownTrigger>
                  <DropdownContent>
                    {availableYears.map((y) => (
                      <DropdownItem key={y} onSelect={() => setYear(y)} selected={y === activeYear}>
                        {y}
                      </DropdownItem>
                    ))}
                  </DropdownContent>
                </Dropdown>
              )
            }
          />
          <ContributionHeatmap weeks={yearData.data?.weeks} loading={contrib.isLoading || yearData.isLoading} />
        </Panel>
        <RhythmPanel data={insights.data} loading={insights.isLoading} />
        <Panel>
          <PanelHeader title="Contributions by year" description="Split by commits, reviews, issues and pull requests" />
          <ContributionsByYear years={contrib.data?.years} loading={contrib.isLoading} />
        </Panel>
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
  const id = `section-${title.toLowerCase()}`;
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
