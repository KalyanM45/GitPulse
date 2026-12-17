"use client";

import { Github } from "lucide-react";
import Link from "next/link";
import { LogoMark } from "@/components/ui/logo";

export function LandingNav() {
  return (
    <header className="absolute inset-x-0 top-0 z-50 border-b border-hairline/70">
      <nav className="mx-auto flex h-14 max-w-7xl items-center justify-between px-6 lg:px-8">
        <Link href="/" className="flex items-center gap-2.5" aria-label="GitPulse home">
          <LogoMark />
          <span className="text-[15px] font-semibold tracking-tight text-ink">GitPulse</span>
        </Link>

        {/* Sign-up, sign-in (linked from sign-up) and the dashboard all go through
            the hero's main button, so the bar carries the demo and the source. */}
        <div className="flex items-center gap-1">
          <Link
            href="/demo/dashboard"
            className="hidden h-8 items-center rounded-control px-3 text-[13px] text-ink-2 transition-colors hover:bg-elevated hover:text-ink sm:flex"
          >
            Demo
          </Link>
          <Link
            href="/login"
            className="flex h-8 items-center rounded-control px-3 text-[13px] text-ink-2 transition-colors hover:bg-elevated hover:text-ink"
          >
            Sign in
          </Link>
          <a
            href="https://github.com/KalyanM45/GitPulse"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="GitPulse source code on GitHub"
            className="ml-1 flex h-8 items-center gap-2 rounded-control border border-hairline-strong bg-elevated px-3 text-[13px] text-ink-2 transition-colors hover:border-[#3d3d43] hover:text-ink"
          >
            <Github className="size-4" />
            <span className="hidden sm:inline">Source</span>
          </a>
        </div>
      </nav>
    </header>
  );
}
