"use client";

import { ArrowRight, Lock } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { relativeTime, sizedAvatar } from "@/lib/format";
import { type ShareInfo, shareSession } from "@/lib/share";

/**
 * Top of every shared page: whose public analytics these are, what's missing
 * (traffic and profile views need the owner's own connection), and the way to
 * get it: connect GitHub, which also keeps everything collected so far.
 */
export function SharedBanner() {
  const [info, setInfo] = useState<ShareInfo | null>(null);
  useEffect(() => setInfo(shareSession()?.info ?? null), []);

  return (
    <div className="mb-8 rounded-panel border border-hairline border-l-2 border-l-indigo-2 bg-surface px-5 py-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          {info?.avatar_url ? (
            <Image
              src={sizedAvatar(info.avatar_url, 36)}
              alt=""
              width={32}
              height={32}
              unoptimized
              className="size-8 rounded-full ring-1 ring-hairline"
            />
          ) : (
            <span className="size-8 rounded-full border border-hairline" />
          )}
          <div className="text-[13px] leading-relaxed">
            <p className="font-medium text-ink">
              {info ? <>@{info.login}&apos;s public GitHub analytics</> : "Shared GitHub analytics"}
            </p>
            <p className="text-ink-3">
              Read-only, from public data
              {info?.tracked_since ? <>, tracked since {new Date(info.tracked_since).toLocaleDateString()}</> : null}
              {info?.last_sync_at ? <>. Updated {relativeTime(info.last_sync_at)}</> : null}.
            </p>
          </div>
        </div>
        <Button asChild variant="primary" size="sm" className="shrink-0">
          <Link href="/signup?next=%2Fdashboard">
            Connect GitHub to unlock
            <ArrowRight className="size-3.5" />
          </Link>
        </Button>
      </div>
      <p className="mt-3 flex items-start gap-2 border-t border-hairline pt-3 text-[12.5px] leading-relaxed text-ink-3">
        <Lock className="mt-0.5 size-3.5 shrink-0 text-ink-3" />
        <span>
          Views, clones, referrers and profile views are only visible to the account owner, so they show as gaps
          here. Sign up with GitHub to fill them in: everything collected so far stays with your account.
        </span>
      </p>
    </div>
  );
}
