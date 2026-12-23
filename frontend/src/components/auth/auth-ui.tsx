"use client";

import { motion } from "framer-motion";
import { Check, CircleAlert, Eye, EyeOff, Github, Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  forwardRef,
  useEffect,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import { Panel } from "@/components/ui/card";
import { Input } from "@/components/ui/primitives";
import { authApi, authMessage, checkPassword, safeNext, type PasswordRule } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAuth, type AuthStatus } from "./auth-provider";
import { DevBadge } from "@/components/ui/dev-badge";
import { LogoMark } from "@/components/ui/logo";

/** Centered card on the app's ambient backdrop, shared by every auth screen. */
export function AuthShell({
  title,
  subtitle,
  children,
  legal,
  footer,
}: {
  title: string;
  subtitle?: ReactNode;
  /** The terms line under the card, on pages that sign someone in or up. */
  legal?: "signing in" | "signing up";
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div data-app-shell className="relative flex min-h-dvh items-center justify-center bg-base px-4 py-12">
      <motion.main
        id="main"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-[400px]"
      >
        <Link href="/" className="mb-8 flex items-center justify-center gap-2.5" aria-label="GitPulse home">
          <LogoMark />
          <span className="text-base font-semibold tracking-tight text-ink">GitPulse</span>
          <DevBadge />
        </Link>

        <Panel className="p-6 sm:p-8">
          <h1 className="text-xl font-semibold tracking-tight text-ink">{title}</h1>
          {subtitle && <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-3">{subtitle}</p>}
          <div className="mt-6">{children}</div>
        </Panel>

        {legal && (
          <div className="mt-5">
            <AgreeNote action={legal} />
          </div>
        )}
        {footer && <p className="mt-6 text-center text-[13px] text-ink-3">{footer}</p>}
      </motion.main>
    </div>
  );
}

export function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={htmlFor} className="text-[13px] font-medium text-ink-2">
          {label}
        </label>
        {hint}
      </div>
      {children}
    </div>
  );
}

export function FormAlert({ tone = "error", children }: { tone?: "error" | "info"; children: ReactNode }) {
  if (!children) return null;
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2.5 rounded-control border px-3.5 py-2.5 text-[13px] leading-relaxed",
        tone === "error"
          ? "border-negative/25 bg-negative/10 text-negative"
          : "border-indigo-2/30 bg-indigo-2/10 text-indigo-lift",
      )}
    >
      {tone === "error" ? (
        <CircleAlert className="mt-0.5 size-4 shrink-0" />
      ) : (
        <Check className="mt-0.5 size-4 shrink-0" />
      )}
      <span>{children}</span>
    </div>
  );
}

/** Password input with a show/hide toggle. */
export const PasswordInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function PasswordInput({ className, ...props }, ref) {
    const [visible, setVisible] = useState(false);
    return (
      <div className="relative">
        <Input
          ref={ref}
          type={visible ? "text" : "password"}
          className={cn("pr-10", className)}
          maxLength={128}
          {...props}
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
          className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-control text-ink-3 transition hover:text-ink focus-visible:outline-2 focus-visible:outline-indigo-lift"
        >
          {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
    );
  },
);

/**
 * Checks a password against the policy configured in the Firebase console, so the
 * rules on screen always match what Firebase will enforce.
 */
export function usePasswordCheck(password: string) {
  const [state, setState] = useState<{ valid: boolean; rules: PasswordRule[] }>({ valid: false, rules: [] });
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      checkPassword(password).then((r) => live && setState(r));
    }, 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [password]);
  return state;
}

export function PasswordChecklist({ rules }: { rules: PasswordRule[] }) {
  if (!rules.length) return null;
  return (
    <ul className="mt-2 space-y-1" aria-label="Password requirements">
      {rules.map((r) => (
        <li
          key={r.label}
          className={cn(
            "flex items-center gap-2 text-[12.5px] transition-colors",
            r.ok ? "text-positive" : "text-ink-3",
          )}
        >
          <span
            className={cn(
              "flex size-3.5 items-center justify-center rounded-full border",
              r.ok ? "border-positive bg-positive/15" : "border-hairline-strong",
            )}
          >
            {r.ok && <Check className="size-2.5" strokeWidth={3} />}
          </span>
          {r.label}
          <span className="sr-only">{r.ok ? "(met)" : "(not met)"}</span>
        </li>
      ))}
    </ul>
  );
}

