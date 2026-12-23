/**
 * The path the app is served under ("" at the root of its own address), set by
 * NEXT_PUBLIC_BASE_PATH and used the same way in next.config.ts. <Link>, the router and next/image add it on their own;
 * only raw URLs (fetch, window.location) need these.
 */
export const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH ?? "/gitpulse").replace(/\/$/, "");

/**
 * Where the browser sends API calls. By default the app's own origin: Next
 * forwards /gitpulse/api/* to the API (rewrites in next.config.ts, API_ORIGIN),
 * so there's no CORS and the Lambda URL never appears in the browser.
 *
 * NEXT_PUBLIC_API_BASE overrides that to call an API origin directly (it must
 * then allow this site in CORS_ORIGINS). Inlined at build time.
 */
export const API_BASE = (process.env.NEXT_PUBLIC_API_BASE || BASE_PATH).replace(/\/$/, "");

/** The current page's path without the base path, e.g. "/demo/repositories". */
export function appPathname(): string {
  if (typeof window === "undefined") return "/";
  const p = window.location.pathname;
  return p.startsWith(BASE_PATH) ? p.slice(BASE_PATH.length) || "/" : p;
}
