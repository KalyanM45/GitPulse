"use client";

import { motion } from "framer-motion";
import { Clock, Eye, RotateCcw, ShieldCheck, Sparkles } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { avatarDataUrl, cardPng, shareCardSvg } from "@/components/pulse/share-card";
import { ShareActions, ShareCardPreview } from "@/components/pulse/share";
import { PulseStory } from "@/components/pulse/story";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/card";
import { QueryGate } from "@/components/ui/error-state";
import { EmptyState, PageHeading, Skeleton } from "@/components/ui/primitives";
import { sizedAvatar } from "@/lib/format";
import { usePulse, useProfile } from "@/lib/hooks";
import { cn } from "@/lib/utils";

const WHY = [
  { icon: Eye, title: "Traffic GitHub throws away", body: "Views and clones GitHub keeps for only 14 days, added up across the whole year." },
  { icon: Clock, title: "Followers over time", body: "Who arrived and who left, from the history GitPulse records on every sync." },
  { icon: ShieldCheck, title: "Private by default", body: "Your recap and its image are made from your own data, on this page. Nothing is posted until you share it." },
];

export default function PulsePage() {
  const [year, setYear] = useState<number | undefined>();
  const [run, setRun] = useState(0);
  const pulse = usePulse(year);
  const profile = useProfile();
  const r = pulse.data;
  const p = profile.data;

  // The share card is built once per recap, with the avatar inlined so the PNG can include it.
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    if (!r) return;
    let live = true;
    const who = { name: p?.name || r.login, login: p?.login || r.login };
    setSvg(shareCardSvg(r, who, null));
    avatarDataUrl(p?.avatar_url ? sizedAvatar(p.avatar_url, 192) : undefined).then((a) => {
      if (live && a) setSvg(shareCardSvg(r, who, a));
    });
    return () => {
      live = false;
    };
  }, [r, p]);
  const png = useCallback(() => cardPng(svg!), [svg]);

  const years = r?.years ?? [];
  const empty = r && !r.contributions?.total && !r.reach && !r.stars?.gained && !r.audience;

  return (
    <div className="space-y-8">
      <PageHeading
        title="Year in Pulse"
        description="Your year on GitHub as a story: contributions, and the traffic, stars and followers only GitPulse keeps."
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
              <Button size="sm" onClick={() => setRun((n) => n + 1)}>
                <RotateCcw className="size-3.5" /> Replay
              </Button>
            </div>
          )
        }
      />

      <QueryGate queries={[pulse]} what="your Year in Pulse">
        {!r ? (
          <div className="grid gap-8 lg:grid-cols-[auto_1fr]">
            <Skeleton className="mx-auto h-[640px] w-[360px] rounded-[28px]" />
            <Skeleton className="h-[420px] w-full rounded-[24px]" />
          </div>
        ) : empty ? (
          <Panel>
            <EmptyState
              icon={<Sparkles className="size-5" />}
              title={`Nothing to recap for ${r.year} yet`}
              description="Once GitPulse has synced your contributions and traffic, your story appears here."
            />
          </Panel>
        ) : (
          <div className="grid items-start gap-8 lg:grid-cols-[auto_minmax(0,1fr)]">
            <PulseStory key={`${r.year}-${run}`} recap={r} profile={p} cardSvg={svg} png={png} />

            <div className="space-y-6">
              <Panel className="p-6">
                <div className="grid gap-6 sm:grid-cols-[minmax(0,240px)_1fr] sm:items-center">
                  <ShareCardPreview svg={svg} className="border border-hairline" />
                  <div className="space-y-3">
                    <h2 className="text-lg font-semibold tracking-tight text-ink">Your card</h2>
                    <p className="text-[14px] leading-relaxed text-ink-3">
                      A 1080 × 1350 image sized for LinkedIn, X and Instagram. It shows your personality and your best numbers.
                    </p>
                    <ShareActions recap={r} png={png} />
                  </div>
                </div>
              </Panel>

              <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
                {WHY.map(({ icon: Icon, title, body }, i) => (
                  <motion.div
                    key={title}
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.2 + i * 0.08 }}
                    className="rounded-[18px] border border-hairline bg-glass p-4"
                  >
                    <Icon className="size-4 text-indigo-lift" />
                    <p className="mt-2.5 text-[13.5px] font-semibold text-ink">{title}</p>
                    <p className="mt-1 text-[13px] leading-relaxed text-ink-3">{body}</p>
                  </motion.div>
                ))}
              </div>

              <p className="text-[12.5px] text-ink-3">
                Tap the right of the story to skip, the left to go back, and hold to pause. Arrow keys work too.
              </p>
            </div>
          </div>
        )}
      </QueryGate>
    </div>
  );
}
