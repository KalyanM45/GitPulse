"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, KeyRound, Link2, RefreshCw, Trash2, UserPlus } from "lucide-react";
import Image from "next/image";
import { useState, type FormEvent } from "react";
import { FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/overlays";
import { Input, Skeleton, StatusPill } from "@/components/ui/primitives";
import { adminApi, authMessage, type TrackedProfile } from "@/lib/auth";
import { BASE_PATH } from "@/lib/base-path";
import { relativeTime, sizedAvatar } from "@/lib/format";

const KEY = ["admin", "tracked"] as const;

/** The link to send: the token after the # so it never reaches a server log. */
function shareLink(p: TrackedProfile): string {
  return `${window.location.origin}${BASE_PATH}/shared#${p.share_token}`;
}

/** Shown once after adding or rotating: the code is never shown again. */
type Reveal = { profile: TrackedProfile; code: string; fresh: "added" | "code" | "link" } | null;

/**
 * Admins track the public GitHub data of people who haven't joined, synced daily
 * with the admin's own GitHub connection, and share it: a link plus an access
 * code sent separately. When the person signs up with GitHub, the history becomes
 * theirs and the link closes.
 */
export default function TrackedPage() {
  const qc = useQueryClient();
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
          Public data only: profile, followers, following, public repositories, stars and contributions, synced daily
          with your GitHub connection. Views, clones and profile views stay gaps until they connect.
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
          <p className="px-5 pb-6 text-[13px] text-ink-3">Nobody is tracked yet.</p>
        ) : (
          <ul className="divide-y divide-hairline">
            {profiles.map((p) => (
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
      </Panel>

      <Dialog open={!!reveal} onOpenChange={(o) => !o && setReveal(null)}>
        {reveal && (
          <DialogContent
            title={
              reveal.fresh === "added"
                ? `Tracking @${reveal.profile.login}`
                : reveal.fresh === "link"
                  ? "New link and code"
                  : "New access code"
            }
            description="Send the link and the code separately. The code is shown only now."
          >
            <div className="space-y-4 px-6 py-5">
              <CopyField label="Link" value={shareLink(reveal.profile)} />
              <CopyField label="Access code" value={reveal.code} mono />
              {reveal.fresh !== "added" && (
                <p className="text-[12.5px] text-ink-3">
                  The old {reveal.fresh === "link" ? "link and code no longer work" : "code no longer works"}.
                </p>
              )}
              {reveal.fresh === "added" && (
                <p className="text-[12.5px] text-ink-3">
                  The first sync is running. The page fills in as it finishes, usually within a few minutes.
                </p>
              )}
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
            {p.claimed ? (
              <StatusPill tone="positive">Joined</StatusPill>
            ) : running ? (
              <StatusPill tone="brand">Syncing</StatusPill>
            ) : failed ? (
              <StatusPill tone="negative">Last sync failed</StatusPill>
            ) : null}
          </p>
          <p className="truncate text-ink-3">
            {p.claimed
              ? `Connected GitHub ${relativeTime(p.claimed_at)}: their own syncs keep it fresh`
              : [
                  p.last_sync_at ? `Synced ${relativeTime(p.last_sync_at)}` : "Not synced yet",
                  p.views ? `opened ${p.views}× · last ${relativeTime(p.last_viewed_at)}` : "not opened yet",
                  p.locked_until && new Date(p.locked_until) > new Date() ? "locked after wrong codes" : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
          </p>
          {failed && p.job?.error && <p className="text-[12.5px] text-negative">{p.job.error}</p>}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {!p.claimed && (
          <>
            <CopyButton value={() => shareLink(p)} label="Copy link" />
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => onRotate(false)}>
              <KeyRound className="size-3.5" />
              New code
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