/** "Resend" with a countdown so people can't hammer the button. */
export function ResendButton({
  onResend,
  seconds = 60,
  label = "Resend email",
}: {
  onResend: () => Promise<void>;
  seconds?: number;
  label?: string;
}) {
  const [left, setLeft] = useState(seconds);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);

  return (
    <button
      type="button"
      disabled={left > 0 || busy}
      onClick={async () => {
        setBusy(true);
        try {
          await onResend();
        } finally {
          setBusy(false);
          setLeft(seconds);
        }
      }}
      className="inline-flex items-center gap-1.5 text-[13px] font-medium text-indigo-lift transition hover:text-white disabled:cursor-not-allowed disabled:text-ink-3"
    >
      {busy && <Loader2 className="size-3.5 animate-spin" />}
      {left > 0 ? `${label} in ${left}s` : label}
    </button>
  );
}

export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="font-medium text-indigo-lift transition hover:text-white">
      {children}
    </Link>
  );
}

/**
 * "Continue with GitHub": one GitHub window signs in (or creates the account) and
 * connects GitHub. On success the auth provider picks up the user and the page's
 * redirect moves on; errors go to `onError`.
 */
export function GitHubSignInButton({
  label = "Continue with GitHub",
  onError,
}: {
  label?: string;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      variant="primary"
      className="w-full gap-2"
      loading={busy}
      onClick={async () => {
        onError("");
        setBusy(true);
        try {
          await authApi.signInWithGitHub();
        } catch (err) {
          onError(authMessage(err, "Couldn't sign in with GitHub. Please try again."));
          setBusy(false);
        }
      }}
    >
      {!busy && <Github className="size-4" />}
      {busy ? "Waiting for GitHub…" : label}
    </Button>
  );
}

/** The usual line on every page that can make an account. The server records which
 * version was shown (TERMS_VERSION in backend/app/auth/users.py). */
export function AgreeNote({ action = "signing in" }: { action?: "signing in" | "signing up" }) {
  const link = "underline decoration-ink-3/60 underline-offset-2 transition-colors hover:text-ink";
  return (
    <p className="text-center text-[12px] leading-relaxed text-ink-3">
      By {action}, you agree to our{" "}
      <Link href="/terms" target="_blank" className={link}>
        Terms
      </Link>{" "}
      and{" "}
      <Link href="/privacy" target="_blank" className={link}>
        Privacy Policy
      </Link>
      .
    </p>
  );
}

/** A thin rule with a word in the middle ("or"). */
export function Divider({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 text-[12px] text-ink-3" role="separator">
      <span className="h-px flex-1 bg-hairline" />
      {children}
      <span className="h-px flex-1 bg-hairline" />
    </div>
  );
}

/** Full-screen spinner while the session is being checked. */
export function AuthLoading() {
  return (
    <div data-app-shell className="flex min-h-dvh items-center justify-center bg-base" aria-busy="true">
      <Loader2 className="size-6 animate-spin text-ink-3" aria-label="Loading" />
    </div>
  );
}

/**
 * Sends people to the right screen for their sign-in state. Each auth page names
 * the one state it serves; everyone else is redirected. Returns the status so the
 * page can show a spinner until it's settled.
 */
export function useAuthRedirect(serves: "anonymous" | "unverified"): AuthStatus {
  const { status } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  useEffect(() => {
    if (status === "loading" || status === serves) return;
    // Carry ?next= through sign-in and verification, so a visitor lands back on
    // the page that sent them to sign in.
    const next = params.get("next");
    const keep = next ? `?next=${encodeURIComponent(safeNext(next))}` : "";
    if (status === "anonymous") router.replace(`/login${keep}`);
    else if (status === "unverified") router.replace(`/verify-email${keep}`);
    else router.replace(safeNext(next));
  }, [status, serves, router, params]);
  return status;
}
