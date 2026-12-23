import type { Metadata } from "next";

// The page is a client component, which can't export metadata: its tab title is set here.
export const metadata: Metadata = { title: "Your account", robots: { index: false } };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
