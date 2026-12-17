"use client";

import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Github, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { formatDateTime, relativeTime } from "@/lib/format";
import { keys } from "@/lib/hooks";
import { useBasePath } from "@/lib/paths";

const DISMISS_KEY = "gitpulse:sync-failed-dismissed";

/**
 * Says so when the account's last sync failed, wherever it was started (the
 * schedule included), so a sync that broke while you were away isn't silent.
 * The toast covers the sync you watch; this stays until the next good sync or
 * until dismissed (per failure: a new failure shows again).
 */
export function SyncFailedNotice() {
  const demo = useBasePath() !== "";  // the demo or a shared page
  // Shares the Topbar's sync-status query (same key); it does the polling.
  const { data } = useQuery({
    queryKey: keys.syncStatus,
    queryFn: ({ signal }) => api.syncStatus(signal),
    enabled: !demo,
  });
  const job = data?.job;
  const failedAt = job?.status === "failed" ? (job.finished_at ?? "unknown") : null;

  const [dismissed, setDismissed] = useState<string | null>(null);
  useEffect(() => {
    try {
      setDismissed(localStorage.getItem(DISMISS_KEY));
    } catch {
      /* storage blocked: just show it */
    }
  }, []);

  if (demo || !failedAt || dismissed === failedAt) return null;

  const reconnect = /reconnect/i.test(job?.error ?? "") || /token|revoked|auth/i.test(job?.error_code ?? "");
  const dismiss = () => {
    setDismissed(failedAt);
    try {
      localStorage.setItem(DISMISS_KEY, failedAt);
    } catch {
      /* fine */
    }
  };

  return (
    <div
      role="alert"
      className="mb-6 flex flex-wrap items-start gap-x-4 gap-y-3 rounded-card border border-warning/25 bg-warning/[0.06] px-5 py-4"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] font-medium text-ink">
          The last sync didn&apos;t finish
          {job?.finished_at && (
            <span className="font-normal text-ink-3" title={formatDateTime(job.finished_at)}>
              {" "}
              · {relativeTime(job.finished_at)}
            </span>
          )}
        </p>
        <p className="mt-1 text-[13px] leading-relaxed break-words text-ink-3">
          {job?.error || "Something interrupted it."}{" "}
          {data?.last_sync_at
            ? `What you see is from the last good sync, ${relativeTime(data.last_sync_at)}.`
            : "Nothing has been synced yet."}{" "}
          {reconnect ? "" : "It tries again at the next scheduled sync."}
        </p>
      </div>
      <div className="flex items-center gap-2">
        {reconnect && (
          <Button asChild size="sm" variant="primary" className="gap-1.5">
            <Link href="/connect">
              <Github className="size-3.5" /> Reconnect GitHub
            </Link>
          </Button>
        )}
        <Button size="icon" variant="ghost" className="size-8" onClick={dismiss} aria-label="Dismiss">
          <X className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}
