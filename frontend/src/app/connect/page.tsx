"use client";

import { AlertTriangle, ArrowRight, Check, Eye, Github, Hourglass, Loader2, Lock, ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { AuthLoading, AuthShell, FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { authMessage, githubApi, type GitHubPreview, type SyncJob } from "@/lib/auth";
import { getGitHubAccessToken } from "@/lib/firebase";
import { reportProblem } from "@/lib/report";
import { cn } from "@/lib/utils";
import { sizedAvatar } from "@/lib/format";
import { waitLabel } from "@/components/shell/sync-progress";

const DEFAULT_STEPS = [
  { id: "profile", label: "Profile" },
  { id: "followers", label: "Followers" },
  { id: "following", label: "Following" },
  { id: "repos", label: "Repositories & traffic" },
  { id: "contributions", label: "Contributions" },
];

export default function ConnectPage() {
  const { status, appUser, needsPassword, reloadAppUser, signOut } = useAuth();
  const router = useRouter();
  const [job, setJob] = useState<SyncJob | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // Signed in to GitHub, waiting for the user to confirm the link (token kept in memory only).
  const [pending, setPending] = useState<{ token: string; account: GitHubPreview } | null>(null);

  // Only signed-in, verified users belong here.
  useEffect(() => {
    if (status === "anonymous") router.replace("/login?next=/connect");
    else if (status === "unverified") router.replace("/verify-email");
    else if (status === "forbidden") router.replace("/dashboard");
    else if (status === "authenticated" && needsPassword) router.replace("/set-password?next=/connect");
  }, [status, needsPassword, router]);

  useEffect(() => {
    if (appUser?.sync) setJob(appUser.sync);
  }, [appUser?.sync]);

  const gh = appUser?.github;
  const connected = !!gh?.connected && !gh.needs_reconnect;
  // Waiting in line for a free slot: followed like a running sync; it starts by itself.
  const queued = job?.status === "queued";
  const running = job?.status === "running" || queued;
  // The GitHub account this login is permanently linked to, if any.
  const linkedLogin = gh?.linked_login || (gh?.connected ? gh.login : undefined);

  // Already connected with data and nothing in progress: nothing to do here.
  useEffect(() => {
    if (status === "authenticated" && connected && appUser?.last_synced_at && !running && job?.status !== "failed") {
      router.replace("/dashboard");
    }
  }, [status, connected, appUser?.last_synced_at, running, job?.status, router]);

  // Follow the sync while it runs.
  const poll = useCallback(async () => {
    try {
      const j = await githubApi.syncStatus();
      setJob(j);
      if (j.status === "done") {
        await reloadAppUser();
        router.replace("/dashboard");
      } else if (j.status === "failed") {
        await reloadAppUser();
      }
    } catch {
      /* transient; next tick retries */
    }
  }, [reloadAppUser, router]);

  useEffect(() => {
    if (!running) return;
    const t = setInterval(poll, 3000);
    return () => clearInterval(t);
  }, [running, poll]);

  if (status !== "authenticated" || !appUser || needsPassword) return <AuthLoading />;

  const connect = async () => {
    setError("");
    setBusy(true);
    try {
      const token = await getGitHubAccessToken();
      const account = await githubApi.preview(token);
      if (account.already_linked) {
        await finishConnect(token, false); // reconnecting the account they already linked
      } else {
        setPending({ token, account }); // first link: show who is being linked, and ask
      }
    } catch (err) {
      reportProblem("connect", err);
      setError(authMessage(err, "Couldn't connect GitHub. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  const finishConnect = async (token: string, confirmed: boolean) => {
    const me = await githubApi.connect(token, confirmed);
    setPending(null);
    setJob(me.sync);
    await reloadAppUser();
  };

  const confirmLink = async () => {
    if (!pending) return;
    setError("");
    setBusy(true);
    try {
      await finishConnect(pending.token, true);
    } catch (err) {
      reportProblem("connect", err);
      setError(authMessage(err, "Couldn't connect GitHub. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  const retry = async () => {
    setError("");
    setBusy(true);
    try {
      setJob(await githubApi.startSync());
    } catch (err) {
      setError(authMessage(err, "Couldn't start the sync."));
    } finally {
      setBusy(false);
    }
  };

  // ── Step 1b: confirm which GitHub account gets linked to this email ──
  if (!connected && pending) {
    const acc = pending.account;
    return (
      <AuthShell
        title="Link this GitHub account?"
        subtitle="Check that this is the right GitHub account before continuing."
        footer={
          <>
            Signed in as {appUser.email} ·{" "}
            <button onClick={() => signOut()} className="font-medium text-indigo-lift transition hover:text-white">
              Sign out
            </button>
          </>
        }
      >
        <div className="space-y-5">
          <div className="flex items-center gap-3 rounded-control border border-hairline bg-glass px-4 py-3">
            {acc.avatar_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={sizedAvatar(acc.avatar_url, 40)} alt="" className="size-10 rounded-full" />
            ) : (
              <Github className="size-10 text-ink-2" />
            )}
            <div className="min-w-0 text-[13.5px] leading-snug">
              <div className="truncate font-medium text-ink">@{acc.login}</div>
              {acc.name && <div className="truncate text-ink-3">{acc.name}</div>}
            </div>
          </div>

          <div className="flex gap-3 rounded-control border border-warning/30 bg-warning/10 px-3.5 py-3 text-[13px] leading-relaxed text-ink-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
            <span>
              Your GitPulse account <b className="font-medium text-ink">{acc.email}</b> will be permanently linked to
              GitHub <b className="font-medium text-ink">@{acc.login}</b>. All your dashboard data comes from this
              account. <b className="font-medium text-ink">You can&apos;t change it later</b>, even by disconnecting.
              Only an admin can.
            </span>
          </div>

          <FormAlert>{error}</FormAlert>

          <div className="space-y-2.5">
            <Button variant="primary" className="w-full gap-2" onClick={confirmLink} loading={busy}>
              {!busy && <Check className="size-4" />}
              Yes, link @{acc.login}
            </Button>
            <Button
              variant="secondary"
              className="w-full"
              disabled={busy}
              onClick={() => {
                setPending(null);
                setError("");
              }}
            >
              Use a different GitHub account
            </Button>
            <p className="text-center text-[12px] leading-relaxed text-ink-3">
              Not you? Sign out of GitHub at{" "}
              <a
                href="https://github.com/logout"
                target="_blank"
                rel="noreferrer"
                className="font-medium text-indigo-lift hover:text-white"
              >
                github.com/logout
              </a>
              , or pick another account when GitHub asks, then connect again.
            </p>
          </div>
        </div>
      </AuthShell>
    );
  }

  // ── Step 1: connect ──
  if (!connected) {
    return (
      <AuthShell
        title={gh?.needs_reconnect ? "Reconnect GitHub" : "Connect your GitHub"}
        subtitle="GitPulse reads your GitHub account to build your dashboard: followers, repositories, traffic and contributions."
        footer={
          <>
            Signed in as {appUser.email} ·{" "}
            <button onClick={() => signOut()} className="font-medium text-indigo-lift transition hover:text-white">
              Sign out
            </button>
          </>
        }
      >
        <div className="space-y-5">
          <ul className="space-y-3 text-[13px] leading-relaxed text-ink-2">
            <li className="flex gap-3">
              <Eye className="mt-0.5 size-4 shrink-0 text-indigo-lift" />
              <span>
                <b className="font-medium text-ink">Read access</b> to your profile, followers and repositories,
                including repository traffic (views and clones). GitHub only shares traffic with the{" "}
                <code className="rounded bg-white/5 px-1 font-mono text-[12px]">repo</code> permission, so it will ask
                for that.
              </span>
            </li>
            <li className="flex gap-3">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-indigo-lift" />
              <span>GitPulse never changes anything on your GitHub account.</span>
            </li>
            <li className="flex gap-3">
              <Lock className="mt-0.5 size-4 shrink-0 text-indigo-lift" />
              <span>
                Your access token is stored encrypted.{" "}
                {linkedLogin ? (
                  <>
                    This account is linked to GitHub{" "}
                    <b className="font-medium text-ink">@{linkedLogin}</b>: sign in to GitHub as that account.
                  </>
                ) : (
                  <>You&apos;ll confirm which GitHub account to link before anything is saved. The link is permanent.</>
                )}
              </span>
            </li>
          </ul>

          {gh?.needs_reconnect && !error && (
            <FormAlert tone="info">
              {gh.reconnect_reason === "token_unreadable"
                ? "GitPulse can no longer read your saved GitHub access after a server change. Connect again; your history is kept."
                : "GitHub stopped accepting GitPulse's access. This happens if access was revoked on GitHub, or GitHub replaced it after several newer sign-ins. Connect again; your history is kept."}
            </FormAlert>
          )}
          <FormAlert>{error}</FormAlert>

          <Button variant="primary" className="w-full gap-2" onClick={connect} loading={busy}>
            {!busy && <Github className="size-4" />}
            {busy ? "Waiting for GitHub…" : "Connect GitHub"}
          </Button>
        </div>
      </AuthShell>
    );
  }

  // ── Step 2: sync progress ──
  const steps = job?.steps?.length ? job.steps : DEFAULT_STEPS;
  const currentIdx = running ? steps.findIndex((s) => s.id === job?.step) : -1;
  const failed = job?.status === "failed";
  const idleWithoutData = !running && !failed && !appUser.last_synced_at;

  return (
    <AuthShell
      title={failed ? "Sync didn't finish" : idleWithoutData ? "Ready to sync" : queued ? "You're in line" : "Analysing your GitHub"}
      subtitle={
        <>
          Connected as{" "}
          <span className="font-medium text-ink-2">@{gh?.login}</span>.{" "}
          {queued
            ? "Lots of people are syncing right now. Yours starts by itself and keeps its place if you leave this page."
            : running && "This can take a few minutes. You can leave this page and come back."}
        </>
      }
    >
      <div className="space-y-5">
        {queued && (
          <div className="flex items-center gap-4 rounded-xl border border-hairline bg-white/[0.02] px-4 py-3.5" role="status" aria-live="polite">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-indigo-2/15 text-indigo-lift">
              <Hourglass className="size-4.5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-medium text-ink">
                {job?.queue ? (
                  <>
                    <span className="tnum">#{job.queue.position}</span> in line
                    {job.queue.ahead > 0 && (
                      <span className="font-normal text-ink-3"> · {job.queue.ahead} ahead of you</span>
                    )}
                  </>
                ) : (
                  "Waiting for a free slot"
                )}
              </p>
              <p className="mt-0.5 text-[12.5px] text-ink-3">{waitLabel(job?.queue)}</p>
            </div>
          </div>
        )}
        <ol className="space-y-2.5" aria-label="Sync progress">
          {steps.map((s, i) => {
            const done = running ? i < currentIdx : job?.status === "done";
            const active = running && i === currentIdx;
            return (
              <li
                key={s.id}
                className={cn(
                  "flex items-center gap-3 text-[13.5px]",
                  done ? "text-ink-2" : active ? "text-ink" : "text-ink-3",
                )}
              >
                <span
                  className={cn(
                    "flex size-6 items-center justify-center rounded-full border",
                    done && "border-positive/40 bg-positive/15 text-positive",
                    active && "border-indigo-2/50 bg-indigo-2/15 text-indigo-lift",
                    !done && !active && "border-hairline",
                  )}
                >
                  {done ? (
                    <Check className="size-3.5" strokeWidth={3} />
                  ) : active ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : null}
                </span>
                {s.label}
                <span className="sr-only">{done ? "(done)" : active ? "(in progress)" : "(waiting)"}</span>
              </li>
            );
          })}
        </ol>

        <FormAlert>{error || (failed ? job?.error : "")}</FormAlert>

        {(failed || idleWithoutData) && (
          <Button variant="primary" className="w-full" onClick={retry} loading={busy}>
            {failed ? "Try again" : "Start sync"}
          </Button>
        )}
        {failed && job?.error?.includes("Reconnect") && (
          <Button variant="secondary" className="w-full gap-2" onClick={connect} loading={busy}>
            <Github className="size-4" /> Reconnect GitHub
          </Button>
        )}
        {running && appUser.last_synced_at && (
          <div className="space-y-2">
            <Button variant="secondary" className="w-full gap-2" onClick={() => router.push("/dashboard")}>
              Go to dashboard <ArrowRight className="size-4" />
            </Button>
            <p className="text-center text-[12px] text-ink-3">It updates when the sync finishes.</p>
          </div>
        )}
      </div>
    </AuthShell>
  );
}
