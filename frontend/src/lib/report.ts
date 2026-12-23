"use client";

import { FirebaseError } from "firebase/app";
import { API_BASE, appPathname } from "./base-path";
import { deviceId } from "./device";
import { firebaseAuth } from "./firebase";

/**
 * Tells the API that something failed in the browser, for the admin console's
 * Errors page: without this, a GitHub window that was blocked or closed leaves no
 * trace anywhere. Sends what went wrong and where, never a token or a password.
 * Fire and forget: a report that fails is dropped.
 */
export function reportProblem(source: "signin" | "connect" | "page", error: unknown, email?: string | null): void {
  void send(source, error, email).catch(() => undefined);
}

/** Not problems: a wrong password, or a second click replacing the first window. */
const IGNORED = new Set(["auth/invalid-credential", "auth/cancelled-popup-request"]);

async function send(source: string, error: unknown, email?: string | null) {
  const e = error as { code?: unknown; name?: string; message?: string; status?: number } | null;
  const code = typeof e?.code === "string" ? e.code : "";
  if (IGNORED.has(code) || e?.status === 0) return; // status 0: the API can't be reached
  // Firebase names the account when a GitHub email already belongs to one.
  const theirs = error instanceof FirebaseError ? (error.customData?.email as string | undefined) : undefined;

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const device = deviceId(); // most problems happen before sign-in: this is how to tell whose it was
  if (device) headers["X-Device-Id"] = device;
  const user = firebaseAuth().currentUser;
  const token = user ? await user.getIdToken().catch(() => null) : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  await fetch(`${API_BASE}/api/errors`, {
    method: "POST",
    headers,
    keepalive: true, // still sent if the page is being closed
    body: JSON.stringify({
      source,
      code: code.slice(0, 80),
      message: `${source === "page" && e?.name ? `${e.name}: ` : ""}${e?.message ?? String(error)}`.slice(0, 1000),
      where: place().slice(0, 200),
      email: (email ?? theirs ?? "").slice(0, 254),
    }),
  });
}

/** The page, without the names in it (a repository, a member). */
function place(): string {
  return appPathname()
    .replace(/(\/repositories\/)[^/]+/, "$1[name]")
    .replace(/(\/admin\/members\/)[^/]+/, "$1[email]");
}
