"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";

/**
 * "Get started" wherever it appears (landing page, demo banner). Anyone can
 * sign up, so it leads to wherever this visitor's next step is:
 *
 *   not signed in       → create an account
 *   email not verified  → verify it first
 *   signed in           → their dashboard ("Open my dashboard")
 */
export function GetStartedButton({
  size = "sm",
  label = "Get started",
  className,
}: {
  size?: "sm" | "lg";
  label?: string;
  className?: string;
}) {
  const { status } = useAuth();
  const signedIn = status === "authenticated" || status === "forbidden";
  const href =
    status === "unverified" ? "/verify-email?next=%2Fdashboard" : signedIn ? "/dashboard" : "/signup?next=%2Fdashboard";
  const icon = size === "lg" ? "size-4" : "size-3.5";
  return (
    <Button asChild variant="primary" size={size} className={className}>
      <Link href={href}>
        {status === "authenticated"
          ? "Open my dashboard"
          : status === "unverified"
            ? "Verify your email"
            : label}
        <ArrowRight className={icon} />
      </Link>
    </Button>
  );
}
