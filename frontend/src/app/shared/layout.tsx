import type { Metadata } from "next";
import { SharedFrame } from "@/components/shared/shared-frame";

// Someone's shared analytics: never in search results.
export const metadata: Metadata = {
  title: { default: "Shared analytics", template: "%s · Shared · GitPulse" },
  robots: { index: false, follow: false },
};

export default function SharedLayout({ children }: { children: React.ReactNode }) {
  return <SharedFrame>{children}</SharedFrame>;
}
