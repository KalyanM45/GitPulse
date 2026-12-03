"use client";

import { AnimatePresence, motion } from "framer-motion";
import type { SyncJob } from "@/lib/auth";

/** Where a running sync is: the step (of how many), how far into it, and overall. */
function progressOf(job: SyncJob | null | undefined) {
  const running = job?.status === "running";
  const steps = job?.steps ?? [];
  const stepIndex = running ? steps.findIndex((s) => s.id === job?.step) : -1;
  const detail = running && job?.detail && job.detail.total > 0 ? job.detail : null;
  const within = detail ? detail.done / detail.total : 0;
  const overall = steps.length && stepIndex >= 0 ? (stepIndex + within) / steps.length : 0;
  return { steps, stepIndex, step: stepIndex >= 0 ? steps[stepIndex] : undefined, detail, overall };
}

/**
 * The running sync, as text in the top bar beside the Sync button: what it is
 * syncing and, during the repositories step, "N / total" and the repository being
 * fetched right now. Always shown while a sync runs; nothing to close.
 */
export function SyncStatusText({ job }: { job: SyncJob | null | undefined }) {
  const { steps, stepIndex, step, detail, overall } = progressOf(job);

  return (
    <div className="hidden w-[16rem] min-w-0 items-center sm:flex" role="status" aria-live="polite">
      <div className="min-w-0 flex-1 leading-tight">
        <div className="flex items-baseline justify-between gap-3">
          <span className="truncate text-[12px] font-medium text-ink-2">
            {step ? `Syncing ${step.label.toLowerCase()}` : "Starting sync…"}
          </span>
          <span className="shrink-0 text-[12px] text-ink-3 tabular-nums">
            {detail ? (
              <>
                <span className="font-medium text-ink">{detail.done + 1}</span> / {detail.total}
              </>
            ) : step ? (
              `${Math.round(overall * 100)}%`
            ) : null}
          </span>
        </div>
        <div className="mt-0.5 h-4 overflow-hidden text-[11.5px] text-ink-3">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.p
              key={detail?.item ?? step?.id ?? "start"}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2 }}
              className="truncate"
            >
              {detail ? (
                <>
                  Fetching <span className="font-mono text-ink-2">{detail.item}</span>
                </>
              ) : step ? (
                `Step ${stepIndex + 1} of ${steps.length}`
              ) : (
                "Connecting to GitHub"
              )}
            </motion.p>
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}

/** The line along the bottom of the top bar: fills with overall progress, with a
 * bright segment racing across it so it reads as working even between updates. */
export function SyncLine({ job }: { job: SyncJob | null | undefined }) {
  const { step, overall } = progressOf(job);
  return (
    <div className="sync-line" role="progressbar" aria-label={step ? `Syncing ${step.label}` : "Syncing"}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(overall * 100)}>
      <div className="sync-line-fill" style={{ width: `${Math.max(overall * 100, 2)}%` }} />
    </div>
  );
}
