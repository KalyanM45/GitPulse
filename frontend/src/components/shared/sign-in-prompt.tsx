"use client";

import { Github, Lock, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { AgreeNote, FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/overlays";
import { authApi, authMessage } from "@/lib/auth";
import { cn } from "@/lib/utils";
import { type ShareInfo, clearShareSession, shareSession } from "@/lib/share";

/**
 * Shared pages show someone's public data; signing in with GitHub unlocks the
 * rest (traffic, profile views, Year in Pulse) and keeps everything collected
 * so far. This puts that one step everywhere it's useful: a slim bar on top,
 * locked previews in place of the owner-only sections, and one pop-up, about
 * 20 seconds in or on opening a locked section. "Maybe later" quiets the
 * pop-up for a day.
 */

const LATER_KEY = "gitpulse.shared.later";
const DAY = 24 * 60 * 60 * 1000;
const POPUP_AFTER = 20_000;

const Ctx = createContext<() => void>(() => {});

/** Opens the sign-in pop-up (a no-op outside shared pages). */
export const useSignInPrompt = () => useContext(Ctx);

function snoozed(): boolean {
  try {
    return Date.now() - Number(localStorage.getItem(LATER_KEY) ?? 0) < DAY;
  } catch {
    return false;
  }
}

export function SignInPromptProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<ShareInfo | null>(null);
  useEffect(() => setInfo(shareSession()?.info ?? null), []);

  useEffect(() => {
    if (snoozed()) return;
    const t = setTimeout(() => setOpen(true), POPUP_AFTER);
    return () => clearTimeout(t);
  }, []);

  const show = useCallback(() => setOpen(true), []);
  const later = () => {
    try {
      localStorage.setItem(LATER_KEY, String(Date.now()));
    } catch {}
    setOpen(false);
  };

  return (
    <Ctx.Provider value={show}>
      <SignInBar info={info} />
      {children}
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : later())}>
        <DialogContent
          title={info ? `Is this you, @${info.login}?` : "See your full analytics"}
          description="Sign in with GitHub to see everything only you can: who views your repositories, where they come from, your profile views and your Year in Pulse."
        >
          <div className="space-y-4 px-6 py-5">
            <ul className="space-y-2 text-[13px] text-ink-2">
              {[
                "Views, clones and referrers for every repository",
                "Profile views, day by day",
                "Year in Pulse: your year as a video to share",
                "Everything collected so far stays yours",
              ].map((t) => (
                <li key={t} className="flex items-start gap-2">
                  <Sparkles className="mt-0.5 size-3.5 shrink-0 text-indigo-lift" />
                  {t}
                </li>
              ))}
            </ul>
            <GitHubButton className="w-full" />
            <AgreeNote />
            <Button variant="ghost" size="sm" className="w-full" onClick={later}>
              Maybe later
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Ctx.Provider>
  );
}

/** Signs in with the GitHub pop-up, then opens the visitor's own dashboard. */
export function GitHubButton({
  className,
  size,
  label = "Sign in with GitHub",
}: {
  className?: string;
  size?: "sm";
  label?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className={cn("space-y-2", className)}>
      <Button
        type="button"
        variant="primary"
        size={size}
        className="w-full gap-2"
        loading={busy}
        onClick={async () => {
          setError("");
          setBusy(true);
          try {
            await authApi.signInWithGitHub();
            clearShareSession();
            router.push("/dashboard");
          } catch (err) {
            setError(authMessage(err, "Couldn't sign in with GitHub. Please try again."));
            setBusy(false);
          }
        }}
      >
        {!busy && <Github className="size-4" />}
        {busy ? "Waiting for GitHub…" : label}
      </Button>
      {error && <FormAlert>{error}</FormAlert>}
    </div>
  );
}

/** The slim bar on top of every shared page. */
function SignInBar({ info }: { info: ShareInfo | null }) {
  const show = useSignInPrompt();
  return (
    <div className="mb-6 rounded-panel border border-indigo-2/25 bg-indigo-2/10 px-4 py-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[12.5px]">
        <p className="text-ink-2">
          You&apos;re seeing {info ? <span className="font-medium text-ink">@{info.login}</span> : "a"}
          {info ? "'s" : ""} public data. Sign in with GitHub to see your traffic, profile views and Year in Pulse.
        </p>
        <Button size="sm" variant="primary" className="h-7 gap-1.5 px-2.5 text-[12px]" onClick={show}>
          <Github className="size-3.5" />
          Sign in with GitHub
        </Button>
      </div>
    </div>
  );
}

/**
 * An owner-only section: a blurred sample of what's there once signed in, with a
 * lock and the way in. Clicking anywhere opens the pop-up.
 */
/** A blurred sample with a lock. Opens the sign-in pop-up on shared pages; `onOpen`
 *  and `action` replace that (the demo sends visitors to sign in instead). */
export function LockedSection({
  title,
  children,
  className,
  onOpen,
  action = "Sign in with GitHub to unlock",
}: {
  title: string;
  children: ReactNode;
  className?: string;
  onOpen?: () => void;
  action?: string;
}) {
  const show = useSignInPrompt();
  return (
    <button
      type="button"
      onClick={onOpen ?? show}
      className={cn(
        "group relative block w-full overflow-hidden rounded-panel border border-hairline bg-surface text-left",
        className,
      )}
    >
      <SampleChart />
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-base/40 px-6 text-center">
        <span className="flex size-9 items-center justify-center rounded-full border border-hairline bg-surface">
          <Lock className="size-4 text-ink-2" />
        </span>
        <p className="text-[13.5px] font-medium text-ink">{title}</p>
        <p className="max-w-sm text-[12.5px] text-ink-3">{children}</p>
        <span className="mt-1 inline-flex items-center gap-1.5 rounded-md bg-indigo-2 px-3 py-1.5 text-[12.5px] font-medium text-white transition group-hover:brightness-110">
          <Github className="size-3.5" />
          {action}
        </span>
      </div>
    </button>
  );
}

/** Made-up bars, blurred: a hint of the chart, never real numbers. */
function SampleChart() {
  const bars = [32, 45, 38, 60, 52, 70, 64, 80, 58, 74, 90, 68, 84, 96, 72, 88, 62, 78, 94, 86];
  return (
    <div aria-hidden className="pointer-events-none flex h-56 select-none items-end gap-1.5 p-6 blur-[6px]">
      {bars.map((h, i) => (
        <span key={i} className="flex-1 rounded-t-sm bg-indigo-2/50" style={{ height: `${h}%` }} />
      ))}
    </div>
  );
}
