"use client";

import { AnimatePresence, motion } from "framer-motion";
import { Check, Coffee, LogIn, LogOut, Menu, RefreshCw, TriangleAlert } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { useUpgrade } from "@/components/billing/upgrade-prompt";
import { useBasePath } from "@/lib/paths";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/overlays";
import { Skeleton } from "@/components/ui/primitives";
import { ApiError } from "@/lib/api";
import { comma, formatDateTime, relativeTime, sizedAvatar } from "@/lib/format";
import { manualSyncsLabel } from "@/lib/plans";
import { useProfile, useSync, useSyncWatcher } from "@/lib/hooks";
import { SyncLine, SyncStatusText } from "./sync-progress";
import { cn } from "@/lib/utils";

type ToastTone = "ok" | "err" | "info";

/** Toast — success, failure and "a sync started" all land here. Never fake a success. */
function Toast({ tone, children }: { tone: ToastTone; children: React.ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 16, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 8, scale: 0.98 }}
      transition={{ type: "spring", stiffness: 340, damping: 28 }}
      role="status"
      className={cn(
        "fixed bottom-6 left-1/2 z-[80] flex -translate-x-1/2 items-center gap-2.5",
        "rounded-xl border px-4 py-2.5 text-[13px] shadow-2xl backdrop-blur-2xl",
        tone === "ok"
          ? "border-positive/25 bg-positive/10 text-positive"
          : tone === "info"
            ? "border-indigo-2/30 bg-indigo-2/15 text-indigo-lift"
            : "border-negative/25 bg-negative/10 text-negative",
      )}
    >
      {tone === "ok" ? (
        <Check className="size-4 shrink-0" />
      ) : tone === "info" ? (
        <RefreshCw className="size-4 shrink-0 animate-spin [animation-duration:1.6s]" />
      ) : (
        <TriangleAlert className="size-4 shrink-0" />
      )}
      {children}
    </motion.div>
  );
}

