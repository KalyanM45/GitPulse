"use client";

import { Eye } from "lucide-react";
import Image from "next/image";
import { useEffect, useState } from "react";
import { GetStartedButton } from "@/components/access/get-started";
import { demoApi, type DemoInfo } from "@/lib/auth";
import { sizedAvatar } from "@/lib/format";

/**
 * Top of every demo page: whose dashboard this is, that it's read-only, and the
 * next step: "Open my dashboard" for members, "Get your own dashboard" for others.
 */
export function DemoBanner() {
  const [info, setInfo] = useState<DemoInfo | null>(null);

  useEffect(() => {
    demoApi.info().then(setInfo).catch(() => setInfo({ available: false }));
  }, []);

  return (
    <div className="mb-8 flex flex-col gap-4 rounded-card border border-indigo-2/25 bg-indigo-2/[0.07] px-5 py-4 backdrop-blur-xl sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center gap-3">
        {info?.avatar_url ? (
          <Image
            src={sizedAvatar(info.avatar_url, 36)}
            alt=""
            width={36}
            height={36}
            unoptimized
            className="size-9 rounded-full ring-1 ring-hairline"
          />
        ) : (
          <span className="flex size-9 items-center justify-center rounded-full border border-hairline bg-glass">
            <Eye className="size-4 text-indigo-lift" />
          </span>
        )}
        <div className="text-[13px] leading-relaxed">
          <p className="font-medium text-ink">
            Live demo{info?.login ? <> · @{info.login}&apos;s GitPulse</> : null}
          </p>
          <p className="text-ink-3">
            {info && !info.available
              ? "The demo isn't available right now."
              : `Read-only. You're seeing a real account's analysis${
                  info?.private_repos_hidden ? `, with ${info.private_repos_hidden} private repositories hidden` : ""
                }.`}
          </p>
        </div>
      </div>

      <GetStartedButton label="Get your own dashboard" className="shrink-0" />
    </div>
  );
}
