"use client";

import { Activity, Github } from "lucide-react";
import Link from "next/link";

export function LandingNav() {
  return (
    <header className="absolute inset-x-0 top-0 z-50">
      <nav className="mx-auto flex h-16 max-w-7xl items-center justify-between px-6 lg:px-8">
        <Link href="/" className="flex items-center gap-2.5" aria-label="GitPulse home">
          <span className="flex size-8 items-center justify-center rounded-lg bg-[linear-gradient(135deg,#6366f1,#4f46e5)] shadow-[0_4px_16px_-4px_rgba(79,70,229,0.9)]">
            <Activity className="size-4 text-white" strokeWidth={2.5} />
          </span>
          <span className="text-[15px] font-semibold tracking-tight text-ink">GitPulse</span>
        </Link>

        {/* Sign-up, sign-in (linked from sign-up) and the dashboard all go through
            the hero's main button, so the bar only carries the source link. */}
        <div className="flex items-center">
          <a
            href="https://github.com/KalyanM45/GitPulse"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="GitPulse source code on GitHub"
            className="flex size-8 items-center justify-center rounded-control text-ink-3 transition hover:bg-glass hover:text-ink"
          >
            <Github className="size-[18px]" />
          </a>
        </div>
      </nav>
    </header>
  );
}
