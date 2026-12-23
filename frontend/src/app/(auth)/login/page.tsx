"use client";

import { useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import {
  AuthLoading,
  AuthShell,
  Divider,
  Field,
  FormAlert,
  AgreeNote,
  GitHubSignInButton,
  PasswordInput,
  TextLink,
  useAuthRedirect,
} from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/primitives";
import { authApi, authMessage } from "@/lib/auth";

export default function LoginPage() {
  const status = useAuthRedirect("anonymous");
  const params = useSearchParams();

  const [email, setEmail] = useState(params.get("email") ?? "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Where to go after signing in; passed on to the sign-up link too.
  const next = params.get("next");
  const nextQs = next ? `?next=${encodeURIComponent(next)}` : "";

  if (status !== "anonymous") return <AuthLoading />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      // On success the auth provider picks up the new user and useAuthRedirect
      // moves on (to the dashboard, or to verify-email if not verified yet).
      await authApi.signIn(email, password);
    } catch (err) {
      setError(authMessage(err, "Sign in failed. Please try again."));
      setBusy(false);
    }
  };

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Sign in to your GitPulse dashboard."
      footer={
        <>
          New to GitPulse? <TextLink href={`/signup${nextQs}`}>Create an account</TextLink>
        </>
      }
    >
      <div className="space-y-4">
        {params.get("signed_out") === "1" && !error && (
          <FormAlert tone="info">You were signed out. Sign in again to continue.</FormAlert>
        )}
        <FormAlert>{error}</FormAlert>
        <GitHubSignInButton onError={setError} />
        <AgreeNote />
        <Divider>or sign in with a password</Divider>
      </div>

      <form onSubmit={submit} className="mt-4 space-y-4" noValidate>

        <Field label="Email or GitHub username" htmlFor="email">
          <Input
            id="email"
            type="text"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com or your-github-login"
          />
        </Field>

        <Field
          label="Password"
          htmlFor="password"
          hint={
            <TextLink
              href={`/forgot-password${email.includes("@") ? `?email=${encodeURIComponent(email.trim())}` : ""}`}
            >
              <span className="text-[12.5px]">Forgot password?</span>
            </TextLink>
          }
        >
          <PasswordInput
            id="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>

        <Button
          type="submit"
          variant="secondary"
          className="w-full"
          loading={busy}
          disabled={!email.trim() || !password}
        >
          Sign in
        </Button>
      </form>
    </AuthShell>
  );
}
