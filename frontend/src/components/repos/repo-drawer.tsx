"use client";

import {
  ExternalLink,
  Eye,
  GitBranch,
  GitCommitHorizontal,
  GitFork,
  Star,
  Users,
} from "lucide-react";
import { StarHistory } from "@/components/dashboard/charts";
import { Button } from "@/components/ui/button";
import { Dialog, DrawerContent } from "@/components/ui/overlays";
import { Badge } from "@/components/ui/primitives";
import { bytes, comma, durationLabel, formatDate, languageColor, relativeTime } from "@/lib/format";
import { ErrorState } from "@/components/ui/error-state";
import { useStarHistory } from "@/lib/hooks";
import type { Repo } from "@/lib/types";

function Stat({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof Star;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-xl border border-hairline bg-white/[0.03] p-3.5">
      <div className="flex items-center gap-1.5 text-ink-3">
        <Icon className="size-3" />
        <span className="text-[10px] font-medium tracking-wide uppercase">{label}</span>
      </div>
      <p className="tnum mt-1.5 text-lg font-semibold text-ink">{value}</p>
    </div>
  );
}

function Row({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: "warning";
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
      <dt className="text-ink-3">{label}</dt>
      <dd className={tone === "warning" ? "tnum font-medium text-warning" : "tnum font-medium text-ink"}>
        {value}
        {hint && <span className="ml-1.5 font-normal text-ink-3">{hint}</span>}
      </dd>
    </div>
  );
}

export function RepoDrawer({ repo, onClose }: { repo: Repo | null; onClose: () => void }) {
  const { data: stars, isLoading, isError, error, refetch } = useStarHistory(repo?.name ?? null);

  const langs = repo
    ? Object.entries(repo.languages).sort((a, b) => b[1] - a[1]).slice(0, 6)
    : [];
  const langTotal = langs.reduce((s, [, v]) => s + v, 0);

  return (
    <Dialog open={!!repo} onOpenChange={(o) => !o && onClose()}>
      {repo && (
        <DrawerContent title={repo.name} description={repo.description || "No description"}>
          <div className="space-y-6 p-6">
            <div className="flex flex-wrap gap-2">
              {repo.is_private && <Badge tone="warning">Private</Badge>}
              {repo.is_fork && <Badge tone="neutral">Fork</Badge>}
              {repo.is_archived && <Badge tone="neutral">Archived</Badge>}
              {repo.topics.slice(0, 4).map((t) => (
                <Badge key={t} tone="brand">
                  {t}
                </Badge>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <Stat icon={Star} label="Stars" value={comma(repo.stars)} />
              <Stat icon={GitFork} label="Forks" value={comma(repo.forks)} />
              <Stat icon={GitCommitHorizontal} label="Commits" value={comma(repo.commits_total)} />
              <Stat icon={GitBranch} label="Branches" value={comma(repo.branches)} />
              <Stat
                icon={Eye}
                label={`Views (${repo.traffic_days_recorded}d)`}
                value={comma(repo.views_all_time)}
              />
              <Stat icon={Users} label="Watchers" value={comma(repo.watchers)} />
            </div>

            {repo.health_synced_at && (
              <div>
                <h3 className="mb-3 text-[13px] font-semibold text-ink">Issues, pull requests & releases</h3>
                <dl className="divide-y divide-hairline rounded-xl border border-hairline bg-white/[0.02] text-[12.5px]">
                  <Row label="Open issues" value={comma(repo.open_issues_only ?? 0)} />
                  <Row
                    label="Open pull requests"
                    value={comma(repo.open_prs ?? 0)}
                    hint={repo.bot_prs_open ? `${comma(repo.bot_prs_open)} from bots` : undefined}
                  />
                  <Row
                    label="Waiting for your reply"
                    value={comma(repo.waiting_count ?? 0)}
                    tone={repo.waiting_count ? "warning" : undefined}
                  />
                  <Row label="Typical time to close an issue" value={durationLabel(repo.median_issue_close_hours)} />
                  <Row label="Typical time to merge a PR" value={durationLabel(repo.median_pr_merge_hours)} />
                  <Row
                    label="Latest release"
                    value={
                      repo.latest_release ? (
                        <a href={repo.latest_release.url} target="_blank" rel="noreferrer" className="hover:text-indigo-lift">
                          {repo.latest_release.tag}
                        </a>
                      ) : (
                        "None"
                      )
                    }
                    hint={repo.latest_release?.published_at ? relativeTime(repo.latest_release.published_at) : undefined}
                  />
                  {!!repo.releases_count && (
                    <Row
                      label="Release downloads"
                      value={comma(repo.release_downloads ?? 0)}
                      hint={`${comma(repo.releases_count)} releases`}
                    />
                  )}
                  <Row
                    label="License"
                    value={repo.license || "None"}
                    tone={!repo.license && !repo.is_private ? "warning" : undefined}
                  />
                </dl>
              </div>
            )}

            <div>
              <h3 className="mb-3 text-[13px] font-semibold text-ink">Star history</h3>
              {isError && !stars ? (
                <ErrorState compact error={error} what="star history" onRetry={() => refetch()} className="px-0" />
              ) : (
                <StarHistory points={stars} loading={isLoading} />
              )}
            </div>

            {langs.length > 0 && (
              <div>
                <h3 className="mb-3 text-[13px] font-semibold text-ink">Languages</h3>
                {/* Composition bar — 2px gaps so segments never touch. */}
                <div className="flex h-2 gap-0.5 overflow-hidden rounded-full">
                  {langs.map(([name, v]) => (
                    <span
                      key={name}
                      style={{
                        width: `${(v / langTotal) * 100}%`,
                        background: languageColor(name),
                      }}
                    />
                  ))}
                </div>
                <ul className="mt-3 space-y-1.5">
                  {langs.map(([name, v]) => (
                    <li key={name} className="flex items-center gap-2.5 text-[12px]">
                      <span
                        className="size-2.5 rounded-full"
                        style={{ background: languageColor(name) }}
                        aria-hidden
                      />
                      <span className="text-ink-2">{name}</span>
                      <span className="tnum ml-auto text-ink-3">
                        {((v / langTotal) * 100).toFixed(1)}% · {bytes(v)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {repo.referrers.length > 0 && (
              <div>
                <h3 className="mb-3 text-[13px] font-semibold text-ink">Top referrers</h3>
                <ul className="space-y-1.5">
                  {repo.referrers.slice(0, 5).map((r) => (
                    <li
                      key={r.referrer}
                      className="flex items-center justify-between text-[12px]"
                    >
                      <span className="truncate text-ink-2">{r.referrer}</span>
                      <span className="tnum shrink-0 text-ink-3">
                        {comma(r.count)} · {comma(r.uniques)} unique
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex items-center justify-between border-t border-hairline pt-5">
              <span className="text-[12px] text-ink-3">
                Created {formatDate(repo.created_at)}
              </span>
              <Button asChild variant="secondary" size="sm">
                <a href={repo.html_url} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="size-3.5" />
                  Open on GitHub
                </a>
              </Button>
            </div>
          </div>
        </DrawerContent>
      )}
    </Dialog>
  );
}
