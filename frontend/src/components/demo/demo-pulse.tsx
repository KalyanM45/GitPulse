"use client";

import { useRouter } from "next/navigation";
import { useAuth } from "@/components/auth/auth-provider";
import { LockedSection } from "@/components/shared/sign-in-prompt";
import { PageHeading } from "@/components/ui/primitives";

/** Year in Pulse on the demo: the owner's recap stays theirs (the demo API doesn't
 *  serve it), so visitors get a locked preview that leads to their own. */
export function DemoPulse() {
  const router = useRouter();
  const { user } = useAuth();
  return (
    <div className="space-y-8">
      <PageHeading title="Year in Pulse" description="The year as a short video, with its own music, ready to share" />
      <LockedSection
        title="Year in Pulse is made for each account"
        action={user ? "Open your Year in Pulse" : "Sign in with GitHub to make yours"}
        onOpen={() => router.push(user ? "/pulse" : "/login")}
      >
        {user
          ? "The demo doesn't show its owner's recap. Yours is in your own dashboard: contributions, reach, stars and audience, as a video to share."
          : "Sign in and connect GitHub to generate your year: contributions, reach, stars and audience, as a video to share on every network."}
      </LockedSection>
    </div>
  );
}
