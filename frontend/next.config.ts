import type { NextConfig } from "next";

/**
 * Served at https://app.hemakalyan.dev/gitpulse. Next prefixes every page, asset,
 * <Link> and rewrite below with this; src/lib/base-path.ts covers raw URLs.
 */
const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "/gitpulse";

/**
 * Where /gitpulse/api/* is forwarded: the API's AWS Lambda Function URL in
 * production (no trailing slash), the local uvicorn server in development, or
 * the `api` service under docker compose. Read when the app is built.
 */
const apiOrigin = (process.env.API_ORIGIN ?? "http://localhost:8000").replace(/\/$/, "");

/** The admin console's own site, as a host name (see src/middleware.ts). Empty = none. */
const adminHost = (process.env.ADMIN_HOST ?? "").toLowerCase();

const nextConfig: NextConfig = {
  reactStrictMode: true,
  basePath,
  /**
   * Standalone output is for the Docker image only: it emits a self-contained
   * server.js plus just the node_modules actually reachable, instead of the full
   * dependency tree. Vercel builds and runs Next itself and does not want this —
   * so it's switched on by the Dockerfile (DOCKER_BUILD=1) and off everywhere else.
   */
  output: process.env.DOCKER_BUILD === "1" ? "standalone" : undefined,
  images: {
    // GitHub avatars + OpenGraph images are the only remote sources we render.
    remotePatterns: [
      { protocol: "https", hostname: "avatars.githubusercontent.com" },
      { protocol: "https", hostname: "github.com" },
    ],
  },
  experimental: {
    // Ship only the icons/chart pieces actually imported, not the whole barrel.
    optimizePackageImports: ["lucide-react", "recharts", "framer-motion"],
  },
  async rewrites() {
    // Same-origin API: the browser calls /gitpulse/api/..., Next proxies it.
    return [
      { source: "/api/:path*", destination: `${apiOrigin}/api/:path*` },
      { source: "/demo/api/:path*", destination: `${apiOrigin}/demo/api/:path*` },
      { source: "/shared/api/:path*", destination: `${apiOrigin}/shared/api/:path*` },
    ];
  },
  async redirects() {
    // app.hemakalyan.dev itself has nothing else (yet): send it to GitPulse.
    const root = basePath
      ? [{ source: "/", destination: basePath, basePath: false as const, permanent: false }]
      : [];
    if (!adminHost) return root;
    // The admin console's site has only the console: any other page leads to it.
    const has = [{ type: "host" as const, value: adminHost.replace(/\./g, "\\.") }];
    return [
      ...root,
      { source: "/", has, destination: "/admin", permanent: false },
      {
        source: "/:page((?!admin(?:/|$)|api/|_next/|.*\\.[a-z0-9]+$).+)",
        has,
        destination: "/admin",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
