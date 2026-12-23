import { Ambient } from "@/components/landing/ambient";
import { Hero } from "@/components/landing/hero";
import { LandingNav } from "@/components/landing/nav";
import { SiteFooter } from "@/components/legal/site-footer";

export default function LandingPage() {
  return (
    // data-app-shell: the landing page wears the same theme as the app (warm greys,
    // one orange accent, IBM Plex), so the first screen and the product match.
    <div data-app-shell className="relative min-h-dvh overflow-x-clip bg-base">
      <Ambient />
      <LandingNav />

      <main id="main">
        <Hero />
      </main>
      <SiteFooter />
    </div>
  );
}
