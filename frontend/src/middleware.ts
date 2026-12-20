import { NextResponse, type NextRequest } from "next/server";

/**
 * Calls to the API go through this app (see the rewrites in next.config.ts).
 * With API_PROXY_SECRET set (the same value as the API's PROXY_SECRET), each
 * one carries the visitor's IP and the secret, so the API can trust that IP for
 * rate limits and the sessions list. Anyone calling the API directly can't.
 */
const secret = process.env.API_PROXY_SECRET ?? "";

export function middleware(request: NextRequest) {
  if (!secret) return NextResponse.next();
  const headers = new Headers(request.headers);
  // On Vercel these are set by the platform, not taken from the visitor.
  const ip =
    request.headers.get("x-real-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "";
  headers.set("x-client-ip", ip);
  headers.set("x-proxy-secret", secret);
  return NextResponse.next({ request: { headers } });
}

// Only the API paths (basePath is added by Next).
export const config = {
  matcher: ["/api/:path*", "/demo/api/:path*", "/shared/api/:path*"],
};
