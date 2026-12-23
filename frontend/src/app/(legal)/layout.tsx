import Link from "next/link";
import type { ReactNode } from "react";
import { SiteFooter } from "@/components/legal/site-footer";
import { LogoMark } from "@/components/ui/logo";

export default function LegalLayout({ children }: { children: ReactNode }) {
  return (
    <div data-app-shell className="flex min-h-dvh flex-col bg-base">
      <header className="border-b border-hairline/70">
        <div className="mx-auto flex h-14 max-w-5xl items-center px-6 lg:px-8">
          <Link href="/" className="flex items-center gap-2.5" aria-label="GitPulse home">
            <LogoMark />
            <span className="text-[15px] font-semibold tracking-tight text-ink">GitPulse</span>
          </Link>
        </div>
      </header>
      <main id="main" className="mx-auto w-full max-w-5xl flex-1 px-6 py-10 lg:px-8">
        {children}
      </main>
      <SiteFooter narrow />
    </div>
  );
}
