import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans, Inter } from "next/font/google";
import { Providers } from "@/components/providers";
import { SiteAnalytics } from "@/components/site-analytics";
import { IS_DEV } from "@/lib/app-env";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
  // Variable axis — one file, every weight, no FOUT between 400 and 600.
  axes: ["opsz"],
});

// The app's type (dashboard, demo, sign-in). The landing page keeps Inter.
const plex = IBM_Plex_Sans({
  subsets: ["latin"],
  variable: "--font-plex",
  display: "swap",
  weight: ["400", "500", "600"],
});
const plexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  variable: "--font-plex-mono",
  display: "swap",
  weight: ["400", "500"],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://gitpulse.hemakalyan.dev"),
  title: IS_DEV
    ? { default: "[DEV] GitPulse", template: "[DEV] %s · GitPulse" }
    : {
        default: "GitPulse — GitHub forgets. GitPulse doesn't.",
        template: "%s · GitPulse",
      },
  description:
    "See who followed you, who left, and when — on one dashboard. GitHub keeps only 14 days of repository traffic; GitPulse records views and clones every day and builds the full history it never gave you.",
  openGraph: {
    title: "GitPulse — GitHub forgets. GitPulse doesn't.",
    description:
      "Audience tracking and daily repository traffic recording, with AI repo analysis coming soon. Followers keyed on immutable user ids, so a rename is never counted as a loss.",
    type: "website",
  },
  // Large picture in X/Twitter link previews (the picture is opengraph-image.tsx).
  twitter: { card: "summary_large_image" },
  // The dev copy stays out of search results.
  robots: IS_DEV ? { index: false, follow: false } : { index: true, follow: true },
};

export const viewport: Viewport = {
  themeColor: "#05070a",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${plex.variable} ${plexMono.variable}`} suppressHydrationWarning>
      {/* suppressHydrationWarning: extensions like Grammarly add attributes to <body>
          before React loads. This silences only this element's own attributes. */}
      <body className="min-h-dvh bg-base antialiased" suppressHydrationWarning>
        {/* Skip link — first thing in the tab order. */}
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-[200] focus:rounded-lg focus:border focus:border-hairline focus:bg-elevated focus:px-4 focus:py-2 focus:text-sm focus:text-ink"
        >
          Skip to content
        </a>
        <Providers>{children}</Providers>
        {/* Visitor counts (no cookies). Off on the dev copy so tests don't count. */}
        {!IS_DEV && <SiteAnalytics />}
      </body>
    </html>
  );
}
