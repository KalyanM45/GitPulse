"use client";

import { usePathname } from "next/navigation";

/**
 * "/demo" on demo pages, "/shared" on a shared tracked profile, "" on the real
 * dashboard. Dashboard pages are shared by all three, so in-app links are written
 * as `${base}/repositories` to stay in the section the visitor is in. Anything
 * but "" is a read-only view of someone else's data.
 */
export function useBasePath(): "" | "/demo" | "/shared" {
  const pathname = usePathname();
  if (pathname.startsWith("/demo")) return "/demo";
  if (pathname.startsWith("/shared")) return "/shared";
  return "";
}
