/**
 * Which copy of GitPulse this build is. Set NEXT_PUBLIC_APP_ENV=dev on Vercel for
 * the `dev` branch only; production leaves it unset. Read at build time.
 */
export const IS_DEV = process.env.NEXT_PUBLIC_APP_ENV === "dev";

/** Where the real app lives, linked from the dev copy's "admins only" screen. */
export const PROD_URL = process.env.NEXT_PUBLIC_PROD_URL || "https://app.hemakalyan.dev/gitpulse";
