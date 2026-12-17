"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { NoAccess } from "@/components/access/no-access";
import { useAuth } from "@/components/auth/auth-provider";
import { AuthLoading } from "@/components/auth/auth-ui";
import { UpgradeProvider } from "@/components/billing/upgrade-prompt";
import { AppShell } from "@/components/shell/app-shell";
import { setDisplayTimeZone } from "@/lib/format";

/**
 * The signed-in user's own dashboard (/dashboard, /audience, /repositories,
 * /billing, /settings, /admin). Who gets in:
 *
 *   not signed in            → /login, then back here
 *   email not verified       → /verify-email
 *   dev copy, not an admin   → "admins only" screen
 *   signed up with GitHub,
 *   no password yet          → /set-password, then back here
 *   no GitHub data yet       → /connect (connect GitHub, first sync)
 *   has data                 → their dashboard
 */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { status, appUser, needsPassword } = useAuth();

  // appUser is null only if the API was unreachable; let the pages show that.
  const needsOnboarding =
    !!appUser && (!appUser.github.connected || !!appUser.github.needs_reconnect || !appUser.last_synced_at);

  useEffect(() => {
    if (status === "anonymous") router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    else if (status === "unverified") router.replace("/verify-email");
    else if (status === "authenticated" && needsPassword)
      router.replace(`/set-password?next=${encodeURIComponent(pathname)}`);
    else if (status === "authenticated" && needsOnboarding) router.replace("/connect");
  }, [status, needsOnboarding, needsPassword, pathname, router]);

  // Dates everywhere follow the zone chosen in Settings (the browser's own if
  // none). Set before the pages render; the key redraws them when it changes.
  const zone = appUser?.timezone ?? "";
  setDisplayTimeZone(zone);

  if (status === "forbidden") return <NoAccess />;
  if (status !== "authenticated" || needsOnboarding || needsPassword) return <AuthLoading />;

  return (
    <UpgradeProvider>
      <AppShell key={zone}>{children}</AppShell>
    </UpgradeProvider>
  );
}
