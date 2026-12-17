"use client";

import { KeyRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { AuthShell, Field, FormAlert, TextLink } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/primitives";
import { openShare, ShareError, shareSession } from "@/lib/share";

/**
 * /shared#<link token>: asks for the access code sent with the link, then opens
 * the shared dashboard. The token stays after the # so it never reaches a
 * server log; it and the code are kept for this tab only (lib/share.ts).
 */
export default function SharedEntry() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<{ message: string; code: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const fromHash = window.location.hash.replace(/^#/, "").trim();
    setToken(fromHash || shareSession()?.token || "");
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      await openShare(token, code);
      router.push("/shared/dashboard");
    } catch (err) {
      const e2 = err as ShareError;
      setError({ message: e2.message, code: e2.code });
      setBusy(false);
    }
  }

  if (token === null) return null;

  if (!token || error?.code === "share_not_found" || error?.code === "share_claimed") {
    return (
      <AuthShell
        title={error?.code === "share_claimed" ? "This page has moved" : "Link not valid"}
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
          Is this your GitHub account? <TextLink href="/signup?next=%2Fdashboard">Sign up with GitHub</TextLink>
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
