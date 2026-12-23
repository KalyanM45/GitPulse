"use client";

import { MailCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { AuthLoading, AuthShell, FormAlert, ResendButton, useAuthRedirect } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { authApi, authMessage } from "@/lib/auth";
import { BASE_PATH } from "@/lib/base-path";
import { firebaseAuth } from "@/lib/firebase";

export default function VerifyEmailPage() {
  const status = useAuthRedirect("unverified");
  const { user, refresh, signOut } = useAuth();

  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [checking, setChecking] = useState(false);
  // Until it's known whether they really have to verify (see authApi.restoreVerified).
  const [asked, setAsked] = useState(false);

  useEffect(() => {
    if (status !== "unverified" || asked) return;
    authApi
      .restoreVerified()
      .then((verified) => (verified ? refresh() : undefined))
      .catch(() => undefined)
      .finally(() => setAsked(true));
  }, [status, asked, refresh]);

  // Notice the click on the link (usually in another tab) without a manual refresh:
  // re-check every few seconds while this tab is visible.
  useEffect(() => {
    if (status !== "unverified") return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") refresh().catch(() => undefined);
    }, 5000);
    return () => clearInterval(t);
  }, [status, refresh]);

  if (status !== "unverified" || !asked) return <AuthLoading />;

  // A full page load, so the sign-in page's own redirect can't win.
  const startOver = async () => {
    await signOut();
    window.location.assign(`${BASE_PATH}/signup`);
  };

  const check = async () => {
    setError("");
    setChecking(true);
    try {
      await refresh();
      // Still here = still unverified (otherwise the redirect has already fired).
      if (!firebaseAuth().currentUser?.emailVerified) setInfo("Not verified yet. Click the link in the email, then try again.");
    } catch (err) {
      setError(authMessage(err));
    } finally {
      setChecking(false);
    }
  };

  return (
    <AuthShell
      title="Check your email"
      subtitle={
        <>
          We sent you a verification link. Click it, then come back here.
        </>
      }
    >
      <div className="space-y-5">
        <div className="rounded-control border border-hairline-strong bg-glass px-4 py-3.5">
          <p className="flex items-center gap-2 text-[12.5px] text-ink-3">
            <MailCheck className="size-4 shrink-0 text-indigo-lift" /> Sent to
          </p>
          <p className="mt-1 text-[16px] font-semibold break-all text-ink">{user?.email}</p>
          <p className="mt-2 text-[12.5px] text-ink-3">
            One wrong letter and it never arrives.{" "}
            <button type="button" onClick={startOver} className="font-medium text-indigo-lift transition hover:text-white">
              Use a different email
            </button>
          </p>
        </div>

        <FormAlert>{error}</FormAlert>
        {info && !error && <FormAlert tone="info">{info}</FormAlert>}

        <Button variant="primary" className="w-full" onClick={check} loading={checking}>
          I&apos;ve verified my email
        </Button>

        <div className="flex items-center justify-between">
          <span className="text-[12.5px] text-ink-3">Check your spam folder too.</span>
          <ResendButton
            onResend={async () => {
              setError("");
              try {
                await authApi.resendVerification();
                setInfo("We've sent a new verification email.");
              } catch (err) {
                setError(authMessage(err, "Couldn't resend the email."));
              }
            }}
          />
        </div>
      </div>
    </AuthShell>
  );
}