export function Topbar({ onMenu }: { onMenu: () => void }) {
  const { data: profile, isLoading } = useProfile();
  const sync = useSync();
  const { user, appUser, signOut, reloadAppUser } = useAuth();
  // "Sync now" is capped on Free (a week) and Pro (a day): say so on the button instead
  // of letting them press it and be refused. (Plans apply with billing off too.)
  const syncInfo = appUser?.billing?.sync ?? null;
  const upgrade = useUpgrade();
  const blocked = syncInfo?.manual_blocked ?? null;
  const left = syncInfo?.manual_left;
  // The demo and shared pages are read-only: no Sync button there.
  const isDemo = useBasePath() !== "";
  // Mounted here because the Topbar is on every page of the app, so the watcher
  // runs wherever the user happens to be sitting.
  const syncStatus = useSyncWatcher();
  const [toast, setToast] = useState<{ tone: ToastTone; msg: string } | null>(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.tone === "err" ? 7000 : 4200);
    return () => clearTimeout(t);
  }, [toast]);

  // A sync running for this account, whoever started it: this tab's Sync button,
  // another tab or person sharing the account, or the schedule.
  const job = isDemo ? null : syncStatus?.job;
  // Waiting in line counts as running here: the sync is on its way, nothing to press.
  const queued = job?.status === "queued";
  const running = sync.isPending || job?.status === "running" || queued;

  // When a sync ends well, show the line full for a moment before it goes, so it
  // visibly reaches 100%.
  const [justFinished, setJustFinished] = useState(false);
  const wasRunning = useRef(false);
  const failed = job?.status === "failed";
  useEffect(() => {
    const ended = wasRunning.current && !running;
    wasRunning.current = running;
    if (running) setJustFinished(false);
    if (!ended || failed) return;
    setJustFinished(true);
    const t = setTimeout(() => setJustFinished(false), 1400);
    return () => clearTimeout(t);
  }, [running, failed]);

  // Announce syncs this tab didn't start (the Sync button reports its own).
  const prevStatus = useRef<string | undefined>(undefined);
  const ownSyncUntil = useRef(0);
  useEffect(() => {
    if (sync.isPending) ownSyncUntil.current = Date.now() + 15_000;
  }, [sync.isPending]);
  const jobStatus = syncStatus === undefined ? undefined : (job?.status ?? "none");
  useEffect(() => {
    if (jobStatus === undefined) return; // not loaded yet
    const prev = prevStatus.current;
    prevStatus.current = jobStatus;
    if (prev === undefined || prev === jobStatus) return; // first reading is the baseline
    if (sync.isPending || Date.now() < ownSyncUntil.current) return;
    const wasOn = prev === "running" || prev === "queued";
    if (wasOn && jobStatus === "done") {
      setToast({ tone: "ok", msg: "Sync finished: your data is up to date." });
    } else if (wasOn && jobStatus === "failed") {
      setToast({ tone: "err", msg: job?.error || "The sync didn't finish." });
    }
  }, [jobStatus, job?.error, sync.isPending]);

  const runSync = () => {
    sync.mutate(undefined, {
      onSuccess: (r) => {
        const bits = [`${comma(r.total_followers)} followers`];
        if (r.new_followers) bits.push(`+${r.new_followers} new`);
        if (r.lost_followers) bits.push(`−${r.lost_followers} lost`);
        if (r.renamed) bits.push(`${r.renamed} renamed`);
        setToast({ tone: "ok", msg: `Synced — ${bits.join(" · ")}` });
        // Refreshes the account's last sync and today's Sync-now count.
        void reloadAppUser();
      },
      onError: (e) => {
        setToast({ tone: "err", msg: e instanceof Error ? e.message : "Sync failed" });
        // GitHub rejected the token. Re-reading the account picks up
        // needs_reconnect, and the app layout moves to the Reconnect GitHub screen.
        // (A press the plan doesn't allow gets a 429 with an explanation instead.)
        if (e instanceof ApiError && e.status === 429) void reloadAppUser();
        if (e instanceof ApiError && e.code === "github_reconnect_required") void reloadAppUser();
      },
    });
  };

  return (
    <>
      <header className="sticky top-0 z-20 border-b border-hairline bg-base">
        <div className="flex h-14 items-center gap-4 px-5 lg:px-8">
          <button
            onClick={onMenu}
            aria-label="Open navigation"
            className="flex size-9 items-center justify-center rounded-lg text-ink-3 transition hover:bg-glass hover:text-ink lg:hidden"
          >
            <Menu className="size-4.5" />
          </button>

          <div className="ml-auto flex items-center gap-2 sm:gap-3">
            {!isDemo && (
              <>
            {running && <SyncStatusText job={job} />}
            {/* The span keeps the tooltip working while the button is disabled. */}
            <Tooltip
              content={
                queued
                  ? "Every sync slot is busy right now. Yours starts by itself when one frees up; you can keep using GitPulse."
                  : running
                  ? "Pulling the latest data from GitHub"
                  : blocked
                    ? syncInfo!.next_scheduled_at && blocked.code === "sync_limit"
                      ? `${blocked.message} Next automatic sync: ${formatDateTime(syncInfo!.next_scheduled_at)}.`
                      : blocked.message
                    : typeof left === "number"
                      ? `Pull the latest data from GitHub. ${manualSyncsLabel(syncInfo)} (resets ${formatDateTime(syncInfo!.manual_resets_at)}).`
                      : "Pull the latest data from GitHub"
              }
            >
              <span tabIndex={blocked && !running ? 0 : undefined} className="inline-flex">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={runSync}
                  loading={running}
                  disabled={!!blocked && !running}
                  className="gap-2"
                >
                  {!running && <RefreshCw className="size-3.5" />}
                  {queued ? "In line…" : running ? "Syncing…" : "Sync"}
                  {!running && typeof left === "number" && left > 0 && (
                    <span className="tnum rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-ink-3">{left}</span>
                  )}
                </Button>
              </span>
            </Tooltip>
            {upgrade.canUpgrade && (
              <Button variant="primary" size="sm" onClick={upgrade.open} className="gap-1.5">
                                Upgrade
              </Button>
            )}
              </>
            )}
            <Tooltip content="Support GitPulse on Buy Me a Coffee">
              <Button asChild variant="ghost" size="sm" className="gap-2">
                <a href="https://buymeacoffee.com/mhemakalyan" target="_blank" rel="noopener noreferrer">
                  <Coffee className="size-3.5 text-amber-400" />
                  <span className="hidden sm:inline">Buy me a coffee</span>
                  <span className="sr-only sm:hidden">Buy me a coffee</span>
                </a>
              </Button>
            </Tooltip>
            {/* On desktop the sidebar shows whose account this is. */}
            <div className="h-6 w-px bg-hairline" aria-hidden />

            {isLoading ? (
              <div className="flex items-center gap-2.5 lg:hidden">
                <Skeleton className="size-7 rounded-full" />
                <Skeleton className="hidden h-3.5 w-24 sm:block" />
              </div>
            ) : profile ? (
              <a
                href={profile.html_url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`@${profile.login} on GitHub`}
                className="group flex items-center gap-2.5 rounded-[6px] py-1 pr-2 pl-1 transition hover:bg-white/[0.05] lg:hidden"
              >
                <Image
                  src={sizedAvatar(profile.avatar_url, 32)}
                  alt=""
                  width={32}
                  height={32}
                  className="size-7 rounded-full ring-1 ring-hairline"
                  priority
                  unoptimized
                />
                <span className="hidden text-left sm:block">
                  <span className="block text-[13px] leading-tight font-medium text-ink">
                    {profile.name || profile.login}
                  </span>
                  <span className="block text-[11px] leading-tight text-ink-3">
                    @{profile.login}
                  </span>
                </span>
              </a>
            ) : null}

            {user ? (
              <Tooltip content={`Signed in as ${user.email}. Sign out`}>
                <Button variant="ghost" size="sm" onClick={() => signOut()} className="gap-2">
                  <LogOut className="size-3.5" />
                  <span className="hidden sm:inline">Sign out</span>
                  <span className="sr-only sm:hidden">Sign out</span>
                </Button>
              </Tooltip>
            ) : (
              // Demo visitors who aren't signed in.
              <Button asChild variant="ghost" size="sm">
                <Link href="/login">
                  <LogIn className="size-4" /> Sign in
                </Link>
              </Button>
            )}
          </div>
        </div>
        {/* Line along the bottom of the bar while a sync runs, from any source:
            fills with progress, a bright segment racing across it. */}
        {!isDemo && (running ? <SyncLine job={job} /> : justFinished && <SyncLine job={job} complete />)}
      </header>

      <AnimatePresence>
        {toast && (
          <Toast key="toast" tone={toast.tone}>
            {toast.msg}
          </Toast>
        )}
      </AnimatePresence>
    </>
  );
}

/** Small "last synced" line for page headers. */
export function LastSynced({ at }: { at: string | null | undefined }) {
  if (!at) return null;
  return (
    <span className="text-[13px] text-ink-3">
      Synced <span className="text-ink-2">{relativeTime(at)}</span>
    </span>
  );
}
