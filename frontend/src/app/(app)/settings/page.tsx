"use client";

import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Globe, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { Field, FormAlert, PasswordChecklist, PasswordInput, usePasswordCheck } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Pagination } from "@/components/ui/data-table";
import { Panel, PanelHeader } from "@/components/ui/card";
import { useConfirm } from "@/components/ui/confirm";
import { ErrorState } from "@/components/ui/error-state";
import { Dialog, DialogContent, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { EmptyState, PageHeading, SearchInput, Skeleton, StatusPill } from "@/components/ui/primitives";
import { authApi, authMessage, hasPassword, settingsApi, type SyncRun } from "@/lib/auth";
import { browserTimeZone, formatDate, formatDateTime, relativeTime, zoneAbbr } from "@/lib/format";
import { manualSyncsLabel, PLAN_NAMES, scheduleLabel } from "@/lib/plans";
import { cn } from "@/lib/utils";

type Section = "general" | "syncs";

export default function SettingsPage() {
  // The section lives in the URL hash (#syncs), so a link can open it and it
  // survives the redraw after the time zone changes.
  const [section, setSection] = useState<Section>("general");
  useEffect(() => {
    if (window.location.hash === "#syncs") setSection("syncs");
  }, []);
  const pick = (v: string) => {
    setSection(v as Section);
    history.replaceState(null, "", v === "syncs" ? "#syncs" : window.location.pathname);
  };

  return (
    <div className="space-y-8">
      <PageHeading title="Settings" description="How GitPulse shows your data, and when it syncs." />
      <Tabs value={section} onValueChange={pick}>
        <TabsList>
          <TabsTrigger value="general" panel>General</TabsTrigger>
          <TabsTrigger value="syncs" panel>Data syncs</TabsTrigger>
        </TabsList>
        <TabsContent value="general" className="mt-6 space-y-6">
          <General />
          <SignIn />
          <DeleteAccount />
        </TabsContent>
        <TabsContent value="syncs" className="mt-6 space-y-6">
          <Schedule />
          <SyncHistory />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ── Sign-in: password ───────────────────────────────────────────────────────

/**
 * A password lets the account be signed in to with its email or GitHub username,
 * where GitHub isn't signed in (a phone, say). Accounts made with GitHub can add
 * one here any time; those with one can change it.
 */
function SignIn() {
  const { user, appUser, refresh } = useAuth();
  const has = user ? hasPassword(user) : false;
  const login = appUser?.github?.login;
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const check = usePasswordCheck(password);
  const mismatch = confirm.length > 0 && confirm !== password;
  const canSubmit = check.valid && confirm === password && (!has || current.length > 0);

  const close = () => {
    setOpen(false);
    setCurrent("");
    setPassword("");
    setConfirm("");
    setError("");
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setError("");
    setBusy(true);
    try {
      if (has) await authApi.changePassword(current, password);
      else await authApi.setPassword(password);
      await refresh();
      setDone(true);
      close();
    } catch (err) {
      setError(authMessage(err, "Couldn't save the password. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel>
      <PanelHeader title="Sign-in" description="How you can get into your account." />
      <div className="space-y-4 px-6 pb-6 text-[13px]">
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[10rem_1fr]">
          <dt className="text-ink-3">GitHub</dt>
          <dd className="text-ink">{login ? `Continue with GitHub as @${login}` : "Continue with GitHub"}</dd>
          <dt className="text-ink-3">Password</dt>
          <dd className="text-ink">
            {has ? (
              <>
                Set. Sign in with <span className="font-medium">{user?.email}</span>
                {login ? (
                  <>
                    {" "}
                    or <span className="font-medium">{login}</span>
                  </>
                ) : null}{" "}
                and your password.
              </>
            ) : (
              "Not set. Add one to sign in where GitHub isn't signed in, like on your phone."
            )}
          </dd>
        </dl>
        {done && <FormAlert tone="info">Password saved.</FormAlert>}
        <Button variant="secondary" size="sm" onClick={() => (setDone(false), setOpen(true))}>
          {has ? "Change password" : "Add a password"}
        </Button>
      </div>

      <Dialog open={open} onOpenChange={(o) => !o && close()}>
        <DialogContent
          title={has ? "Change password" : "Add a password"}
          description={`For ${user?.email ?? "your account"}${login ? ` (or ${login})` : ""}.`}
        >
          <form onSubmit={submit} className="space-y-4 px-6 py-5" noValidate>
            <FormAlert>{error}</FormAlert>
            <input type="email" autoComplete="username" value={user?.email ?? ""} readOnly hidden />
            {has && (
              <Field label="Current password" htmlFor="current-password">
                <PasswordInput
                  id="current-password"
                  autoComplete="current-password"
                  value={current}
                  onChange={(e) => setCurrent(e.target.value)}
                  autoFocus
                />
              </Field>
            )}
            <Field label={has ? "New password" : "Password"} htmlFor="new-password">
              <PasswordInput
                id="new-password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoFocus={!has}
              />
              <PasswordChecklist rules={check.rules} />
            </Field>
            <Field label="Confirm password" htmlFor="confirm-password">
              <PasswordInput
                id="confirm-password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                aria-invalid={mismatch || undefined}
              />
              {mismatch && <p className="text-[12.5px] text-negative">Passwords don&apos;t match.</p>}
            </Field>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" loading={busy} disabled={!canSubmit}>
                Save password
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

// ── Delete account ──────────────────────────────────────────────────────────

function DeleteAccount() {
  const { user, appUser, reloadAppUser } = useAuth();
  const [confirm, confirmDialog] = useConfirm();
  const change = useMutation({
    mutationFn: (keep: boolean) => (keep ? settingsApi.keepAccount() : settingsApi.deleteAccount()),
    onSettled: () => reloadAppUser(),
  });
  const pending = appUser?.deletion;
  const shared = appUser?.github?.shared_with?.length;

  const ask = async () => {
    const ok = await confirm({
      title: "Delete your account?",
      body: (
        <div className="space-y-3">
          <p>
            Your account <span className="font-medium text-ink">{user?.email}</span> and its data will be permanently
            deleted in 30 days. GitHub traffic older than 14 days can&apos;t be collected again.
          </p>
          <p>Syncs stop now. You stay signed in, and can change your mind here until then.</p>
          {!!shared && <p>Someone else also uses this GitHub account here, so its history stays for them.</p>}
        </div>
      ),
      confirm: "Delete account",
      danger: true,
    });
    if (ok) change.mutate(false);
  };

  return (
    <Panel>
      {confirmDialog}
      <PanelHeader
        title="Delete account"
        description={
          pending
            ? `Your account and its data will be deleted on ${formatDate(pending.delete_at)}. Syncs have stopped.`
            : "Permanently deletes your account and its data, 30 days after you ask. Signing out doesn't delete anything."
        }
      />
      <div className="space-y-4 px-6 pb-6">
        {change.isError && <FormAlert>{authMessage(change.error, "That didn't work. Please try again.")}</FormAlert>}
        {pending ? (
          <Button variant="secondary" size="sm" loading={change.isPending} onClick={() => change.mutate(true)}>
            Keep my account
          </Button>
        ) : (
          <Button variant="danger" size="sm" loading={change.isPending} onClick={ask}>
            Delete account
          </Button>
        )}
        <p className="text-[12.5px] text-ink-3">
          Read the{" "}
          <Link href="/privacy" className="text-ink-2 underline decoration-ink-3/60 underline-offset-2 hover:text-ink">
            Privacy Policy
          </Link>{" "}
          and{" "}
          <Link href="/terms" className="text-ink-2 underline decoration-ink-3/60 underline-offset-2 hover:text-ink">
            Terms
          </Link>
          .
        </p>
      </div>
    </Panel>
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

const zoneName = (id: string) => id.replace(/_/g, " ");

function General() {
  const { appUser, reloadAppUser } = useAuth();
  const saved = appUser?.timezone ?? null;
  const browser = useMemo(browserTimeZone, []);
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);

  const save = useMutation({
    mutationFn: (timezone: string | null) => settingsApi.save({ timezone }),
    // Reloading the user redraws every page in the new zone.
    onSuccess: async () => {
      setOpen(false);
      await reloadAppUser();
    },
  });

  const active = saved ?? browser;
  const clock = now.toLocaleString("en-US", {
    timeZone: active,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

  return (
    <Panel>
      <PanelHeader title="Display" description="How dates and times appear across GitPulse." />
      <div className="px-6 pb-6">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-hairline bg-black/15 px-4 py-3.5">
          <Globe className="size-4 shrink-0 text-indigo-lift" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-[12px] text-ink-3">Time zone</p>
            <p className="text-[14px] font-medium text-ink">
              {zoneName(active)}
              {!saved && <span className="ml-2 text-[12.5px] font-normal text-ink-3">(from your browser)</span>}
            </p>
            <p className="tnum text-[12.5px] text-ink-3">
              {clock} {zoneAbbr(active, now)}
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
            Change
          </Button>
        </div>
        {save.isError && !open && (
          <div className="mt-3">
            <FormAlert tone="error">{authMessage(save.error)}</FormAlert>
          </div>
        )}
      </div>
      <ZonePicker
        open={open}
        onOpenChange={(v) => {
          setOpen(v);
          if (!v) save.reset();
        }}
        saved={saved}
        browser={browser}
        pending={save.isPending ? (save.variables ?? "browser") : null}
        error={save.isError ? authMessage(save.error) : null}
        onPick={(zone) => save.mutate(zone)}
      />
    </Panel>
  );
}

function ZonePicker({
  open,
  onOpenChange,
  saved,
  browser,
  pending,
  error,
  onPick,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  saved: string | null;
  browser: string;
  /** zone being saved ("browser" for the browser's own), or null */
  pending: string | null;
  error: string | null;
  onPick: (zone: string | null) => void;
}) {
  const [q, setQ] = useState("");
  // Built only when the dialog first opens: about 400 zones.
  const zones = useMemo(() => (open ? allZones() : []), [open]);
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Change time zone"
        description="Daylight saving is applied automatically."
        className="w-[min(94vw,36rem)]"
      >
        <div className="space-y-3 px-6 py-5">
          {error && <FormAlert tone="error">{error}</FormAlert>}
          <SearchInput value={q} onChange={setQ} placeholder="Search a city, region or offset" />
          <ul role="listbox" aria-label="Time zones" className="max-h-[50vh] overflow-y-auto rounded-xl border border-hairline">
            {!q && (
              <ZoneOption
                selected={saved === null}
                busy={pending === "browser"}
                disabled={!!pending}
                onClick={() => saved !== null && onPick(null)}
                left="Auto"
                title="Use my browser's time zone"
                sub={zoneName(browser)}
              />
            )}
            {shown.length === 0 && <li className="px-4 py-6 text-center text-[13px] text-ink-3">No zone matches.</li>}
            {shown.map((z) => (
              <ZoneOption
                key={z.id}
                selected={z.id === saved}
                busy={pending === z.id}
                disabled={!!pending}
                onClick={() => z.id !== saved && onPick(z.id)}
                left={z.offset}
                title={zoneName(z.id)}
                sub={z.name}
              />
            ))}
          </ul>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ZoneOption({
  selected,
  busy,
  disabled,
  onClick,
  left,
  title,
  sub,
}: {
  selected: boolean;
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
  left: string;
  title: string;
  sub: string;
}) {
  return (
    <li role="option" aria-selected={selected}>
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        className={cn(
          "flex w-full items-center gap-3 border-b border-hairline px-4 py-2.5 text-left last:border-b-0",
          "transition-colors hover:bg-glass-hover focus-visible:bg-glass-hover focus-visible:outline-none",
          selected && "bg-indigo-2/10",
        )}
      >
        <span className="tnum w-[76px] shrink-0 text-[12px] text-ink-3">{left}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13.5px] text-ink">{title}</span>
          <span className="block truncate text-[12px] text-ink-3">{sub}</span>
        </span>
        {busy ? (
          <RefreshCw className="size-4 shrink-0 animate-spin text-ink-3" aria-hidden />
        ) : (
          selected && <Check className="size-4 shrink-0 text-indigo-lift" aria-label="Selected" />
        )}
      </button>
    </li>
  );
}

// ── Data syncs: the schedule ─────────────────────────────────────────────────

function Schedule() {
  const { appUser } = useAuth();
  const { data, isLoading, isError, error, refetch } = useQuery({ queryKey: ["settings"], queryFn: settingsApi.get });
  if (isLoading) return <Skeleton className="h-44 w-full" />;
  if (isError || !data) return <ErrorState error={error} onRetry={() => refetch()} />;
  const s = data.schedule;
  const billing = appUser?.billing;
  const manual = manualSyncsLabel(billing?.sync);

  // `audience` is optional so the page still renders if it meets an older API
  // (the app and the API deploy separately).
  const rows: { what: string; covers: string; nextAt: string | null; every: number }[] = [
    ...(s.audience
      ? [{ what: "Followers & following", covers: "Checked together, so both lists always match", nextAt: s.audience.next_at, every: s.audience.every_hours }]
      : []),
    { what: "Full sync", covers: "Repositories, traffic, stars, contributions, and followers too", nextAt: s.next_at, every: s.every_hours },
  ];

  return (
    <Panel>
      <PanelHeader
        title="Automatic syncs"
        description={`On ${PLAN_NAMES[s.plan]}, your data refreshes by itself at set times.`}
        action={
          billing?.enabled && s.plan !== "pro_max" ? (
            <Button asChild variant="ghost" size="sm">
              <Link href="/billing">Check followers more often</Link>
            </Button>
          ) : undefined
        }
      />
      <div className="overflow-x-auto px-6" tabIndex={0} role="region" aria-label="Automatic syncs">
        <table className="w-full min-w-[560px] text-left text-[13.5px]">
          <thead>
            <tr className="border-b border-hairline text-[12px] text-ink-3">
              <th className="py-2 pr-4 font-normal">What</th>
              <th className="py-2 pr-4 font-normal">Every</th>
              <th className="py-2 pr-4 font-normal">Set times</th>
              <th className="py-2 font-normal">Next</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.what} className="border-b border-hairline last:border-0">
                <td className="py-3 pr-4 align-top">
                  <span className="font-medium text-ink">{r.what}</span>
                  <span className="block text-[12px] text-ink-3">{r.covers}</span>
                </td>
                <td className="py-3 pr-4 align-top text-ink">{r.every} hours</td>
                <td className="py-3 pr-4 align-top text-ink">{setTimes(r.nextAt, r.every)}</td>
                <td className="py-3 align-top">
                  <span className="tnum text-ink">{formatDateTime(r.nextAt)}</span>
                  <span className="block text-[12px] text-ink-3">{r.nextAt ? relativeTime(r.nextAt) : ""}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="px-6 pt-4 pb-5">
        <Fact label={"“Sync now” (a full sync)"}>{manual}</Fact>
      </dl>
      {s.retry_at && (
        <div className="px-6 pb-5">
          <FormAlert tone="info">
            The last full sync didn&rsquo;t finish. GitPulse will try again at {formatDateTime(s.retry_at)}.
          </FormAlert>
        </div>
      )}
      <details className="group border-t border-hairline px-6 py-4">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[13px] text-ink-3 hover:text-ink-2">
          How automatic syncs work
          <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-[13px] leading-relaxed text-ink-2">
          <li>
            Followers and following take seconds to check, so they&rsquo;re checked more often. GitHub doesn&rsquo;t
            record when someone followed, so GitPulse shows the date it noticed the change.
          </li>
          <li>Repository stats from GitHub are daily, so a full sync more than once a day wouldn&rsquo;t add anything.</li>
          <li>Each account has its own set times, so syncs are spread out. Yours stay the same until your plan changes.</li>
          <li>
            When many syncs are due together, paid plans go first, so one can start a few minutes late. A large
            account may take longer to finish; that&rsquo;s fine.
          </li>
          <li>
            A sync in the 30 minutes before a set time counts for it, and the automatic one is skipped. A full sync
            that fails is tried once more 30 minutes later.
          </li>
          <li>Times are shown in your time zone ({zoneAbbr()}). The cycles themselves are fixed in IST.</li>
        </ul>
      </details>
    </Panel>
  );
}

/** "Daily at 6:05 AM", or for short cycles "Every 3 hours from 1:05 AM". */
function setTimes(nextAt: string | null, every: number): string {
  if (!nextAt) return "—";
  const label = scheduleLabel(nextAt, every);
  return every < 12 ? `From ${label.split(", ")[0]}` : label;
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[12px] text-ink-3">{label}</dt>
      <dd className="mt-1 text-[14px] font-medium text-ink">{children}</dd>
    </div>
  );
}

// ── Data syncs: history ──────────────────────────────────────────────────────

type Filter = "all" | "scheduled" | "you";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "scheduled", label: "Scheduled" },
  { id: "you", label: "Started by you" },
];

/** Where a sync came from: [source, detail]. */
function source(r: SyncRun): [string, string | null] {
  const who = r.started_by === "you" ? "You" : r.started_by === "member" ? "Another member" : null;
  const followers = r.kind === "followers" ? "Followers & following" : null;
  switch (r.trigger) {
    case "scheduled":
      return ["Scheduled", followers];
    case "retry":
      return ["Scheduled", "Retry after a failed sync"];
    case "manual":
      return ["Sync now", who];
    case "connect":
      return ["First sync", who ? `${who}, after connecting GitHub` : "After connecting GitHub"];
    default:
      return [r.trigger, null];
  }
}

function duration(s: number | null): string {
  if (s == null) return "—";
  if (s < 60) return `${Math.max(1, Math.round(s))}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${Math.round(s % 60)}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

const HISTORY_PAGE = 20;
const COLS = "md:grid-cols-[1.2fr_1.6fr_0.9fr_0.7fr_0.5fr]";

function SyncHistory() {
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ["sync-activity", filter, page],
    queryFn: () =>
      settingsApi.activity({ page, perPage: HISTORY_PAGE, source: filter === "all" ? undefined : filter }),
    // Keep the current page on screen while the next one loads.
    placeholderData: keepPreviousData,
    // While a sync runs, keep its row up to date.
    refetchInterval: (query) => (query.state.data?.runs.some((r) => r.status === "running") ? 10_000 : false),
  });
  const runs = q.data?.runs ?? [];
  // An API without `total` (older backend): count what is known so far.
  const total = q.data?.total ?? (page - 1) * HISTORY_PAGE + runs.length + (q.data?.more ? 1 : 0);
  // New runs push older ones onto later pages; past the end, go back to the last page.
  useEffect(() => {
    const last = Math.max(1, Math.ceil(total / HISTORY_PAGE));
    if (q.data && page > last) setPage(last);
  }, [q.data, total, page]);

  return (
    <Panel>
      <PanelHeader
        title="Sync history"
        description="Every sync of this GitHub account from the last 90 days."
        action={
          <div role="group" aria-label="Filter by source" className="flex gap-1 rounded-xl border border-hairline bg-glass p-1">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                aria-pressed={filter === f.id}
                onClick={() => {
                  setFilter(f.id);
                  setPage(1);
                }}
                className={cn(
                  "rounded-lg px-3 py-1 text-[12.5px] font-medium transition-colors",
                  filter === f.id ? "bg-white/[0.07] text-ink" : "text-ink-3 hover:text-ink-2",
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
        }
      />
      {q.isLoading ? (
        <div className="px-6 pb-6">
          <Skeleton className="h-60 w-full" />
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : runs.length === 0 ? (
        <EmptyState
          art="clock"
          title={filter === "all" ? "No syncs yet" : "No syncs of this kind"}
          description="Syncs show up here as they run."
        />
      ) : (
        <div className="px-3 pb-4 sm:px-6">
          <div className={cn("hidden gap-4 border-b border-hairline px-3 pb-2 text-[12px] text-ink-3 md:grid", COLS)}>
            <span>When</span>
            <span>Source</span>
            <span>Status</span>
            <span>Duration</span>
            <span className="text-right">Repos</span>
          </div>
          <ul>
            {runs.map((r) => {
              const [src, detail] = source(r);
              return (
                <li
                  key={r.id}
                  className={cn(
                    "grid grid-cols-2 gap-x-4 gap-y-1 border-b border-hairline px-3 py-3 last:border-b-0 md:items-center",
                    COLS,
                  )}
                >
                  <span className="tnum text-[13.5px] text-ink" title={relativeTime(r.started_at)}>
                    {formatDateTime(r.started_at)}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] text-ink-2">{src}</span>
                    {detail && <span className="block truncate text-[12px] text-ink-3">{detail}</span>}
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
              );
            })}
          </ul>
        </div>
      )}
      {runs.length > 0 && (
        <Pagination page={page} perPage={HISTORY_PAGE} label="Sync history pages" total={total} onPage={setPage} />
      )}
    </Panel>
  );
}
