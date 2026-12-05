"use client";

import { Activity } from "lucide-react";
import Link from "next/link";
import { RequestAccessButton } from "@/components/access/request-access";
import { useAuth } from "@/components/auth/auth-provider";
import { Magnetic } from "@/components/motion/primitives";
import { Button } from "@/components/ui/button";

export function LandingNav() {
  const { status } = useAuth();
  return (
    <header className="absolute inset-x-0 top-0 z-50">
      <nav className="mx-auto flex h-16 max-w-7xl items-center justify-between px-6 lg:px-8">
        <Link href="/" className="flex items-center gap-2.5" aria-label="GitPulse home">
          <span className="flex size-8 items-center justify-center rounded-lg bg-[linear-gradient(135deg,#6366f1,#4f46e5)] shadow-[0_4px_16px_-4px_rgba(79,70,229,0.9)]">
            <Activity className="size-4 text-white" strokeWidth={2.5} />
          </span>
          <span className="text-[15px] font-semibold tracking-tight text-ink">GitPulse</span>
        </Link>

        <div className="flex items-center gap-2">
          {/* Not signed in: "Sign in" and "Request access" (which starts with
              creating an account). Signed in: no second sign-in link; members
              get "Open my dashboard", others "Request access" (invite-only screen). */}
          {(status === "anonymous" || status === "loading") && (
            <Button asChild variant="ghost" size="sm">
              <Link href="/login">Sign in</Link>
            </Button>
          )}
          <Magnetic strength={0.25}>
            <RequestAccessButton />
          </Magnetic>
        </div>
      </nav>
    </header>
  );
}
