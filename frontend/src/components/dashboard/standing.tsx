"use client";

import { Tooltip } from "@/components/ui/overlays";
import { Skeleton } from "@/components/ui/primitives";
import { comma, formatDate } from "@/lib/format";
import type { PulseRecap } from "@/lib/types";
import { cn } from "@/lib/utils";

/* ── GitHub rank ─────────────────────────────────────────────────────────────
   The grade developers know from profile READMEs (S, A+ … C). Each figure is
   scored against a typical developer's (the median), weighted, and the result is
   read as a percentile: S is the top 1%. Commits, PRs, issues and reviews are this
   year's; stars and followers are totals. */

const expCdf = (x: number) => 1 - 2 ** -x;
const logCdf = (x: number) => x / (1 + x);
const LEVELS = ["S", "A+", "A", "A-", "B+", "B", "B-", "C+", "C"];
const THRESHOLDS = [1, 12.5, 25, 37.5, 50, 62.5, 75, 87.5, 100];

export function githubGrade(f: { commits: number; prs: number; issues: number; reviews: number; stars: number; followers: number }) {
  const parts: [number, number][] = [
    [2, expCdf(f.commits / 250)],
    [3, expCdf(f.prs / 50)],
    [1, expCdf(f.issues / 25)],
    [1, expCdf(f.reviews / 2)],
    [4, logCdf(f.stars / 50)],
    [1, logCdf(f.followers / 10)],
  ];
  const weight = parts.reduce((s, [w]) => s + w, 0);
  const score = parts.reduce((s, [w, v]) => s + w * v, 0) / weight;
  const percentile = (1 - score) * 100;
  const level = LEVELS[THRESHOLDS.findIndex((t) => percentile <= t)] ?? "C";
  return { level, percentile };
}

/** "Top 0.4%": never "Top 0%", and whole numbers past 10%. */
function topShare(rank: number, of: number) {
  const pct = Math.max(0.01, (rank / of) * 100);
  return `Top ${pct < 1 ? pct.toFixed(pct < 0.1 ? 2 : 1) : Math.round(pct)}%`;
}

function hourLabel(h: number) {
  const suffix = h < 12 ? "AM" : "PM";
  return `${h % 12 || 12} ${suffix}`;
}

function years(since: string) {
  const y = (Date.now() - new Date(since).getTime()) / (365.25 * 24 * 3600 * 1000);
  return y < 1 ? "Less than a year" : `${Math.floor(y)} ${Math.floor(y) === 1 ? "year" : "years"}`;
}

interface Cell {
  label: string;
  value: string;
  sub?: string;
  hint: string;
}

function cells(r: PulseRecap): Cell[] {
  const out: Cell[] = [];
  const c = r.contributions;
  const followers = r.ranks?.followers?.count ?? r.audience?.followers ?? 0;
  if (c) {
    const g = githubGrade({
      commits: c.commits,
      prs: c.prs,
      issues: c.issues,
      reviews: c.reviews,
      stars: r.stars?.total ?? 0,
      followers,
    });
    out.push({
      label: "GitHub rank",
      value: g.level,
      sub: `Top ${Math.max(1, Math.round(g.percentile))}% of developers`,
      hint: `The S to C grade from profile READMEs, scored from ${r.year}'s commits, pull requests, issues and reviews and your total stars and followers.`,
    });
  }
  const f = r.ranks?.followers;
  if (f) {
    const local = f.country ? `#${comma(f.country.rank)} in ${f.country.name}` : null;
    const region = f.region ? `#${comma(f.region.rank)} in ${f.region.name}` : null;
    out.push({
      label: "Followers rank",
      value: `#${comma(f.world)}`,
      sub: [topShare(f.world, f.users), region ?? local].filter(Boolean).join(" · "),
      hint: `Your place among ${comma(f.users)} GitHub accounts by followers (${comma(f.count)}).${local && region ? ` ${local}.` : ""} Counted with GitHub search, so close, not exact.`,
    });
  }
  const repo = r.ranks?.repo;
  if (repo) {
    out.push({
      label: "Top repository rank",
      value: `#${comma(repo.world)}`,
      sub: [repo.name, repo.language && `#${comma(repo.language.rank)} in ${repo.language.name}`].filter(Boolean).join(" · "),
      hint: `${repo.name}'s place among all public repositories by stars. Counted with GitHub search, so close, not exact.`,
    });
  }
  const a = r.account;
  if (a) {
    out.push({
      label: "On GitHub since",
      value: new Date(a.created_at).toLocaleDateString(undefined, { month: "short", year: "numeric" }),
      sub: `${years(a.created_at)} · account #${comma(a.id)}`,
      hint: `Joined ${formatDate(a.created_at)}. Account #${comma(a.id)} of about ${comma(a.newest_id)} on GitHub today.`,
    });
  }
  const hours = c?.hours;
  if (hours && hours.some((h) => h > 0)) {
    const peak = hours.indexOf(Math.max(...hours));
    const total = hours.reduce((s, h) => s + h, 0);
    out.push({
      label: "Most active hour",
      value: hourLabel(peak),
      sub: `${Math.round((hours[peak] / total) * 100)}% of ${r.year}'s commits`,
      hint: "The hour of the day most of your public commits land, in your own time zone.",
    });
  }
  return out;
}

/** Where you stand on GitHub: grade, ranks and account age, from the Year in Pulse data. */
export function StandingStrip({ recap, loading }: { recap: PulseRecap | undefined; loading?: boolean }) {
  if (loading || !recap) {
    return (
      <div className="grid gap-px overflow-hidden rounded-panel border border-hairline bg-hairline sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="bg-surface px-5 py-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-3 h-7 w-24" />
            <Skeleton className="mt-3 h-3 w-32" />
          </div>
        ))}
      </div>
    );
  }
  const list = cells(recap);
  if (!list.length) {
    return (
      <p className="rounded-panel border border-hairline bg-surface px-5 py-4 text-[13px] text-ink-3">
        Ranks fill in after the next sync.
      </p>
    );
  }
  return (
    <div
      className={cn(
        "grid gap-px overflow-hidden rounded-panel border border-hairline bg-hairline",
        "grid-cols-1 sm:grid-cols-2 sm:[&>*:last-child:nth-child(odd)]:col-span-2",
        "lg:grid-cols-[repeat(auto-fit,minmax(190px,1fr))] lg:[&>*:last-child:nth-child(odd)]:col-span-1",
      )}
    >
      {list.map((c) => (
        <div key={c.label} className="min-w-0 bg-surface px-5 py-4">
          <span className="text-[12.5px] text-ink-3">{c.label}</span>
          <Tooltip content={c.hint}>
            <p className="figure mt-2 w-fit max-w-full cursor-default truncate text-[26px] leading-none font-medium text-ink">{c.value}</p>
          </Tooltip>
          {c.sub && <p className="mt-2 truncate text-[12px] leading-snug text-ink-3">{c.sub}</p>}
        </div>
      ))}
    </div>
  );
}
