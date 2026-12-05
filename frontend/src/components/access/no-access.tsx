"use client";

import { Clock, ExternalLink, Eye, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { AuthLoading, AuthShell, FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { PROD_URL } from "@/lib/app-env";
import { accessApi, type AccessRequest } from "@/lib/auth";
import { RequestAccessForm } from "./request-access";

/** Shown to signed-in users who aren't invited yet. */
export function NoAccess() {
  const { user, signOut, refresh } = useAuth();
  const [request, setRequest] = useState<AccessRequest["status"] | null | undefined>(undefined);
  const [checked, setChecked] = useState(false);
  const [adminsOnly, setAdminsOnly] = useState(false);

  const load = useCallback(
    () =>
      accessApi
        .status()
        .then((s) => {
          // Approved since this page loaded: go straight in.
          if (s.has_access) void refresh();
          else {
            setAdminsOnly(s.mode === "admins");
            setRequest(s.request);
          }
        })
        .catch(() => setRequest((r) => (r === undefined ? null : r))),
    [refresh],
  );

  useEffect(() => {
    void load();
  }, [load]);

  if (request === undefined) return <AuthLoading />;

  const footer = (
    <>
      Signed in as {user?.email} ·{" "}
      <button onClick={() => signOut()} className="font-medium text-indigo-lift transition hover:text-white">
        Sign out
      </button>
    </>
  );

  // The dev environment: nobody but admins, and nothing to ask for.
  if (adminsOnly) {
    return (
      <AuthShell
        title="Admins only"
        subtitle="This is the development copy of GitPulse, where new changes are tested before they go live. Only admins can use it."
        footer={footer}
      >
        <div className="space-y-4">
          <div className="flex justify-center">
            <span className="flex size-14 items-center justify-center rounded-2xl border border-hairline bg-glass">
              <ShieldCheck className="size-6 text-indigo-lift" />
            </span>
          </div>
          <Button asChild className="w-full gap-2">
            <a href={PROD_URL}>
              Go to GitPulse <ExternalLink className="size-4" />
            </a>
          </Button>
        </div>
      </AuthShell>
    );
  }

  if (request === "pending") {
    return (
      <AuthShell
        title="Request pending"
        subtitle="Thanks for your interest! Your request is waiting for approval. You'll get in as soon as it's approved."
        footer={footer}
      >
        <div className="space-y-4">
          <div className="flex justify-center">
            <span className="flex size-14 items-center justify-center rounded-2xl border border-hairline bg-glass">
              <Clock className="size-6 text-indigo-lift" />
            </span>
          </div>
          {checked && <FormAlert tone="info">Not approved yet. We&apos;ll let you in as soon as it is.</FormAlert>}
          <Button
            variant="secondary"
            className="w-full"
            onClick={() => void load().then(() => setChecked(true))}
          >
            Check again
          </Button>
          <ViewDemoButton />
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="GitPulse is invite-only"
      subtitle={
        request === "rejected"
          ? "Your earlier request wasn't approved. You're welcome to send a new one."
          : "Your account hasn't been invited yet. Tell us a little about yourself, and you'll be let in once your request is approved."
      }
      footer={footer}
    >
      {request === "rejected" && <div className="mb-4"><FormAlert tone="info">You can update your note and ask again.</FormAlert></div>}
      {/* Sent: straight to the "Request pending" screen above. */}
      <RequestAccessForm name={user?.displayName ?? ""} onSent={() => setRequest("pending")} />
      <div className="mt-3">
        <ViewDemoButton />
      </div>
    </AuthShell>
  );
}

/** Uninvited users can still look around a real dashboard. */
function ViewDemoButton() {
  return (
    <Button asChild variant="ghost" className="w-full gap-2">
      <Link href="/demo/dashboard">
        <Eye className="size-4" /> Meanwhile, view the live demo
      </Link>
    </Button>
  );
}
