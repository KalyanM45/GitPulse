"use client";

import { Eye, KeyRound, ShieldCheck } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import {
  AuthLoading,
  AuthShell,
  FormAlert,
  AgreeNote,
  GitHubSignInButton,
  TextLink,
  useAuthRedirect,
} from "@/components/auth/auth-ui";

/**
 * New accounts are made with GitHub: one window creates the account (with the
 * email GitHub has verified) and connects GitHub. A password is set right after,
 * so they can also sign in with email.
 */
const POINTS = [
  { icon: Eye, title: "Only reads your GitHub", body: "GitHub will ask for the “repo” permission: it's the only way to see traffic." },
  { icon: ShieldCheck, title: "Your token is encrypted", body: "GitPulse never changes anything on GitHub." },
  { icon: KeyRound, title: "A password comes next", body: "So you can also sign in with your email." },
];

export default function SignupPage() {
  const status = useAuthRedirect("anonymous");
  const next = useSearchParams().get("next");
  const nextQs = next ? `?next=${encodeURIComponent(next)}` : "";
  const [error, setError] = useState("");

  if (status !== "anonymous") return <AuthLoading />;

  return (
    <AuthShell
      title="Create your account"
      subtitle="Your own analytics dashboard, using your verified GitHub email."
      footer={
        <>
          Already have an account? <TextLink href={`/login${nextQs}`}>Sign in</TextLink>
        </>
      }
    >
      <div className="space-y-5">
        <ul className="divide-y divide-hairline rounded-control border border-hairline bg-base/50 text-[13px]">
          {POINTS.map(({ icon: Icon, title, body }) => (
            <li key={title} className="flex gap-3 px-4 py-3">
              <Icon className="mt-0.5 size-4 shrink-0 text-indigo-lift" aria-hidden />
              <div>
                <p className="font-medium text-ink">{title}</p>
                <p className="text-[12.5px] leading-relaxed text-ink-3">{body}</p>
              </div>
            </li>
          ))}
        </ul>

        <FormAlert>{error}</FormAlert>
        <GitHubSignInButton label="Sign up with GitHub" onError={setError} />
        <AgreeNote />
      </div>
    </AuthShell>
  );
}
