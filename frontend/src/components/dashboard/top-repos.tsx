"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { Empty } from "@/components/ui/empty";
import { Badge, Skeleton } from "@/components/ui/primitives";
import { Tooltip } from "@/components/ui/overlays";
import { comma, languageColor } from "@/lib/format";
import { useBasePath } from "@/lib/paths";
import type { RepoSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Headed table on one grid template shared by the header and every row, so the
 * columns stay aligned. Only "Private" is flagged: public is the normal case.
 */
const GRID = "grid grid-cols-[minmax(0,1fr)_64px] items-center gap-4 sm:grid-cols-[minmax(0,1fr)_72px_72px_72px]";

function Head({ children, right, className }: { children: React.ReactNode; right?: boolean; className?: string }) {
  return (
    <div
      role="columnheader"
      className={cn(
        "text-[10px] font-medium tracking-wider text-ink-3 uppercase",
        right && "text-right",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function TopRepos({
  repos,
  loading,
}: {
  repos: RepoSummary[] | undefined;
  loading?: boolean;
}) {
  const base = useBasePath();
  if (loading) {
    return (
      <div className="space-y-1 px-4 pb-4">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-12" />
        ))}
      </div>
    );
  }

  if (!repos?.length) {
    return (
      <Empty art="list" title="No repositories yet">
        Create one on GitHub and it shows here after the next sync.
      </Empty>
    );
  }

  const rows = repos.slice(0, 6);

  return (
    <div className="overflow-x-auto px-4 pb-4">
      <div role="table" className="sm:min-w-[460px]">
        <div role="row" className={cn(GRID, "border-b border-hairline px-3 pb-2.5")}>
          <Head>Repository</Head>
          <Head right>Stars</Head>
          <Head right className="hidden sm:block">Watchers</Head>
          <Head right className="hidden sm:block">Commits</Head>
        </div>

        <div role="rowgroup">
          {rows.map((r) => (
            /* Rows open the repository's own page. */
            <div
              key={r.name}
              role="row"
              className={cn(
                GRID,
                "group relative border-b border-hairline px-3 py-2.5 transition-colors last:border-b-0 hover:bg-white/[0.025]",
                "has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-offset-[-2px] has-[a:focus-visible]:outline-indigo-lift",
              )}
            >
              <div role="cell" className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <Link href={`${base}/repositories/${encodeURIComponent(r.name)}`} className="flex min-w-0 outline-none after:absolute after:inset-0 after:content-['']">
                    <span className="truncate text-[13px] font-medium text-ink">{r.name}</span>
                  </Link>
                  {r.is_private && <Badge tone="warning">Private</Badge>}
                  <ChevronRight className="size-3.5 shrink-0 text-ink-3 opacity-0 transition-opacity group-hover:opacity-100" />
                </div>
                {r.language && (
                  <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-ink-3">
                    <span className="size-2 rounded-full" style={{ background: languageColor(r.language) }} aria-hidden />
                    {r.language}
                  </span>
                )}
              </div>

              <span role="cell" className="tnum text-right text-[12.5px] text-ink-2">{comma(r.stars)}</span>
              <span role="cell" className="tnum hidden text-right text-[12.5px] text-ink-3 sm:block">{comma(r.watchers)}</span>
              {/* All-time commits. commits_last_year is only the last 52 weeks —
                  showing it here made a 52-commit repo read as "9". */}
              <Tooltip content={`${comma(r.commits_last_year)} in the last year`}>
                {/* Above the row's link, so its tooltip still opens on hover. */}
                <span role="cell" className="tnum relative z-10 hidden cursor-default text-right text-[12.5px] text-ink-3 sm:block">{comma(r.commits_total)}</span>
              </Tooltip>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
