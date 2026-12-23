"use client";

import { CircleCheck } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import {
  AuthLoading,
  AuthShell,
  Field,
  FormAlert,
  PasswordChecklist,
  PasswordInput,
  TextLink,
  usePasswordCheck,
} from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { authApi, authMessage } from "@/lib/auth";

/**
 * Where the buttons in our verification and password reset emails lead:
 * /account-link#mode=verifyEmail&code=… The code is after the #, so it stays in the
 * browser: no server log or page statistics ever has it.
 */
export default function AccountLinkPage() {
  const { refresh } = useAuth();
  const started = useRef(false);
  const [code, setCode] = useState("");
  const [email, setEmail] = useState(""); // whose password is being reset
  const [step, setStep] = useState<"checking" | "verified" | "password" | "saved" | "bad">("checking");
  const [error, setError] = useState("");

  useEffect(() => {
    if (started.current) return; // a code works once
    started.current = true;
    const link = new URLSearchParams(window.location.hash.slice(1));
    const given = link.get("code") ?? "";
    const open = async () => {
      if (link.get("mode") === "verifyEmail" && given) {
        await authApi.confirmEmail(given);
        setStep("verified");
        refresh().catch(() => undefined); // signed in here: they can go straight on
      } else if (link.get("mode") === "resetPassword" && given) {
        setEmail(await authApi.checkResetCode(given));
        setCode(given);
        setStep("password");
      } else {
        setError("This link is incomplete. Open it again from the email.");
        setStep("bad");
      }
    };
    open().catch((e) => {
      setError(authMessage(e));
      setStep("bad");
    });
  }, [refresh]);

  if (step === "checking") return <AuthLoading />;
  if (step === "password") return <NewPassword code={code} email={email} onSaved={() => setStep("saved")} />;
  if (step === "bad")
    return (
      <AuthShell
        title="This link doesn't work"
        subtitle="Already used it? Then you're all set: just sign in. Otherwise, sign in to get a new verification email, or ask for a new reset link."
        footer={<TextLink href="/forgot-password">Send a new reset link</TextLink>}
      >
        <div className="space-y-5">
          <FormAlert>{error}</FormAlert>
          <Button asChild variant="primary" className="w-full">
            <Link href="/login">Sign in</Link>
          </Button>
        </div>
      </AuthShell>
    );
  const verified = step === "verified";
  return (
    <AuthShell
      title={verified ? "Your email is verified" : "Your password is changed"}
      subtitle={verified ? "Thanks. You can go on to GitPulse now." : "Sign in with your new password."}
    >
      <div className="space-y-5">
        <div className="flex justify-center">
          <span className="flex size-14 items-center justify-center rounded-2xl border border-hairline bg-glass">
            <CircleCheck className="size-6 text-indigo-lift" />
          </span>
        </div>
        <Button asChild variant="primary" className="w-full">
          <Link href={verified ? "/login" : `/login?email=${encodeURIComponent(email)}`}>
            {verified ? "Continue to GitPulse" : "Sign in"}
          </Link>
        </Button>
      </div>
    </AuthShell>
  );
}

function NewPassword({ code, email, onSaved }: { code: string; email: string; onSaved: () => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const check = usePasswordCheck(password);
  const mismatch = confirm.length > 0 && confirm !== password;
  const canSubmit = check.valid && confirm === password;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setError("");
    setBusy(true);
    try {
      await authApi.resetPassword(code, password);
      onSaved();
    } catch (err) {
      setError(authMessage(err, "Couldn't change the password. Please try again."));
      setBusy(false);
    }
  };

  return (
    <AuthShell
      title="Choose a new password"
      subtitle={
        <>
          For <span className="font-medium text-ink-2">{email}</span>.
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        <FormAlert>{error}</FormAlert>
        {/* Lets password managers save the pair under the right email. */}
        <input type="email" autoComplete="username" value={email} readOnly hidden />
        <Field label="New password" htmlFor="password">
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
          Save password
        </Button>
      </form>
    </AuthShell>
  );
}
