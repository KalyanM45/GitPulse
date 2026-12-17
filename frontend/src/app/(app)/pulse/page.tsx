"use client";

import { motion } from "framer-motion";
import { Sparkles } from "lucide-react";
import { useState } from "react";

import { PulseVideo } from "@/components/pulse/video/player";
import { Panel } from "@/components/ui/card";
import { QueryGate } from "@/components/ui/error-state";
import { EmptyState, PageHeading, Skeleton } from "@/components/ui/primitives";
import { usePulse, useProfile } from "@/lib/hooks";
import { cn } from "@/lib/utils";

export default function PulsePage() {
  const [year, setYear] = useState<number | undefined>();
  const pulse = usePulse(year);
  const profile = useProfile();
  const r = pulse.data;
  const p = profile.data;

  const years = r?.years ?? [];
  const empty = r && !r.contributions?.total && !r.reach && !r.stars?.gained && !r.audience;

  return (
    <div className="space-y-8">
      <PageHeading
        title="Year in Pulse"
        description="Your year on GitHub as a short film with its own soundtrack: contributions, and the traffic, stars and followers only GitPulse keeps."
        action={
          r && (
            <div className="flex items-center gap-2">
              {years.length > 1 && (
                <div className="flex rounded-full border border-hairline bg-glass p-1" role="tablist" aria-label="Year">
                  {years.map((y) => (
                    <button
                      key={y}
                      role="tab"
                      aria-selected={y === r.year}
                      onClick={() => setYear(y)}
                      className={cn(
                        "relative rounded-full px-3 py-1 text-[13px] font-medium transition-colors",
                        y === r.year ? "text-ink" : "text-ink-3 hover:text-ink-2",
                      )}
                    >
                      {y === r.year && (
                        <motion.span layoutId="pulse-year" className="absolute inset-0 -z-10 rounded-full bg-white/10" />
                      )}
                      {y}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )
        }
      />

      <QueryGate queries={[pulse]} what="your Year in Pulse">
        {!r ? (
          <Skeleton className="mx-auto h-[640px] w-[360px] rounded-[28px]" />
        ) : empty ? (
          <Panel>
            <EmptyState
              icon={<Sparkles className="size-5" />}
              title={`Nothing to recap for ${r.year} yet`}
              description="Once GitPulse has synced your contributions and traffic, your story appears here."
            />
          </Panel>
        ) : (
          <PulseVideo key={r.year} recap={r} profile={p} />
        )}
      </QueryGate>
    </div>
  );
}
