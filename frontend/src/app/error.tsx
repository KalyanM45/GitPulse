"use client";

import { AlertTriangle, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { reportProblem } from "@/lib/report";
import { isStaleBuildError, reloadForNewBuild } from "@/lib/stale-build";

/** Any page that crashes shows this, inside the app's shell, instead of a bare "Application error". */
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const stale = isStaleBuildError(error);
  const [reloading, setReloading] = useState(stale);

  useEffect(() => {
    console.error(error);
    if (!stale) reportProblem("page", error);
    else if (!reloadForNewBuild()) setReloading(false);
  }, [error, stale]);

  if (reloading)
    return (
      <div className="flex min-h-[50vh] items-center justify-center text-[13px] text-ink-3">
        <RefreshCw className="mr-2 size-3.5 animate-spin" />
        Loading the latest version of GitPulse…
      </div>
    );

  return (
    <div role="alert" className="flex min-h-[50vh] flex-col items-center justify-center px-6 text-center">
      <span className="flex size-10 items-center justify-center rounded-xl border border-negative/25 bg-negative/10 text-negative">
        <AlertTriangle className="size-4" />
      </span>
      <p className="mt-4 text-[15px] font-medium text-ink">This page ran into a problem</p>
      <p className="mt-1 max-w-md text-[13px] leading-relaxed text-ink-3">
        {stale
          ? "GitPulse was just updated. Reload the page to get the new version."
          : "Your data is safe. Try again, or reload the page if it keeps happening."}
        {error.digest && <span className="mt-2 block text-[11.5px] text-ink-3">Reference: {error.digest}</span>}
      </p>
      <div className="mt-5 flex gap-2">
        <Button size="sm" variant="secondary" onClick={() => (stale ? window.location.reload() : reset())}>
          <RefreshCw className="mr-1.5 size-3.5" />
          {stale ? "Reload" : "Try again"}
        </Button>
        <Button asChild size="sm" variant="ghost">
          <Link href="/dashboard">Go to Overview</Link>
        </Button>
      </div>
    </div>
  );
}
