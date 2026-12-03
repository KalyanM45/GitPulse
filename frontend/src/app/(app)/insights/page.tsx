"use client";

import { Sparkles } from "lucide-react";
import Link from "next/link";
import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/card";
import { Badge, PageHeading } from "@/components/ui/primitives";

const PLANNED = [
  "A plain-language read of how your profile and repositories are doing",
  "What's driving changes in followers, stars and traffic",
  "Suggestions for which repositories to improve, and how",
];

export default function InsightsPage() {
  const { appUser } = useAuth();
  const pro = appUser?.billing?.plan === "pro" || !appUser?.billing?.enabled;

  return (
    <div className="space-y-8">
      <PageHeading title="AI insights" description="AI analysis of your GitHub profile and repositories, for Pro." />
      <Panel>
        <div className="flex flex-col items-center gap-4 px-6 py-14 text-center">
          <span className="flex size-12 items-center justify-center rounded-2xl border border-hairline bg-glass text-indigo-lift">
            <Sparkles className="size-6" />
          </span>
          <div className="space-y-2">
            <div className="flex items-center justify-center gap-2">
              <h2 className="text-[17px] font-semibold text-ink">Coming soon</h2>
              <Badge tone="brand">Pro</Badge>
            </div>
            <p className="max-w-md text-[13.5px] leading-relaxed text-ink-3">
              {pro
                ? "You're on Pro, so this switches on for you as soon as it's ready."
                : "This will be part of GitPulse Pro."}
            </p>
          </div>
          <ul className="max-w-md space-y-2 text-left text-[13.5px] text-ink-2">
            {PLANNED.map((p) => (
              <li key={p} className="flex gap-2.5">
                <span className="mt-2 size-1.5 shrink-0 rounded-full bg-indigo-lift" />
                {p}
              </li>
            ))}
          </ul>
          {!pro && (
            <Button asChild variant="secondary" className="gap-1.5">
              <Link href="/billing">
                <Sparkles className="size-3.5" /> See Pro
              </Link>
            </Button>
          )}
        </div>
      </Panel>
    </div>
  );
}
