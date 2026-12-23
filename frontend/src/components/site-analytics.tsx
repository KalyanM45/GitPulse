"use client";

import { Analytics } from "@vercel/analytics/next";

/** Visitor counts (no cookies). The admin console isn't counted: its addresses name members. */
export function SiteAnalytics() {
  return <Analytics beforeSend={(e) => (new URL(e.url).pathname.includes("/admin") ? null : e)} />;
}
