"use client";

import { AnimatePresence, motion } from "framer-motion";
import type { SyncJob, SyncQueue } from "@/lib/auth";

/** How long until a sync waiting in line should start, in words. Rounded up to
 * the minute: "any moment now", "about 7 min", "about 1 h 20 min". */
export function waitLabel(queue: SyncQueue | null | undefined, now = Date.now()): string {
  const at = queue ? new Date(queue.estimated_start_at).getTime() : NaN;
  if (!Number.isFinite(at)) return "Starting soon";
  const min = Math.ceil((at - now) / 60_000);
  if (min <= 1) return "Starting any moment now";
  if (min < 60) return `Starts in about ${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `Starts in about ${h} h${m ? ` ${m} min` : ""}`;
}

/** Share of a sync's time each step takes, measured on real syncs: the repositories
 * (several GitHub calls per repository) are most of it; follower details ~20 s,
 * followers and following ~15 s, contributions a few seconds, ranks ~20 s once a day. Unknown steps count as 1. */
const STEP_WEIGHT: Record<string, number> = {
  profile: 1, followers: 4, following: 1, repos: 75, health: 6, cards: 12, contributions: 4, ranks: 6,
};

/** Where a running sync is: the step (of how many), how far into it, and the share
 * of the whole sync done (0–1), weighted by how long each step takes. */
export function progressOf<D extends { done: number; total: number }>(
  job: { status: string; step?: string | null; steps?: SyncJob["steps"]; detail?: D | null } | null | undefined,
) {
  const running = job?.status === "running";
  const steps = job?.steps ?? [];
  const stepIndex = running ? steps.findIndex((s) => s.id === job?.step) : -1;
  const detail = running && job?.detail && job.detail.total > 0 ? job.detail : null;
  // detail.done counts repositories finished (the one in `item` is still being fetched).
  const within = detail ? Math.min(detail.done / detail.total, 1) : 0;
  const w = (id: string) => STEP_WEIGHT[id] ?? 1;
  const total = steps.reduce((sum, s) => sum + w(s.id), 0);
  const before = steps.slice(0, Math.max(stepIndex, 0)).reduce((sum, s) => sum + w(s.id), 0);
  // Never 100% while running: that is only for a sync that has finished.
  const overall = total && stepIndex >= 0 ? Math.min((before + within * w(steps[stepIndex].id)) / total, 0.99) : 0;
  return { steps, stepIndex, step: stepIndex >= 0 ? steps[stepIndex] : undefined, detail, overall };
}

/**
 * The running sync, as text in the top bar beside the Sync button: what it is
 * syncing and, during the repositories step, "N / total" and the repository being
 * fetched right now. Always shown while a sync runs; nothing to close.
 */
export function SyncStatusText({ job }: { job: SyncJob | null | undefined }) {
  const { steps, stepIndex, step, detail, overall } = progressOf(job);

  if (job?.status === "queued") {
    const place = job.queue?.position;
    return (
      <div className="hidden w-[16rem] min-w-0 items-center sm:flex" role="status" aria-live="polite">
        <div className="min-w-0 flex-1 leading-tight">
          <div className="flex items-baseline justify-between gap-3">
            <span className="truncate text-[12px] font-medium text-ink-2">Waiting for a free slot</span>
            {place ? (
              <span className="shrink-0 text-[12px] text-ink-3 tabular-nums">
                <span className="font-medium text-ink">#{place}</span> in line
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 truncate text-[11.5px] text-ink-3">{waitLabel(job.queue)}</p>
        </div>
      </div>
    );
  }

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
                <span className="font-medium text-ink">{detail.done}</span> / {detail.total}
                <span className="ml-1.5">· {Math.round(overall * 100)}%</span>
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
 * bright segment racing across it so it reads as working even between updates.
 * `complete` shows it full, for the moment after a sync finishes. */
export function SyncLine({ job, complete = false }: { job: SyncJob | null | undefined; complete?: boolean }) {
  const { step, overall } = progressOf(job);
  const pct = complete ? 100 : Math.max(overall * 100, 2);
  return (
    <div className={complete ? "sync-line sync-line-done" : "sync-line"} role="progressbar"
      aria-label={complete ? "Sync complete" : step ? `Syncing ${step.label}` : "Syncing"}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
      <div className="sync-line-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}
