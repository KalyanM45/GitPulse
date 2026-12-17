"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import {
  AuthLoading,
  AuthShell,
  Field,
  FormAlert,
  PasswordChecklist,
  PasswordInput,
  usePasswordCheck,
} from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { authApi, authMessage, safeNext } from "@/lib/auth";

/**
 * Right after signing up with GitHub: add a password, so the account can also be
 * signed in to with its email or GitHub username where GitHub isn't signed in
 * (a phone, say). Optional: "Later" skips it, and Settings can add one any time.
 * The first sync runs meanwhile.
 */
export default function SetPasswordPage() {
  const { status, user, needsPassword, refresh, reloadAppUser, signOut } = useAuth();
  const router = useRouter();
  const next = safeNext(useSearchParams().get("next"));

  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const check = usePasswordCheck(password);

  const ready = status === "authenticated" && needsPassword;
  useEffect(() => {
    if (status === "loading") return;
    if (status === "anonymous") router.replace("/login");
    else if (status === "unverified") router.replace("/verify-email");
    else if (!needsPassword) router.replace(next);
  }, [status, needsPassword, next, router]);

  if (!ready || !user) return <AuthLoading />;

  const mismatch = confirm.length > 0 && confirm !== password;
  const canSubmit = check.valid && confirm === password;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setError("");
    setBusy(true);
    try {
      await authApi.setPassword(password);
      await refresh(); // needsPassword turns false and the effect above moves on
    } catch (err) {
      setError(authMessage(err, "Couldn't set the password. Please try again."));
      setBusy(false);
    }
  };

  const later = async () => {
    setError("");
    setSkipping(true);
    try {
      await authApi.skipPassword();
      await reloadAppUser(); // password_skipped turns needsPassword false
    } catch (err) {
      setError(authMessage(err, "Couldn't skip this step. Please try again."));
      setSkipping(false);
    }
  };

  return (
    <AuthShell
      title="Set a password"
      subtitle={
        <>
          Your account is <span className="font-medium text-ink-2">{user.email}</span>. With a password you can sign
          in with your email or GitHub username too, on devices where GitHub isn&apos;t signed in. Optional: you
          can add one later in Settings. Your first sync is already running.
        </>
      }
      footer={
        <>
          Not you?{" "}
          <button
            type="button"
            onClick={() => signOut()}
            className="font-medium text-indigo-lift transition hover:text-white"
          >
            Sign out
          </button>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        <FormAlert>{error}</FormAlert>
        {/* Lets password managers save the pair under the right email. */}
        <input type="email" autoComplete="username" value={user.email ?? ""} readOnly hidden />

        <Field label="Password" htmlFor="password">
          <PasswordInput
            id="password"
            autoComplete="new-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-describedby="password-rules"
            autoFocus
          />
          <div id="password-rules">
            <PasswordChecklist rules={check.rules} />
          </div>
        </Field>

        <Field label="Confirm password" htmlFor="confirm">
          <PasswordInput
            id="confirm"
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            aria-invalid={mismatch || undefined}
          />
          {mismatch && <p className="text-[12.5px] text-negative">Passwords don&apos;t match.</p>}
        </Field>

        <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={!canSubmit}>
          Save password and continue
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="w-full"
          loading={skipping}
          disabled={busy}
          onClick={later}
        >
          Later
        </Button>
      </form>
    </AuthShell>
  );
}
