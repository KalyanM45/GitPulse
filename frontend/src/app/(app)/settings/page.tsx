"use client";

import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Check, Clock, Globe, History, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/error-state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { EmptyState, PageHeading, SearchInput, Skeleton, StatusPill } from "@/components/ui/primitives";
import { authMessage, settingsApi, type SyncRun } from "@/lib/auth";
import { browserTimeZone, formatDateTime, relativeTime, zoneAbbr } from "@/lib/format";
import { PLAN_NAMES, scheduleLabel } from "@/lib/plans";
import { cn } from "@/lib/utils";

const SECTIONS = ["general", "sync", "activity"] as const;
type Section = (typeof SECTIONS)[number];

export default function SettingsPage() {
  // The section lives in the URL hash (#activity), so a link can open it and
  // it survives the redraw after the time zone changes.
  const [section, setSection] = useState<Section>("general");
  useEffect(() => {
    const h = window.location.hash.slice(1) as Section;
    if (SECTIONS.includes(h)) setSection(h);
  }, []);
  const pick = (v: string) => {
    setSection(v as Section);
    history.replaceState(null, "", v === "general" ? window.location.pathname : `#${v}`);
  };

  return (
    <div className="space-y-8">
      <PageHeading title="Settings" description="How GitPulse shows your data, when it syncs, and what it has done." />
      <Tabs value={section} onValueChange={pick}>
        <TabsList>
          <TabsTrigger value="general">General</TabsTrigger>
          <TabsTrigger value="sync">Sync schedule</TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
        </TabsList>
        <TabsContent value="general" className="mt-6">
          <General />
        </TabsContent>
        <TabsContent value="sync" className="mt-6">
          <Schedule />
        </TabsContent>
        <TabsContent value="activity" className="mt-6">
          <Activity />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ── General: time zone ───────────────────────────────────────────────────────

interface Zone {
  id: string;
  /** "GMT+5:30" now (daylight saving included) */
  offset: string;
  /** minutes east of UTC, for sorting */
  minutes: number;
  /** "India Standard Time" */
  name: string;
}

function offsetMinutes(label: string): number {
  const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(label);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0;
}

function allZones(): Zone[] {
  const ids = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  const now = new Date();
  const part = (id: string, style: "shortOffset" | "long") =>
    new Intl.DateTimeFormat("en-US", { timeZone: id, timeZoneName: style })
      .formatToParts(now)
      .find((p) => p.type === "timeZoneName")?.value ?? "";
  return [...new Set([...ids, "UTC"])]
    .map((id) => {
      const off = part(id, "shortOffset");
      return { id, offset: off === "GMT" ? "GMT+0" : off, minutes: offsetMinutes(off), name: part(id, "long") };
    })
    .sort((a, b) => a.minutes - b.minutes || a.id.localeCompare(b.id));
}

function General() {
  const { appUser, reloadAppUser } = useAuth();
  const saved = appUser?.timezone ?? null;
  const browser = useMemo(browserTimeZone, []);
  const zones = useMemo(allZones, []);
  const [q, setQ] = useState("");
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);

  const save = useMutation({
    mutationFn: (timezone: string | null) => settingsApi.save({ timezone }),
    // Reloading the user redraws every page in the new zone.
    onSuccess: () => reloadAppUser(),
  });

  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().replace(/\s+/g, "_");
    if (!words) return zones;
    return zones.filter(
      (z) =>
        z.id.toLowerCase().includes(words) ||
        z.name.toLowerCase().replace(/\s+/g, "_").includes(words) ||
        z.offset.toLowerCase().includes(words),
    );
  }, [q, zones]);

  const active = saved ?? browser;
  const clockIn = (zone: string) =>
    now.toLocaleString("en-US", {
      timeZone: zone,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });

  return (
    <Panel>
      <PanelHeader
        title="Time zone"
        description="Every date and time in GitPulse is shown in this zone. Daylight saving is applied automatically."
      />
      <div className="space-y-4 px-6 pb-6">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-hairline bg-black/15 px-4 py-3">
          <Globe className="size-4 text-indigo-lift" aria-hidden />
          <div className="min-w-0">
            <p className="text-[14px] font-medium text-ink">
              {saved ? saved.replace(/_/g, " ") : `Your browser's zone (${browser.replace(/_/g, " ")})`}
            </p>
            <p className="tnum text-[12.5px] text-ink-3">
              Now: {clockIn(active)} {zoneAbbr(active, now)}
            </p>
          </div>
          {saved && (
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto"
              loading={save.isPending && save.variables === null}
              onClick={() => save.mutate(null)}
            >
              Use my browser&rsquo;s zone
            </Button>
          )}
        </div>

        {save.isError && <FormAlert tone="error">{authMessage(save.error)}</FormAlert>}

        <SearchInput value={q} onChange={setQ} placeholder="Search by city, region or offset (e.g. Tokyo, GMT+5:30)" />
        <ul
          role="listbox"
          aria-label="Time zones"
          className="max-h-[360px] overflow-y-auto rounded-xl border border-hairline"
        >
          {shown.length === 0 && <li className="px-4 py-6 text-center text-[13px] text-ink-3">No zone matches.</li>}
          {shown.map((z) => {
            const selected = z.id === saved;
            return (
              <li key={z.id} role="option" aria-selected={selected}>
                <button
                  type="button"
                  disabled={save.isPending}
                  onClick={() => !selected && save.mutate(z.id)}
                  className={cn(
                    "flex w-full items-center gap-3 border-b border-hairline px-4 py-2.5 text-left last:border-b-0",
                    "transition-colors hover:bg-glass-hover focus-visible:bg-glass-hover focus-visible:outline-none",
                    selected && "bg-indigo-2/10",
                  )}
                >
                  <span className="tnum w-[82px] shrink-0 text-[12px] text-ink-3">{z.offset}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] text-ink">
                      {z.id.replace(/_/g, " ")}
                      {z.id === browser && <span className="ml-2 text-[11.5px] text-ink-3">(your browser)</span>}
                    </span>
                    <span className="block truncate text-[12px] text-ink-3">{z.name}</span>
                  </span>
                  {selected && <Check className="size-4 shrink-0 text-indigo-lift" aria-label="Selected" />}
                  {save.isPending && save.variables === z.id && (
                    <RefreshCw className="size-4 shrink-0 animate-spin text-ink-3" aria-hidden />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </Panel>
  );
}

// ── Sync schedule ────────────────────────────────────────────────────────────

function Schedule() {
  const { appUser } = useAuth();
  const { data, isLoading, isError, error, refetch } = useQuery({ queryKey: ["settings"], queryFn: settingsApi.get });
  if (isLoading) return <Skeleton className="h-56 w-full" />;
  if (isError || !data) return <ErrorState error={error} onRetry={() => refetch()} />;
  const s = data.schedule;
  const billing = appUser?.billing;
  const manual =
    billing?.sync.manual_per_day === null
      ? "Unlimited"
      : !billing?.sync.manual_per_day
        ? "Not included"
        : `${billing.sync.manual_left_today ?? 0} of ${billing.sync.manual_per_day} left today`;

  return (
    <div className="space-y-6">
      <Panel>
        <PanelHeader
          title="Automatic syncs"
          description={`On ${PLAN_NAMES[s.plan]}, your data syncs by itself every ${s.every_hours} hours, at the same set time each cycle.`}
        />
        <dl className="grid gap-5 px-6 pb-6 sm:grid-cols-2 lg:grid-cols-4">
          <Fact label="Next sync">
            <span className="tnum">{formatDateTime(s.next_at)}</span>
            <span className="block text-[12px] font-normal text-ink-3">{relativeTime(s.next_at)}</span>
          </Fact>
          <Fact label="Set time">{scheduleLabel(s.next_at, s.every_hours)}</Fact>
          <Fact label="Every">{s.every_hours} hours</Fact>
          <Fact label="“Sync now”">{manual}</Fact>
        </dl>
        {s.retry_at && (
          <div className="px-6 pb-6">
            <FormAlert tone="info">
              The last automatic sync didn&rsquo;t finish. GitPulse will try again at {formatDateTime(s.retry_at)}.
            </FormAlert>
          </div>
        )}
      </Panel>

      <Panel>
        <PanelHeader title="How it works" />
        <ul className="space-y-2.5 px-6 pb-6 text-[13.5px] leading-relaxed text-ink-2">
          <Point>
            Each account has its own set time, so syncs are spread out. Yours stays the same until your plan changes.
          </Point>
          <Point>
            When many syncs are due together, paid plans go first, so a sync can start a few minutes late. A large
            account may take longer than usual to finish; that&rsquo;s fine.
          </Point>
          <Point>If you used &ldquo;Sync now&rdquo; in the 30 minutes before your set time, that sync counts and the automatic one is skipped.</Point>
          <Point>If an automatic sync fails, GitPulse tries once more 30 minutes later.</Point>
          <Point>
            Times are shown in your time zone ({zoneAbbr()}). Internally the cycle is fixed at {s.place}.
          </Point>
        </ul>
        {billing?.enabled && s.plan !== "pro_max" && (
          <div className="px-6 pb-6">
            <Button asChild variant="secondary" size="sm">
              <Link href="/billing">See plans for more frequent syncs</Link>
            </Button>
          </div>
        )}
      </Panel>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[12px] text-ink-3">{label}</dt>
      <dd className="mt-1 text-[14px] font-medium text-ink">{children}</dd>
    </div>
  );
}

function Point({ children }: { children: React.ReactNode }) {
  return (
    <li className="flex gap-2.5">
      <Clock className="mt-[3px] size-3.5 shrink-0 text-ink-3" aria-hidden />
      <span>{children}</span>
    </li>
  );
}

// ── Activity ─────────────────────────────────────────────────────────────────

const WHO: Record<SyncRun["trigger"], (by: SyncRun["started_by"]) => string> = {
  scheduled: () => "Automatic",
  retry: () => "Automatic retry",
  manual: (by) => (by === "you" ? "You (Sync now)" : by === "member" ? "Another member (Sync now)" : "Sync now"),
  connect: (by) => (by === "you" ? "You (connected GitHub)" : "Connecting GitHub"),
};

function duration(s: number | null): string {
  if (s == null) return "—";
  if (s < 60) return `${Math.max(1, Math.round(s))}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${Math.round(s % 60)}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

function Activity() {
  const q = useInfiniteQuery({
    queryKey: ["sync-activity"],
    queryFn: ({ pageParam }) => settingsApi.activity(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.more ? last.runs[last.runs.length - 1]?.started_at : undefined),
    // While a sync runs, keep its row up to date.
    refetchInterval: (query) =>
      query.state.data?.pages.some((p) => p.runs.some((r) => r.status === "running")) ? 10_000 : false,
  });

  if (q.isLoading) return <Skeleton className="h-72 w-full" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const runs = q.data?.pages.flatMap((p) => p.runs) ?? [];

  return (
    <Panel>
      <PanelHeader
        title="Sync activity"
        description="Every sync of this GitHub account from the last 90 days: when it ran, who started it, and how it went."
      />
      {runs.length === 0 ? (
        <EmptyState icon={<History className="size-6" />} title="No syncs yet" description="Syncs show up here as they run." />
      ) : (
        <div className="px-3 pb-4 sm:px-6">
          <div className="hidden grid-cols-[1.3fr_1.4fr_0.9fr_0.7fr_0.6fr] gap-4 border-b border-hairline px-3 pb-2 text-[12px] text-ink-3 md:grid">
            <span>When</span>
            <span>Started by</span>
            <span>Status</span>
            <span>Duration</span>
            <span className="text-right">Repos</span>
          </div>
          <ul>
            {runs.map((r) => (
              <li
                key={r.id}
                className="grid grid-cols-2 gap-x-4 gap-y-1 border-b border-hairline px-3 py-3 last:border-b-0 md:grid-cols-[1.3fr_1.4fr_0.9fr_0.7fr_0.6fr] md:items-center"
              >
                <span className="tnum text-[13.5px] text-ink" title={relativeTime(r.started_at)}>
                  {formatDateTime(r.started_at)}
                </span>
                <span className="text-[13px] text-ink-2">
                  {WHO[r.trigger]?.(r.started_by) ?? r.trigger}
                  {r.kind === "followers" && <span className="ml-1.5 text-[12px] text-ink-3">· follower check</span>}
                </span>
                <span>
                  {r.status === "done" ? (
                    <StatusPill tone="positive">Done</StatusPill>
                  ) : r.status === "failed" ? (
                    <StatusPill tone="negative">Failed</StatusPill>
                  ) : (
                    <StatusPill tone="brand">Running</StatusPill>
                  )}
                </span>
                <span className="tnum text-[13px] text-ink-3">{duration(r.duration_s)}</span>
                <span className="tnum text-[13px] text-ink-3 md:text-right">{r.repos ?? "—"}</span>
                {r.error && (
                  <span className="col-span-full text-[12.5px] leading-relaxed text-negative/90">{r.error}</span>
                )}
              </li>
            ))}
          </ul>
          {q.hasNextPage && (
            <div className="flex justify-center pt-4">
              <Button variant="secondary" size="sm" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
                Load more
              </Button>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}
