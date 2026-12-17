"use client";

import { PageHeading } from "@/components/ui/primitives";
import { LockedSection } from "@/components/shared/sign-in-prompt";

/** Year in Pulse on a shared page: made only for the account owner. */
export function SharedPulse() {
  return (
    <div className="space-y-8">
      <PageHeading title="Year in Pulse" description="The year as a short video, with its own music, ready to share" />
      <LockedSection title="Year in Pulse is made for the owner">
        Sign in with GitHub to generate your year: contributions, reach, stars and audience, as a video to share on
        every network.
      </LockedSection>
    </div>
  );
}
