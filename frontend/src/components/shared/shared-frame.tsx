"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AuthLoading } from "@/components/auth/auth-ui";
import { Presence } from "@/components/auth/presence";
import { SignInPromptProvider } from "@/components/shared/sign-in-prompt";
import { AppShell } from "@/components/shell/app-shell";
import { pingShare, shareSession } from "@/lib/share";

/**
 * A tracked profile's dashboard, shared by an admin with its owner: /shared#t=..&c=..
 * opens it, then /shared/dashboard, /shared/audience, ... show
 * the real dashboard pages, read-only, from /shared/api/* (lib/api.ts).
 *
 * Who gets in: whoever has both the link and the code (backend/app/tracked.py).
 */
export function SharedFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const entry = pathname === "/shared";
  // Read after mounting: localStorage isn't there while prerendering.
  const [ready, setReady] = useState(false);
  // Its own, non-persisted cache, so this data never mixes with a signed-in
  // visitor's own dashboard cache (same query keys).
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 5 * 60_000, retry: 1 } } }),
  );

  useEffect(() => {
    if (entry) return;
    if (!shareSession()) router.replace("/shared");
    else setReady(true);
  }, [entry, router]);

  if (entry) return <>{children}</>;
  if (!ready) return <AuthLoading />;
  return (
    <QueryClientProvider client={client}>
      <Presence ping={pingShare} />
      <AppShell>
        <SignInPromptProvider>{children}</SignInPromptProvider>
      </AppShell>
    </QueryClientProvider>
  );
}
