"use client";

import { useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { Loader2, Sparkles, Wand2 } from "lucide-react";
import { useState } from "react";

import { PulseVideo } from "@/components/pulse/video/player";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/card";
import { QueryGate } from "@/components/ui/error-state";
import { EmptyState, PageHeading, Skeleton } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { usePulse, usePulseGenerate, useProfile } from "@/lib/hooks";
import { cn } from "@/lib/utils";

// Years generated this visit: coming back to the page shows the video again
// without pressing Generate a second time.
const generated = new Set<string>();


export default function PulsePage() {
  const [year, setYear] = useState<number | undefined>();
  const status = usePulseGenerate(year);
  const s = status.data;
  const shown = year ?? s?.year;
  const key = `${shown}`;
  const [gathering, setGathering] = useState(false);
  const [, rerender] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();

  // Nothing about the year is read until Generate: no recap, no profile, no music.
  const ready = shown !== undefined && generated.has(key);
  const stage = gathering ? "gathering" : "idle";
  const pulse = usePulse(shown, ready && shown !== undefined);
  const profile = useProfile();
  const r = pulse.data;
  const years = s?.years ?? [];
  const empty = r && !r.contributions?.total && !r.reach && !r.stars?.gained && !r.audience;

  const pick = (y: number) => {
    setYear(y);
    setError(null);
  };

  const generate = async () => {
    if (shown === undefined) return;
    setError(null);
    setGathering(true);
    try {
      await api.pulseGenerate(shown);
      // The recap now carries what was just gathered.
      await qc.invalidateQueries({ queryKey: ["pulse", shown] });
      await qc.invalidateQueries({ queryKey: ["pulse-generate"] });
      generated.add(`${shown}`);
      rerender((n) => n + 1);
    } catch (e) {
      setError((e as Error).message || "Couldn't generate your Year in Pulse.");
    } finally {
      setGathering(false);
    }
  };

  return (
    <div className="space-y-8">
      <PageHeading
        title="Year in Pulse"
        description="Your year on GitHub as a short film with its own soundtrack: contributions, and the traffic, stars and followers only GitPulse keeps."
        action={
          years.length > 1 && (
            <div className="flex rounded-full border border-hairline bg-glass p-1" role="tablist" aria-label="Year">
              {years.map((y) => (
                <button
                  key={y}
                  role="tab"
                  aria-selected={y === shown}
                  disabled={gathering}
                  onClick={() => pick(y)}
                  className={cn(
                    "relative rounded-full px-3 py-1 text-[13px] font-medium transition-colors disabled:opacity-50",
                    y === shown ? "text-ink" : "text-ink-3 hover:text-ink-2",
                  )}
                >
                  {y === shown && <motion.span layoutId="pulse-year" className="absolute inset-0 -z-10 rounded-full bg-white/10" />}
                  {y}
                </button>
              ))}
            </div>
          )
        }
      />

      <QueryGate queries={[status]} what="your Year in Pulse">
        {!s ? (
          <Skeleton className="h-[280px] w-full rounded-panel" />
        ) : !ready ? (
          <Panel className="flex flex-col items-center gap-5 px-6 py-14 text-center">
            <span className="flex size-12 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500/25 to-fuchsia-500/25 text-indigo-200">
              {stage === "gathering" ? <Loader2 className="size-5 animate-spin" /> : <Sparkles className="size-5" />}
            </span>
            <div className="max-w-md space-y-2">
              <h2 className="text-lg font-semibold tracking-tight text-ink">
                {stage === "gathering" ? `Gathering your ${shown} from GitHub…` : `Your ${shown} on GitHub, as a film`}
              </h2>
              <p className="text-[13.5px] leading-relaxed text-ink-3">
                {stage === "gathering"
                  ? "Ranks, the hours you commit and your busiest repository. This takes up to a minute; then the soundtrack is composed on your device."
                  : "Generate reads your ranks and commit hours from GitHub, then composes a soundtrack and a short vertical video from your year."}
              </p>
            </div>
            {stage === "idle" && (
              <Button variant="primary" size="lg" onClick={() => void generate()} className="gap-2">
                <Wand2 className="size-4" /> Generate
              </Button>
            )}
            {error && <p className="text-[13px] text-negative">{error}</p>}
            {stage === "idle" && s.generated_at && (
              <p className="text-[12px] text-ink-3">Last gathered {relativeTime(s.generated_at)}</p>
            )}
          </Panel>
        ) : (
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
              <PulseVideo key={r.year} recap={r} profile={profile.data} />
            )}
          </QueryGate>
        )}
      </QueryGate>
    </div>
  );
}
