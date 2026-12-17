"use client";

import { Eye, KeyRound, ShieldCheck } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import {
  AuthLoading,
  AuthShell,
  FormAlert,
  GitHubSignInButton,
  TextLink,
  useAuthRedirect,
} from "@/components/auth/auth-ui";

/**
 * New accounts are made with GitHub: one window creates the account (with the
 * email GitHub has verified) and connects GitHub. A password is set right after,
 * so they can also sign in with email.
 */
export default function SignupPage() {
  const status = useAuthRedirect("anonymous");
  const next = useSearchParams().get("next");
  const nextQs = next ? `?next=${encodeURIComponent(next)}` : "";
  const [error, setError] = useState("");

  if (status !== "anonymous") return <AuthLoading />;

  return (
    <AuthShell
      title="Create your account"
      subtitle="Sign up with GitHub to get your own analytics dashboard. Your account uses the email GitHub has verified."
      footer={
        <>
          Already have an account? <TextLink href={`/login${nextQs}`}>Sign in</TextLink>
        </>
      }
    >
      <div className="space-y-5">
        <ul className="space-y-3 text-[13px] leading-relaxed text-ink-2">
          <li className="flex gap-3">
            <Eye className="mt-0.5 size-4 shrink-0 text-indigo-lift" />
            <span>
              <b className="font-medium text-ink">Read access</b> to your profile, followers and repositories,
              including traffic. GitHub only shares traffic with the{" "}
              <code className="rounded bg-white/5 px-1 font-mono text-[12px]">repo</code> permission, so it will ask
              for that.
            </span>
          </li>
          <li className="flex gap-3">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-indigo-lift" />
            <span>GitPulse never changes anything on your GitHub account. Your access token is stored encrypted.</span>
          </li>
          <li className="flex gap-3">
            <KeyRound className="mt-0.5 size-4 shrink-0 text-indigo-lift" />
            <span>Next, you&apos;ll set a password, so you can also sign in with your email.</span>
          </li>
        </ul>

        <FormAlert>{error}</FormAlert>
        <GitHubSignInButton label="Sign up with GitHub" onError={setError} />
      </div>
    </AuthShell>
  );
}
