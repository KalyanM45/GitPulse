"use client";

/**
 * What a page shows when its data didn't load, so a failed request never sits
 * as a skeleton forever.
 *
 * - Nothing loaded: the section's panels give way to one calm notice that says
 *   what happened in plain words, whose side it is on, and offers Retry.
 * - Data from before, but the refresh failed: the data stays, with a one-line
 *   note above it saying how old it is.
 */

import type { UseQueryResult } from "@tanstack/react-query";
import { AlertTriangle, Clock, Lock, RefreshCw, ServerCrash, WifiOff } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Panel } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";
import { AuthApiError } from "@/lib/auth";
import { relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

type Kind = "offline" | "auth" | "plan" | "missing" | "busy" | "server" | "unknown";

export interface ErrorInfo {
  kind: Kind;
  title: string;
  detail: string;
  /** Worth trying again: the cause may pass on its own. */
  retry: boolean;
}

/** Turns any thrown error into words a person can act on. */
export function describeError(err: unknown, what = "this"): ErrorInfo {
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  const status = err instanceof ApiError || err instanceof AuthApiError ? err.status : err instanceof TypeError ? 0 : -1;
  // The server's own sentence, when it sent one (never the generic "Request failed (500)").
  const reason =
    err instanceof Error && err.message && !/^Request failed|^Failed to fetch|^Not found$|NetworkError|Load failed/i.test(err.message)
      ? err.message
      : "";

  if (offline || status === 0)
    return {
      kind: "offline",
      title: offline ? "You're offline" : "Couldn't reach GitPulse",
      detail: offline
        ? `Reconnect to load ${what}. It reloads on its own when you're back online.`
        : `Check your connection and try again. If it keeps happening, GitPulse may be briefly down.`,
      retry: true,
    };
  if (status === 401)
    return { kind: "auth", title: "Your session ended", detail: "Sign in again to keep going.", retry: false };
  if (status === 402 || status === 403)
    return {
      kind: "plan",
      title: "Not available",
      detail: reason || `Your account doesn't have access to ${what}.`,
      retry: false,
    };
  if (status === 404) {
    // The server's own reason ("The demo isn't available right now") is not the
    // same as "no data yet", so the title must not say that it is.
    const said = reason && reason !== "Not found" ? reason : "";
    return {
      kind: "missing",
      title: said ? "Not available right now" : "Nothing here yet",
      detail: said || `There's no ${what} yet. It appears after your first sync.`,
      retry: true,
    };
  }
  if (status === 429)
    return {
      kind: "busy",
      title: "Too many requests",
      detail: "Give it a minute, then try again.",
      retry: true,
    };
  if (status >= 500)
    return {
      kind: "server",
      title: "Something went wrong on our side",
      detail: `${reason ? reason + ". " : ""}Your data is safe. Try again in a moment.`,
      retry: true,
    };
  return {
    kind: "unknown",
    title: `Couldn't load ${what}`,
    detail: reason || "Try again in a moment.",
    retry: true,
  };
}

const ICON: Record<Kind, typeof AlertTriangle> = {
  offline: WifiOff,
  auth: Lock,
  plan: Lock,
  missing: Clock,
  busy: Clock,
  server: ServerCrash,
  unknown: AlertTriangle,
};

/** A failed load: icon, what happened, what to do, and Retry when it can help. */
export function ErrorState({
  error,
  what,
  onRetry,
  compact,
  className,
}: {
  error: unknown;
  /** What was being loaded, for the sentence: "your insights". */
  what?: string;
  onRetry?: () => Promise<unknown> | void;
  compact?: boolean;
  className?: string;
}) {
  const info = describeError(error, what);
  const Icon = ICON[info.kind];
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    if (!onRetry) return;
    setBusy(true);
    try {
      await onRetry();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="alert"
      className={cn(
        "flex items-start gap-4",
        compact ? "px-6 py-5" : "flex-col items-center px-6 py-12 text-center sm:py-14",
        className,
      )}
    >
      <span
        className={cn(
          "flex size-10 shrink-0 items-center justify-center rounded-xl border",
          info.kind === "server" || info.kind === "unknown"
            ? "border-negative/25 bg-negative/10 text-negative"
            : "border-warning/25 bg-warning/10 text-warning",
        )}
      >
        <Icon className="size-4" />
      </span>
      <div className={cn("min-w-0", compact ? "flex-1" : "max-w-md")}>
        <p className="text-[14px] font-medium text-ink">{info.title}</p>
        <p className="mt-1 text-[13px] leading-relaxed break-words text-ink-3">{info.detail}</p>
      </div>
      {info.retry && onRetry && (
        <Button size="sm" variant="secondary" onClick={retry} disabled={busy} className="shrink-0 gap-1.5">
          <RefreshCw className={cn("size-3.5", busy && "animate-spin")} />
          {busy ? "Retrying…" : "Retry"}
        </Button>
      )}
    </div>
  );
}

type AnyQuery = Pick<UseQueryResult<unknown>, "isError" | "error" | "data" | "refetch" | "dataUpdatedAt" | "isFetching">;

/**
 * Shows `children` when the queries they need have data. When one of them failed
 * with nothing to show, a single notice takes the section's place instead of a
 * wall of endless skeletons. When an earlier copy is on screen but the refresh
 * failed, the copy stays, with a note saying how old it is.
 */
export function QueryGate({
  queries,
  what,
  compact,
  children,
}: {
  queries: AnyQuery[];
  what: string;
  /** One row instead of a tall notice, for a secondary panel. */
  compact?: boolean;
  children: ReactNode;
}) {
  const failed = queries.find((q) => q.isError && q.data === undefined);
  const retryAll = () => Promise.all(queries.filter((q) => q.isError).map((q) => q.refetch()));

  if (failed)
    return (
      <Panel>
        <ErrorState error={failed.error} what={what} onRetry={retryAll} compact={compact} />
      </Panel>
    );

  const stale = queries.find((q) => q.isError && q.data !== undefined && !q.isFetching);
  return (
    <>
      {stale && <StaleNote error={stale.error} updatedAt={stale.dataUpdatedAt} onRetry={retryAll} />}
      {children}
    </>
  );
}

/** One line over data that is still from an earlier load. */
export function StaleNote({
  error,
  updatedAt,
  onRetry,
}: {
  error: unknown;
  updatedAt: number;
  onRetry: () => Promise<unknown> | void;
}) {
  const info = describeError(error);
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-warning/20 bg-warning/[0.06] px-4 py-2.5 text-[12.5px] text-ink-2"
    >
      <AlertTriangle className="size-3.5 shrink-0 text-warning" />
      <span className="min-w-0 flex-1">
        Couldn&apos;t refresh ({info.title.toLowerCase()}). Showing what loaded{" "}
        {updatedAt ? relativeTime(new Date(updatedAt).toISOString()) : "earlier"}.
      </span>
      {info.retry && (
        <button type="button" onClick={() => onRetry()} className="font-medium text-indigo-lift hover:underline">
          Retry
        </button>
      )}
    </div>
  );
}
