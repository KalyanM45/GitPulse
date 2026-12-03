"use client";

import { AnimatePresence, motion } from "framer-motion";
import { FolderGit2, RefreshCw, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { SyncJob } from "@/lib/auth";
import { cn } from "@/lib/utils";

/**
 * The running sync, in a small panel under the top bar: which step it is on, and
 * while it fetches repositories, how many of how many and which one right now.
 * Shown for any sync of this account (the Sync button, someone else sharing the
 * account, or the schedule). Closing it hides it until the next sync.
 */
export function SyncProgress({ job, pending }: { job: SyncJob | null | undefined; pending: boolean }) {
  const running = job?.status === "running";
  const startedAt = job?.started_at ?? null;
  const [closedFor, setClosedFor] = useState<string | null | undefined>(undefined);
  const show = (running || pending) && closedFor !== (startedAt ?? "pending");

  // A new sync opens the panel again.
  useEffect(() => {
    if (!running && !pending) setClosedFor(undefined);
  }, [running, pending]);

  const steps = job?.steps ?? [];
  const stepIndex = running ? steps.findIndex((s) => s.id === job?.step) : -1;
  const step = stepIndex >= 0 ? steps[stepIndex] : undefined;
  const detail = running ? job?.detail : null;

  // Overall progress: whole steps done, plus how far into the current one.
  const within = detail && detail.total > 0 ? detail.done / detail.total : 0;
  const overall = steps.length && stepIndex >= 0 ? (stepIndex + within) / steps.length : 0;
  const repoPct = detail && detail.total > 0 ? Math.round((detail.done / detail.total) * 100) : 0;

  return (
    <AnimatePresence>
      {show && (
        <motion.div
          key="sync-progress"
          initial={{ opacity: 0, y: -8, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.98 }}
          transition={{ type: "spring", stiffness: 360, damping: 30 }}
          role="status"
          aria-live="polite"
          className={cn(
            "fixed top-[4.5rem] right-4 z-30 w-[min(22rem,calc(100vw-2rem))] lg:right-8",
            "rounded-2xl border border-hairline bg-surface/85 p-4 shadow-2xl backdrop-blur-2xl",
          )}
        >
          {/* Header: what is happening, which step of how many. */}
          <div className="flex items-center gap-2.5">
            <span className="flex size-7 items-center justify-center rounded-lg bg-indigo-2/15 text-indigo-lift">
              <RefreshCw className="size-3.5 animate-spin [animation-duration:1.6s]" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] leading-tight font-medium text-ink">Syncing with GitHub</p>
              <p className="truncate text-[12px] leading-tight text-ink-3">
                {step ? (
                  <>
                    {step.label}
                    <span className="text-ink-3/70"> · step {stepIndex + 1} of {steps.length}</span>
                  </>
                ) : (
                  "Starting…"
                )}
              </p>
            </div>
            <button
              onClick={() => setClosedFor(startedAt ?? "pending")}
              aria-label="Hide sync progress"
              className="flex size-7 items-center justify-center rounded-lg text-ink-3 transition hover:bg-glass hover:text-ink"
            >
              <X className="size-3.5" />
            </button>
          </div>

          {/* Steps as segments: done, current, still to come. */}
          {steps.length > 0 && (
            <div className="mt-3 flex gap-1" aria-hidden>
              {steps.map((s, i) => (
                <div key={s.id} className="h-1 flex-1 overflow-hidden rounded-full bg-hairline">
                  <div
                    className={cn(
                      "h-full rounded-full bg-gradient-to-r from-indigo-2 to-sky transition-[width] duration-700 ease-out",
                      i === stepIndex && !detail && "animate-pulse",
                    )}
                    style={{
                      width: i < stepIndex ? "100%" : i === stepIndex ? (detail ? `${repoPct}%` : "45%") : "0%",
                    }}
                  />
                </div>
              ))}
            </div>
          )}

          {/* Repositories: N of total, a bar, and the one being fetched now. */}
          {detail && detail.total > 0 && (
            <div className="mt-3.5 rounded-xl border border-hairline bg-glass p-3">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[12px] text-ink-3">Repositories</span>
                <span className="text-[12px] text-ink-2 tabular-nums">
                  <span className="font-medium text-ink">{detail.done + 1}</span> / {detail.total}
                  <span className="ml-2 text-ink-3">{repoPct}%</span>
                </span>
              </div>
              <div
                className="mt-2 h-1.5 overflow-hidden rounded-full bg-hairline"
                role="progressbar"
                aria-label="Repositories fetched"
                aria-valuemin={0}
                aria-valuemax={detail.total}
                aria-valuenow={detail.done}
              >
                <div
                  className="shimmer h-full rounded-full bg-gradient-to-r from-indigo-2 via-violet to-sky transition-[width] duration-700 ease-out"
                  style={{ width: `${Math.max(repoPct, 2)}%` }}
                />
              </div>
              <AnimatePresence mode="wait" initial={false}>
                <motion.p
                  key={detail.item}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18 }}
                  className="mt-2 flex items-center gap-1.5 text-[12px] text-ink-2"
                >
                  <FolderGit2 className="size-3.5 shrink-0 text-indigo-lift" />
                  <span className="text-ink-3">Fetching</span>
                  <span className="truncate font-mono text-ink">{detail.item}</span>
                </motion.p>
              </AnimatePresence>
            </div>
          )}

          <p className="mt-3 text-[11px] text-ink-3">
            {Math.round(overall * 100)}% overall · you can keep using GitPulse meanwhile.
          </p>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
