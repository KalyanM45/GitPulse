import type { Metadata } from "next";
import type { ReactNode } from "react";

/** The tab shows the repository's name. */
export async function generateMetadata({ params }: { params: Promise<{ name: string }> }): Promise<Metadata> {
  const { name } = await params;
  return { title: decodeURIComponent(name) };
}

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
