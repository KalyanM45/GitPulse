"use client";

import { ExternalLink, ShieldCheck } from "lucide-react";
import { useAuth } from "@/components/auth/auth-provider";
import { AuthShell } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { PROD_URL } from "@/lib/app-env";

/** Shown on the dev copy of GitPulse to anyone who isn't an admin. Production
 * lets everyone in, so it never shows there. */
export function NoAccess() {
  const { user, signOut } = useAuth();
  return (
    <AuthShell
      title="Admins only"
      subtitle="This is the development copy of GitPulse, where new changes are tested before they go live. Only admins can use it."
      footer={
        <>
          Signed in as {user?.email} ·{" "}
          <button onClick={() => signOut()} className="font-medium text-indigo-lift transition hover:text-white">
            Sign out
          </button>
        </>
      }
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
