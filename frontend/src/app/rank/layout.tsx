import type { ReactNode } from "react";
import { LandingNav } from "@/components/landing/nav";
import { SiteFooter } from "@/components/legal/site-footer";

export default function RankLayout({ children }: { children: ReactNode }) {
  return (
    <div data-app-shell className="relative flex min-h-dvh flex-col bg-base">
      <LandingNav />
      <main id="main" className="mx-auto w-full max-w-3xl flex-1 px-6 pt-28 pb-20">
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}
