"use client";

import { MailCheck, MailX } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { AuthLoading, AuthShell, FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { authMessage, emailApi } from "@/lib/auth";

export default function EmailPreferencesPage() {
  return (
    <Suspense fallback={<AuthLoading />}>
      <Preferences />
    </Suspense>
  );
}

/** Where "Stop these emails" leads. It takes a press: mail scanners open links on their own. */
function Preferences() {
  const token = useSearchParams().get("t") ?? "";
  const [stopped, setStopped] = useState(false);
  const [error, setError] = useState(token ? "" : "This link is incomplete. Open it again from the email.");
  const [busy, setBusy] = useState(false);

  const change = async () => {
    setError("");
    setBusy(true);
    try {
      setStopped((await (stopped ? emailApi.resume(token) : emailApi.stop(token))).stopped);
    } catch (e) {
      setError(authMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const Icon = stopped ? MailX : MailCheck;

  return (
    <AuthShell
      title={stopped ? "You won't get these emails" : "Stop these emails?"}
      subtitle={
        stopped
          ? "You'll still get the ones you ask for, like a password reset."
          : "You won't get reminders or news from GitPulse. Emails about your sign-in still arrive."
      }
    >
      <div className="space-y-5">
        <div className="flex justify-center">
          <span className="flex size-14 items-center justify-center rounded-2xl border border-hairline bg-glass">
            <Icon className="size-6 text-indigo-lift" />
          </span>
        </div>
        <FormAlert>{error}</FormAlert>
        <Button
          variant={stopped ? "secondary" : "primary"}
          className="w-full"
          onClick={change}
          loading={busy}
          disabled={!token}
        >
          {stopped ? "Send them again" : "Stop emails"}
        </Button>
      </div>
    </AuthShell>
  );
}
