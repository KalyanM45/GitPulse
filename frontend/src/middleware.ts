import { NextResponse, type NextRequest } from "next/server";

/**
 * Calls to the API go through this app (see the rewrites in next.config.ts).
 * With API_PROXY_SECRET set (the same value as the API's PROXY_SECRET), each
 * one carries the visitor's IP and the secret, so the API can trust that IP for
 * rate limits and the sessions list. Anyone calling the API directly can't.
 */
const secret = process.env.API_PROXY_SECRET ?? "";

/**
 * The admin console's own site (a host name, no port). With it set, the console
 * and its API answer there and nowhere else; what that site does with every
 * other page is in next.config.ts. Empty: the console is at /admin on any site.
 */
const adminHost = (process.env.ADMIN_HOST ?? "").toLowerCase();

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (adminHost && /^\/(gitpulse\/)?(api\/)?admin(\/|$)/.test(pathname)) {
    const host = (request.headers.get("host") ?? "").split(":")[0].toLowerCase();
    if (host !== adminHost) {
      if (pathname.includes("/api/"))
        return NextResponse.json({ detail: { code: "not_found", message: "Not found" } }, { status: 404 });
      const url = request.nextUrl.clone();
      url.pathname = "/404"; // no such page: the usual not-found screen
      return NextResponse.rewrite(url, { status: 404 });
    }
  }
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

// Only the API paths and the console (basePath is added by Next).
export const config = {
  matcher: ["/admin/:path*", "/api/:path*", "/demo/api/:path*", "/shared/api/:path*", "/gitpulse/api/:path*"],
};
