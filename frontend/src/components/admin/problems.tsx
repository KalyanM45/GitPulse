import type { ProblemSource } from "@/lib/auth";

export const SOURCE_LABEL: Record<ProblemSource, string> = {
  signin: "Sign-in",
  connect: "GitHub connection",
  sync: "Sync",
  api: "API",
  page: "Page crash",
};

/** What a code means, in plain words. Anything not here shows its own message. */
const MEANING: Record<string, string> = {
  "auth/popup-closed-by-user": "Closed the GitHub window before finishing",
  "auth/popup-blocked": "The browser blocked the GitHub window",
  "auth/user-cancelled": "Declined the permissions on GitHub",
  "auth/account-exists-with-different-credential": "Their email already has an account with a password",
  "auth/credential-already-in-use": "That GitHub account belongs to another GitPulse account",
  "auth/email-already-in-use": "Their GitHub email belongs to another GitPulse account",
  "auth/user-mismatch": "Picked a different GitHub account than the one linked",
  "auth/network-request-failed": "Lost connection during GitHub sign-in",
  "auth/too-many-requests": "Too many sign-in attempts",
  "auth/unauthorized-domain": "This site isn't on Firebase's list of allowed domains",
  "auth/internal-error": "Firebase or GitHub failed during sign-in",
  github_scope_missing: "Didn't give the repo permission",
  github_token_invalid: "GitHub refused the sign-in it had just given",
  github_unreachable: "GitHub couldn't be reached",
  github_email_unverified: "Their GitHub account has no verified email",
  github_identity_mismatch: "The GitHub sign-in belongs to someone else",
  email_in_use: "Their email already has a GitPulse account",
  github_reconnect_required: "GitHub no longer accepts their access; they need to reconnect",
  sync_stalled: "The sync stopped making progress",
  sync_failed: "The sync failed",
};

export function problemTitle(p: { code: string; message: string }): string {
  // A crash in the API: its kind says more than its message alone.
  if (/(Error|Exception)$/.test(p.code) && p.message && p.message !== p.code) return `${p.code}: ${p.message}`;
  return MEANING[p.code] ?? (p.message || p.code || "Unknown problem");
}
