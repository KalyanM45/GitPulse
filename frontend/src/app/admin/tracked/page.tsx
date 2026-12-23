"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, Link2, Mail, RefreshCw, Trash2, UserPlus } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useConsole } from "@/components/admin/console";
import { FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/card";
import { usePaged } from "@/components/ui/data-table";
import { Empty } from "@/components/ui/empty";
import { Dialog, DialogContent } from "@/components/ui/overlays";
import { Input, Skeleton, StatusPill } from "@/components/ui/primitives";
import { adminApi, authMessage, type TrackedProfile } from "@/lib/auth";
import { BASE_PATH } from "@/lib/base-path";
import { relativeTime, sizedAvatar } from "@/lib/format";
import { shareLink as linkFor } from "@/lib/share";

const KEY = ["admin", "tracked"] as const;

/** The link to send: token and code after the #, so they never reach a server log. */
function shareLink(appUrl: string | null | undefined, p: TrackedProfile, code: string): string {
  return linkFor(appUrl || `${window.location.origin}${BASE_PATH}`, p.share_token, code);
}

type Tone = "neutral" | "brand" | "positive" | "negative" | "warning";

/** Statuses before or after visits; an opened link shows its visits instead. */
const STATUS: Partial<Record<TrackedProfile["status"], { label: string; tone: Tone }>> = {
  claimed: { label: "Joined", tone: "positive" },
  not_opened: { label: "Not opened", tone: "neutral" },
  expired: { label: "Link expired", tone: "warning" },
};

/** How often an opened link's profile syncs, from its last visit. */
const CADENCE: Partial<Record<TrackedProfile["status"], string>> = {
  active: "syncs daily",
  idle: "syncs weekly (no visit this week)",
  paused: "syncs paused until the next visit",
};

function statusPill(p: TrackedProfile): { label: string; tone: Tone } {
  const fixed = STATUS[p.status];
  if (fixed) return fixed;
  // Opened: how often, highlighted while visited in the last week.
  return { label: p.views ? `Opened ${p.views}×` : "Opened", tone: p.status === "active" ? "brand" : "neutral" };
}

/** Shown once after adding or rotating: the code is never shown again. */
type Reveal = { profile: TrackedProfile; code: string; fresh: "added" | "code" | "link" } | null;

/**
 * Admins share the public GitHub data of people who haven't joined: one link that
 * opens their dashboard. Nothing is synced until the link is opened; then syncs
 * follow visits (daily, weekly when quiet, paused when unused) with an admin's own
 * GitHub connection. When the person signs in with GitHub, the history becomes
 * theirs and the link closes.
 */
export default function TrackedPage() {
  const qc = useQueryClient();
  const { app_url } = useConsole();
  const [login, setLogin] = useState("");
  const [error, setError] = useState("");
  const [reveal, setReveal] = useState<Reveal>(null);
  const [removing, setRemoving] = useState<TrackedProfile | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: KEY,
    queryFn: adminApi.tracked,
    // Keep a running first sync's progress moving.
    refetchInterval: (q) =>
      q.state.data?.profiles.some((p) => p.job?.status === "running" || p.job?.status === "queued") ? 4000 : false,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });

  const add = useMutation({
    mutationFn: (l: string) => adminApi.addTracked(l),
    onSuccess: (r) => {
      setLogin("");
      setReveal({ ...r, fresh: "added" });
      refresh();
    },
    onError: (e) => setError(authMessage(e)),
  });
  const rotate = useMutation({
    mutationFn: ({ id, link }: { id: string; link: boolean }) => adminApi.rotateTracked(id, link),
    onSuccess: (r, v) => {
      setReveal({ ...r, fresh: v.link ? "link" : "code" });
      refresh();
    },
    onError: (e) => setError(authMessage(e)),
  });
  const sync = useMutation({
    mutationFn: (id: string) => adminApi.syncTracked(id),
    onSuccess: refresh,
    onError: (e) => setError(authMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => adminApi.removeTracked(id),
    onSuccess: () => {
      setRemoving(null);
      refresh();
    },
    onError: (e) => setError(authMessage(e)),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (login.trim()) add.mutate(login.trim());
  }

  const profiles = data?.profiles ?? [];
  const { shown, pager } = usePaged(profiles, 10);

  return (
    <div className="space-y-6">
      <Panel className="p-5 sm:p-6">
        <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <Input
            aria-label="GitHub username"
            placeholder="GitHub username"
            value={login}
            onChange={(e) => setLogin(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className="sm:max-w-xs"
          />
          <Button type="submit" variant="primary" disabled={add.isPending || !login.trim()}>
            <UserPlus className="size-4" />
            {add.isPending ? "Adding…" : "Track"}
          </Button>
        </form>
        <p className="mt-3 text-[12.5px] leading-relaxed text-ink-3">
          Public data only: profile, followers, following, public repositories, stars and contributions, with your
          GitHub connection. Nothing is synced until they open the link; then daily while they visit, weekly after a
          quiet week, and paused after a month without visits. An unopened link expires after 14 days.
        </p>
        {error && (
          <div className="mt-4">
            <FormAlert>{error}</FormAlert>
          </div>
        )}
      </Panel>

      <Panel>
        <PanelHeader title="Tracked profiles" />
        {isLoading ? (
          <div className="space-y-3 p-5">
            <Skeleton className="h-14" />
            <Skeleton className="h-14" />
          </div>
        ) : profiles.length === 0 ? (
          <Empty art="people" title="Nobody is tracked yet" />
        ) : (
          <ul className="divide-y divide-hairline">
            {shown.map((p) => (
              <Row
                key={p.id}
                p={p}
                busy={rotate.isPending || sync.isPending}
                onRotate={(link) => rotate.mutate({ id: p.id, link })}
                onSync={() => sync.mutate(p.id)}
                onRemove={() => setRemoving(p)}
              />
            ))}
          </ul>
        )}
        {pager}
      </Panel>

      <Dialog open={!!reveal} onOpenChange={(o) => !o && setReveal(null)}>
        {reveal && (
          <DialogContent
            title={
              reveal.fresh === "added"
                ? `Tracking @${reveal.profile.login}`
                : reveal.fresh === "link"
                  ? `New link for @${reveal.profile.login}`
                  : "New link"
            }
            description="Send this link: it opens their dashboard directly. It carries the access code, so it's shown only now."
          >
            <div className="space-y-4 px-6 py-5">
              <CopyField label="Link" value={shareLink(app_url, reveal.profile, reveal.code)} />
              {reveal.fresh !== "added" && (
                <p className="text-[12.5px] text-ink-3">The old link no longer works.</p>
              )}
              <p className="text-[12.5px] text-ink-3">
                Nothing is synced until it&apos;s opened: the first visit builds the dashboard in a minute or two.
                {reveal.profile.status === "not_opened" ? " It has to be opened within 14 days." : ""}
              </p>
            </div>
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        {removing && (
          <DialogContent
            title={`Stop tracking @${removing.login}?`}
            description={
              removing.claimed
                ? "They connected GitHub, so their data stays with their account. Only this entry goes."
                : "Everything collected for them is deleted and the link stops working."
            }
          >
            <div className="flex justify-end gap-2 px-6 py-5">
              <Button variant="ghost" size="sm" onClick={() => setRemoving(null)}>
                Cancel
              </Button>
              <Button variant="danger" size="sm" disabled={remove.isPending} onClick={() => remove.mutate(removing.id)}>
                <Trash2 className="size-3.5" />
                {remove.isPending ? "Removing…" : "Stop tracking"}
              </Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

function Row({
  p,
  busy,
  onRotate,
  onSync,
  onRemove,
}: {
  p: TrackedProfile;
  busy: boolean;
  onRotate: (link: boolean) => void;
  onSync: () => void;
  onRemove: () => void;
}) {
  const running = p.job?.status === "running" || p.job?.status === "queued";
  const failed = p.job?.status === "failed";
  return (
    <li className="flex flex-col gap-3 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        {p.avatar_url ? (
          <Image
            src={sizedAvatar(p.avatar_url, 40)}
            alt=""
            width={36}
            height={36}
            unoptimized
            className="size-9 rounded-full ring-1 ring-hairline"
          />
        ) : (
          <span className="size-9 rounded-full border border-hairline" />
        )}
        <div className="min-w-0 text-[13px] leading-relaxed">
          <p className="flex flex-wrap items-center gap-2 font-medium text-ink">
            <a
              href={`https://github.com/${p.login}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 hover:text-indigo-lift"
            >
              @{p.login}
              <ExternalLink className="size-3" />
            </a>
            {running && !p.claimed ? (
              <StatusPill tone="brand">Syncing</StatusPill>
            ) : failed && !p.claimed ? (
              <StatusPill tone="negative">Last sync failed</StatusPill>
            ) : (
              <StatusPill tone={statusPill(p).tone}>{statusPill(p).label}</StatusPill>
            )}
          </p>
          <p className="truncate text-ink-3">
            {p.claimed
              ? `Connected GitHub ${relativeTime(p.claimed_at)}: their own syncs keep it fresh`
              : [
                  p.last_viewed_at ? `Last opened ${relativeTime(p.last_viewed_at)}` : "",
                  CADENCE[p.status] ?? "",
                  p.last_sync_at ? `synced ${relativeTime(p.last_sync_at)}` : "not synced yet",
                  p.last_viewed_at
                    ? ""
                    : p.status === "expired"
                      ? "never opened · send a new link"
                      : p.link_expires_at
                        ? `link expires ${relativeTime(p.link_expires_at)}`
                        : "not opened yet",
                  p.locked_until && new Date(p.locked_until) > new Date() ? "locked after wrong codes" : "",
                ]
                  .filter(Boolean)
                  .join(" · ")
                  .replace(/^./, (c) => c.toUpperCase())}
          </p>
          {failed && p.job?.error && <p className="text-[12.5px] text-negative">{p.job.error}</p>}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {!p.claimed && (
          <>
            <Button asChild variant="secondary" size="sm">
              <Link href={`/admin/emails?tab=shared&person=${p.id}`} aria-label={`Email @${p.login}`}>
                <Mail className="size-3.5" />
                Email
              </Link>
            </Button>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => onRotate(true)}>
              <Link2 className="size-3.5" />
              New link
            </Button>
            <Button variant="secondary" size="sm" disabled={busy || running} onClick={onSync}>
              <RefreshCw className={running ? "size-3.5 animate-spin" : "size-3.5"} />
              Sync
            </Button>
          </>
        )}
        <Button variant="ghost" size="sm" onClick={onRemove} aria-label={`Stop tracking @${p.login}`}>
          <Trash2 className="size-3.5" />
        </Button>
      </div>
    </li>
  );
}

function CopyField({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="space-y-1.5">
      <p className="text-[13px] font-medium text-ink-2">{label}</p>
      <div className="flex gap-2">
        <Input readOnly value={value} onFocus={(e) => e.target.select()} className={mono ? "font-mono tracking-[0.2em]" : ""} />
        <CopyButton value={() => value} label="Copy" />
      </div>
    </div>
  );
}

function CopyButton({ value, label }: { value: () => string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      variant="secondary"
      size="sm"
      className="shrink-0"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value());
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          // Clipboard blocked: the field can still be selected and copied by hand.
        }
      }}
    >
      {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {done ? "Copied" : label}
    </Button>
  );
}
