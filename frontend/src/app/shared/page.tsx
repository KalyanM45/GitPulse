"use client";

import { KeyRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { AuthLoading, AuthShell, Field, FormAlert, TextLink } from "@/components/auth/auth-ui";
import { progressOf } from "@/components/shell/sync-progress";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/primitives";
import { openShare, parseShareHash, refreshShare, type ShareInfo, ShareError, shareSession } from "@/lib/share";

/**
 * /shared#t=<token>&c=<code>: opens the shared dashboard straight from the link
 * (older links, /shared#<token>, ask for the code). The # part never reaches a
 * server; it's removed from the address bar once read, and the page is kept in
 * this browser (lib/share.ts). The first visit starts the first sync, so it waits
 * here, with its progress, until there is something to show.
 */
export default function SharedEntry() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<{ message: string; code: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [building, setBuilding] = useState<ShareInfo | null>(null);
  const started = useRef(false);

  const arrive = useCallback(
    (info: ShareInfo) => {
      if (info.last_sync_at) router.replace("/shared/dashboard");
      else setBuilding(info);
    },
    [router],
  );

  const open = useCallback(
    async (t: string, c: string) => {
      setBusy(true);
      setError(null);
      try {
        arrive(await openShare(t, c));
      } catch (err) {
        const e2 = err as ShareError;
        setError({ message: e2.message, code: e2.code });
        setBusy(false);
      }
    },
    [arrive],
  );

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const link = parseShareHash(window.location.hash);
    if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
    const saved = shareSession();
    if (link.token && link.code) {
      setToken(link.token);
      void open(link.token, link.code);
    } else if (link.token) {
      setToken(link.token);
    } else if (saved) {
      setToken(saved.token);
      void open(saved.token, saved.code);
    } else {
      setToken("");
    }
  }, [open]);

  // First visit: wait for the first sync, then show the dashboard.
  useEffect(() => {
    if (!building) return;
    let live = true;
    const id = window.setInterval(async () => {
      try {
        const info = await refreshShare();
        if (!live) return;
        const finished = info.job?.status === "done" || info.job?.status === "failed";
        if (info.last_sync_at && (finished || !info.job)) router.replace("/shared/dashboard");
        else setBuilding(info);
      } catch {
        // A hiccup: try again on the next tick.
      }
    }, 3000);
    return () => {
      live = false;
      window.clearInterval(id);
    };
  }, [building, router]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (token) await open(token, code);
  }

  if (building) return <Building info={building} />;
  if (token === null || (busy && !error)) return <AuthLoading />;

  const closed = error && ["share_not_found", "share_claimed", "share_expired"].includes(error.code);
  if (!token || closed) {
    return (
      <AuthShell
        title={
          error?.code === "share_claimed"
            ? "This page has moved"
            : error?.code === "share_expired"
              ? "This link has expired"
              : "Link not valid"
        }
        subtitle={
          error?.message ??
          "This link is incomplete. Open the full link you were sent, or ask the person who shared it for a new one."
        }
        footer={<TextLink href="/login">Sign in to GitPulse</TextLink>}
      >
        {null}
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Open shared analytics"
      subtitle="Someone shared GitHub analytics with you. Enter the access code that came with the link."
      footer={
        <>
          Is this your GitHub account? <TextLink href="/signup?next=%2Fdashboard">Sign in with GitHub</TextLink>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4">
        {error && <FormAlert>{error.message}</FormAlert>}
        <Field label="Access code" htmlFor="code">
          <Input
            id="code"
            autoFocus
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={16}
            placeholder="ABCD2345"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            className="font-mono tracking-[0.2em]"
          />
        </Field>
        <Button type="submit" variant="primary" className="w-full" disabled={busy || code.trim().length < 4}>
          <KeyRound className="size-4" />
          {busy ? "Checking…" : "Open"}
        </Button>
      </form>
    </AuthShell>
  );
}

function Building({ info }: { info: ShareInfo }) {
  const job = info.job;
  const { step, overall } = progressOf(job);
  const failed = job?.status === "failed";
  return (
    <AuthShell
      title={failed ? "Couldn't build this dashboard" : `Building @${info.login}'s dashboard`}
      subtitle={
        failed
          ? "GitHub didn't answer this time. Open the link again in a few minutes to try again."
          : "Reading public GitHub data for the first time: profile, followers, repositories and contributions. This takes a minute or two."
      }
    >
      {!failed && (
        <div className="space-y-2" role="status" aria-live="polite">
          <div className="flex items-baseline justify-between text-[12.5px]">
            <span className="text-ink-2">
              {job?.status === "queued" ? "Waiting for a free slot" : step ? step.label : "Starting…"}
            </span>
            <span className="tabular-nums text-ink-3">{Math.round(overall * 100)}%</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-white/5">
            <div
              className="h-full rounded-full bg-indigo-2 transition-[width] duration-700"
              style={{ width: `${Math.max(overall * 100, 3)}%` }}
            />
          </div>
        </div>
      )}
    </AuthShell>
  );
}
