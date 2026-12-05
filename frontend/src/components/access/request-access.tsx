"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { Field, FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { accessApi, authMessage } from "@/lib/auth";

/**
 * The request form, for a signed-in user who hasn't been invited (the
 * invite-only screen). No email field: the request is always for the account
 * they're signed in with, which the API takes from their session.
 */
export function RequestAccessForm({ name, onSent }: { name?: string; onSent: () => void }) {
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await accessApi.request({ name: name ?? "", note });
      onSent();
    } catch (err) {
      setError(authMessage(err, "Couldn't send your request. Please try again."));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <FormAlert>{error}</FormAlert>
      <Field label="Why are you interested?" htmlFor="ra-note">
        <textarea
          id="ra-note"
          required
          minLength={10}
          maxLength={500}
          rows={4}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className="w-full resize-none rounded-control border border-hairline bg-black/20 px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-3 transition hover:border-hairline-strong focus:border-indigo-2/60 focus:shadow-[0_0_0_3px_rgba(99,102,241,0.15)] focus:outline-none"
          placeholder="A line or two, e.g. I maintain a few open-source repos and want long-term traffic history."
        />
        <p className="text-right text-[11.5px] text-ink-3">{note.length}/500</p>
      </Field>
      <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={note.trim().length < 10}>
        Request access
      </Button>
    </form>
  );
}

/**
 * "Request access" wherever it appears (landing page, demo banner). Requests are
 * made from a signed-in account, so where it leads depends on who is looking:
 *
 *   not signed in       → create an account, then the invite-only screen
 *   email not verified  → verify it first
 *   signed in, no invite→ the invite-only screen (request form, or "pending")
 *   already a member    → their dashboard ("Open my dashboard")
 */
export function RequestAccessButton({
  size = "sm",
  label = "Request access",
  className,
}: {
  size?: "sm" | "lg";
  label?: string;
  className?: string;
}) {
  const { status } = useAuth();
  const member = status === "authenticated";
  const href =
    status === "unverified"
      ? "/verify-email?next=%2Fdashboard"
      : status === "forbidden" || member
        ? "/dashboard"
        : "/signup?next=%2Fdashboard";
  const icon = size === "lg" ? "size-4" : "size-3.5";
  return (
    <Button asChild variant="primary" size={size} className={className}>
      <Link href={href}>
        {member ? "Open my dashboard" : label}
        <ArrowRight className={icon} />
      </Link>
    </Button>
  );
}
