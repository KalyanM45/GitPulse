"use client";

/**
 * Authentication, backed by Firebase Auth.
 *
 * Firebase owns passwords, email verification and password reset (it sends those
 * emails itself), and keeps the session signed in across reloads. The API trusts
 * a Firebase ID token: a JWT that Firebase refreshes about every hour, which
 * `authFetch` attaches to every request.
 */

import { FirebaseError } from "firebase/app";
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  updateProfile,
  validatePassword,
  type User,
} from "firebase/auth";
import { firebaseAuth } from "./firebase";

import { API_BASE } from "./base-path";

export type { User };

/** Error with a machine-readable `code` (from the API, or Firebase's own code). */
export class AuthApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string = "",
  ) {
    super(message);
    this.name = "AuthApiError";
  }
}

export async function errorFromResponse(res: Response): Promise<AuthApiError> {
  let message = `Request failed (${res.status})`;
  let code = "";
  try {
    const d = (await res.json())?.detail;
    if (typeof d === "string") message = d;
    else if (d && typeof d === "object" && "message" in d) {
      message = String(d.message);
      code = String(d.code ?? "");
    }
  } catch {
    /* non-JSON body: keep the generic message */
  }
  return new AuthApiError(message, res.status, code);
}

// ── Friendly messages for Firebase errors ──────────────────────────────────

const MESSAGES: Record<string, string> = {
  "auth/invalid-credential": "Incorrect email or password.",
  "auth/wrong-password": "Incorrect email or password.",
  "auth/user-not-found": "Incorrect email or password.",
  "auth/invalid-email": "Enter a valid email address.",
  "auth/missing-password": "Enter your password.",
  "auth/email-already-in-use": "An account with this email already exists. Try signing in instead.",
  "auth/weak-password": "That password is too weak.",
  "auth/password-does-not-meet-requirements": "Your password doesn't meet the requirements below.",
  "auth/too-many-requests": "Too many attempts. Please wait a few minutes and try again.",
  "auth/user-disabled": "This account has been disabled.",
  "auth/network-request-failed": "Can't reach the server. Check your connection and try again.",
  "auth/operation-not-allowed": "This sign-in method isn't enabled in Firebase yet.",
  "auth/popup-closed-by-user": "The GitHub window was closed before finishing. Please try again.",
  "auth/cancelled-popup-request": "The GitHub window was closed before finishing. Please try again.",
  "auth/popup-blocked": "Your browser blocked the GitHub window. Allow pop-ups for this site and try again.",
  "auth/account-exists-with-different-credential": "This GitHub account's email is already used by another sign-in. Contact support.",
  "auth/unauthorized-domain": "This website isn't authorised to use sign-in. Add it in Firebase → Authentication → Settings.",
};

export function authMessage(err: unknown, fallback = "Something went wrong. Please try again."): string {
  if (err instanceof FirebaseError) return MESSAGES[err.code] ?? fallback;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

// ── Session ────────────────────────────────────────────────────────────────

const expiredListeners = new Set<() => void>();

/** Called when the API rejects a freshly refreshed token: the session is over. */
export function onSessionExpired(fn: () => void): () => void {
  expiredListeners.add(fn);
  return () => expiredListeners.delete(fn);
}

/** fetch() for protected API routes: adds the ID token, retries once on 401. */
export async function authFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const user = firebaseAuth().currentUser;
  const send = (token: string | null) =>
    fetch(url, {
      ...init,
      headers: { ...(init.headers ?? {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });

  // getIdToken() returns the cached token, refreshing it only when near expiry.
  let res = await send(user ? await user.getIdToken() : null);
  // Nobody signed in: a 401 is expected, and there is no session to end.
  if (res.status !== 401 || !user) return watchAccess(res);

  // The cached token may have been revoked or the clock may be off: force a new one.
  res = await send(await user.getIdToken(true).catch(() => null));
  if (res.status === 401) expiredListeners.forEach((fn) => fn());
  return watchAccess(res);
}

const accessListeners = new Set<() => void>();

/**
 * Called when the API says the signed-in user's standing changed mid-session:
 * an admin removed their access (403 not_invited), or GitHub stopped accepting
 * their token (409 github_reconnect_required / github_not_connected). The auth
 * provider then re-reads the user, and the layouts move to the right screen.
 */
export function onAccessChanged(fn: () => void): () => void {
  accessListeners.add(fn);
  return () => accessListeners.delete(fn);
}

const ACCESS_CODES = new Set(["not_invited", "github_reconnect_required", "github_not_connected"]);

function watchAccess(res: Response): Response {
  if (res.status !== 403 && res.status !== 409) return res;
  res
    .clone()
    .json()
    .then((body) => {
      if (ACCESS_CODES.has(body?.detail?.code)) accessListeners.forEach((fn) => fn());
    })
    .catch(() => undefined);
  return res;
}

export interface GitHubConnection {
  connected: boolean;
  login?: string;
  name?: string;
  avatar_url?: string;
  missing_scopes?: string[];
  needs_reconnect?: boolean;
  /** Why a reconnect is needed: GitHub refused the token, or the server can't read it. */
  reconnect_reason?: "token_refused" | "token_unreadable" | null;
  /** Other GitPulse users connected to the same GitHub account: they see the same data. */
  shared_with?: string[];
  /** Not connected, but permanently linked to this GitHub account: only it can be connected. */
  linked_login?: string;
}

export interface SyncJob {
  status: "running" | "done" | "failed" | "idle";
  step?: string | null;
  /** How far into the current step, while running (the repositories step reports
   * it): `done` of `total`, and the `item` (repository) being fetched now. */
  detail?: { done: number; total: number; item: string } | null;
  steps?: { id: string; label: string }[];
  started_at?: string | null;
  finished_at?: string | null;
  error?: string | null;
  error_code?: string | null;
  result?: import("./types").SyncResult | null;
}

export interface AppUser {
  id: string;
  email: string;
  name: string;
  created_at: string | null;
  github: GitHubConnection;
  sync: SyncJob | null;
  last_synced_at: string | null;
  is_admin: boolean;
  billing: Billing;
}

export type Plan = "free" | "pro";

export interface PaymentProvider {
  id: "razorpay" | "stripe";
  label: string;
  region: string;
  price: string;
  /** false: not set up yet, shown as "coming soon" */
  available: boolean;
}

export interface Billing {
  enabled: boolean;
  plan: Plan;
  /** Pro given by an admin, without paying */
  granted: boolean;
  /** The GitHub account their Pro is tied to */
  pro_github_login: string | null;
  /** Entitled to Pro, but a different GitHub account is connected now, so it's paused */
  pro_on_other_github: boolean;
  subscription: {
    provider: "razorpay" | "stripe" | null;
    status: "active" | "past_due" | "canceled" | "incomplete" | null;
    current_period_end: string | null;
    cancel_at_period_end: boolean;
    can_manage_payment: boolean;
  } | null;
  providers: PaymentProvider[];
  limits: { free_sync_hours: number; pro_sync_hours: number };
  /** Seconds until a Free user's "Sync now" works again; 0 = now. */
  manual_sync_available_in: number;
}

export type CheckoutStart =
  | { provider: "stripe"; url: string }
  | { provider: "razorpay"; key_id: string; subscription_id: string; email: string; name: string };

export interface RazorpaySuccess {
  razorpay_payment_id: string;
  razorpay_subscription_id: string;
  razorpay_signature: string;
}

export const billingApi = {
  get: () => apiCall<Billing>("/api/billing"),
  checkout: (provider: PaymentProvider["id"]) =>
    apiCall<CheckoutStart>("/api/billing/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider }),
    }),
  verifyRazorpay: (reply: RazorpaySuccess) =>
    apiCall<Billing>("/api/billing/razorpay/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reply),
    }),
  cancel: () => apiCall<Billing>("/api/billing/cancel", { method: "POST" }),
  portal: () => apiCall<{ url: string }>("/api/billing/portal", { method: "POST" }),
};

async function apiCall<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await authFetch(`${API_BASE}${path}`, init);
  } catch {
    throw new AuthApiError("Can't reach the server. Check your connection and try again.", 0);
  }
  if (!res.ok) throw await errorFromResponse(res);
  return res.json() as Promise<T>;
}

// ── Invite-only program ─────────────────────────────────────────────────────

export interface AccessRequestInput {
  name?: string;
  github?: string;
  note?: string;
}

export interface AccessRequest extends Required<AccessRequestInput> {
  id: string;
  email: string;
  status: "pending" | "approved" | "rejected";
  created_at: string | null;
  decided_at: string | null;
}

export interface Member {
  email: string;
  role: "admin" | "config" | "invited";
  invited_at: string | null;
  signed_up: boolean;
  /** An admin can type in a new password for them */
  can_set_password: boolean;
  name: string;
  /** When they signed up */
  joined_at: string | null;
  invited_by: string | null;
  /** What they wrote when asking to join, if they asked */
  request: AccessRequest | null;
  pro_github_login: string | null;
  pro_on_other_github: boolean;
  github_login: string | null;
  avatar_url: string | null;
  last_seen_at: string | null;
  /** The plan they have, or will have when they sign up */
  plan: "free" | "pro" | null;
  /** Pro because of a subscription (not because they're an admin, or billing is off) */
  paid: boolean;
  /** Pro given by an admin on the Access page */
  granted: boolean;
  /** Other members connected to the same GitHub account (they share its data) */
  shares_github_with: string[];
  subscription: {
    provider: "stripe" | "razorpay";
    status: string;
    cancel_at_period_end: boolean;
    current_period_end: string | null;
  } | null;
}

export const accessApi = {
  /** Signed in (verified email) only: the request is for the account's own email. */
  request: (input: AccessRequestInput) =>
    apiCall<{ message: string }>("/api/access/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
  /** For a signed-in user without access: have they asked already? */
  status: () =>
    apiCall<{ email: string; has_access: boolean; request: AccessRequest["status"] | null; mode?: "invite" | "admins" }>(
      "/api/access/status",
    ),
};

export interface DemoInfo {
  available: boolean;
  login?: string;
  name?: string;
  avatar_url?: string;
  private_repos_hidden?: number;
}

export const demoApi = {
  /** Public profile of the demo account, for the demo banner. */
  info: async (): Promise<DemoInfo> => {
    const res = await fetch(`${API_BASE}/api/demo`);
    if (!res.ok) throw await errorFromResponse(res);
    return res.json();
  },
};

export const adminApi = {
  requests: (status?: AccessRequest["status"]) =>
    apiCall<AccessRequest[]>(`/api/admin/requests${status ? `?status=${status}` : ""}`),
  approve: (id: string) => apiCall<AccessRequest>(`/api/admin/requests/${id}/approve`, { method: "POST" }),
  reject: (id: string) => apiCall<AccessRequest>(`/api/admin/requests/${id}/reject`, { method: "POST" }),
  members: () => apiCall<Member[]>("/api/admin/members"),
  /** Give a member a new password (only when the server has the Firebase admin key). */
  setPassword: (email: string, password: string) =>
    apiCall<{ ok: boolean }>(`/api/admin/members/${encodeURIComponent(email)}/password`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    }),
  setPlan: (email: string, plan: Plan) =>
    apiCall<{ status: string }>(`/api/admin/members/${encodeURIComponent(email)}/plan`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plan }),
    }),
  invite: (email: string) =>
    apiCall<{ email: string }>("/api/admin/invites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    }),
  revoke: (email: string) =>
    apiCall<{ status: string }>(`/api/admin/invites/${encodeURIComponent(email)}`, { method: "DELETE" }),
  overview: () => apiCall<AdminOverview>("/api/admin/overview"),
  sessions: (status: SessionFilter, email?: string) =>
    apiCall<Session[]>(
      `/api/admin/sessions?status=${status}${email ? `&email=${encodeURIComponent(email)}` : ""}`,
    ),
  endSession: (id: string) =>
    apiCall<{ ok: boolean }>(`/api/admin/sessions/${encodeURIComponent(id)}/end`, { method: "POST" }),
  /** End every session of a member, on every device. */
  signOutEverywhere: (email: string) =>
    apiCall<{ ended: number; firebase_revoked: boolean }>(
      `/api/admin/members/${encodeURIComponent(email)}/sign-out`,
      { method: "POST" },
    ),
};

// ── Admin console ───────────────────────────────────────────────────────────

export type SessionFilter = "active" | "signed_in" | "ended" | "all";

/** One sign-in on one device (every token refreshed from it shares it). */
export interface Session {
  id: string;
  email: string;
  signed_in_at: string | null;
  last_seen_at: string | null;
  ip: string;
  user_agent: string;
  browser: string;
  os: string;
  mobile: boolean;
  /** Used in the last 15 minutes and not ended. */
  active: boolean;
  ended_at: string | null;
  /** "self" (signed out), "admin:<email>", or "password" (an admin set a new one). */
  ended_by: string | null;
  /** The admin's own session, on this device. */
  current: boolean;
}

export interface AdminOverview {
  people: {
    members: number;
    signed_up: number;
    admins: number;
    pending_requests: number;
    github_connected: number;
    needs_reconnect: number;
  };
  plans: { free: number; pro_paid: number; pro_granted: number; pro_other: number };
  activity: { active_now: number; day: number; week: number; month: number };
  daily: { day: string; signups: number; sign_ins: number }[];
  browsers: { name: string; count: number }[];
  systems: { name: string; count: number }[];
  reconnect: {
    email: string;
    login: string | null;
    since: string | null;
    reason: "token_refused" | "token_unreadable";
    request: string | null;
  }[];
  accounts: {
    login: string | null;
    people: string[];
    last_sync_at: string | null;
    status: "running" | "done" | "failed" | "never";
    error: string | null;
    finished_at: string | null;
  }[];
  recent_sign_ins: Session[];
}

export type GitHubPreview = {
  login: string;
  name: string;
  avatar_url: string;
  email: string;
  /** Already linked to this GitHub account (reconnecting): no confirmation needed. */
  already_linked: boolean;
};

export const githubApi = {
  /** Hand the token from the GitHub popup to the API; starts the first sync. */
  /** Which GitHub account the popup signed in to; nothing is saved yet. */
  preview: (accessToken: string) =>
    apiCall<GitHubPreview>("/api/github/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ access_token: accessToken }),
    }),
  connect: (accessToken: string, confirmed = false) =>
    apiCall<AppUser>("/api/github/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ access_token: accessToken, confirmed }),
    }),
  syncStatus: () => apiCall<SyncJob>("/api/github/sync"),
  startSync: () => apiCall<SyncJob>("/api/github/sync", { method: "POST" }),
  disconnect: () => apiCall<{ status: string }>("/api/github/disconnect", { method: "POST" }),
};

export const authApi = {
  /** The API's record of the signed-in user; 403 means signed in but no access. */
  me: () => apiCall<AppUser>("/api/auth/me"),

  signUp: async (email: string, password: string, name: string) => {
    const cred = await createUserWithEmailAndPassword(firebaseAuth(), email.trim(), password);
    if (name.trim()) await updateProfile(cred.user, { displayName: name.trim() }).catch(() => undefined);
    await sendEmailVerification(cred.user);
    return cred.user;
  },

  signIn: (email: string, password: string) =>
    signInWithEmailAndPassword(firebaseAuth(), email.trim(), password).then((c) => c.user),

  resendVerification: async () => {
    const user = firebaseAuth().currentUser;
    if (user) await sendEmailVerification(user);
  },

  /** Firebase replies the same whether or not the email has an account. */
  sendPasswordReset: (email: string) => sendPasswordResetEmail(firebaseAuth(), email.trim()),

  /**
   * End this device's session on the server first, so a copy of its token stops
   * working too, then forget the tokens here. Plain fetch, not authFetch: a
   * refused token must not set off "session expired" mid-sign-out, and signing
   * out has to work even when the API can't be reached.
   */
  signOut: async () => {
    const user = firebaseAuth().currentUser;
    if (user) {
      try {
        const token = await user.getIdToken();
        await fetch(`${API_BASE}/api/auth/signout`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(4000),
        });
      } catch {
        // Offline or slow: the token still expires within the hour.
      }
    }
    await firebaseSignOut(firebaseAuth());
  },
};

// ── Password rules (read from the policy set in the Firebase console) ─────────

export interface PasswordRule {
  label: string;
  ok: boolean;
}

export async function checkPassword(password: string): Promise<{ valid: boolean; rules: PasswordRule[] }> {
  try {
    const s = await validatePassword(firebaseAuth(), password);
    const o = s.passwordPolicy.customStrengthOptions;
    const rules: PasswordRule[] = [];
    if (o.minPasswordLength)
      rules.push({ label: `At least ${o.minPasswordLength} characters`, ok: !!s.meetsMinPasswordLength });
    if (o.containsLowercaseLetter)
      rules.push({ label: "A lowercase letter", ok: !!s.containsLowercaseLetter });
    if (o.containsUppercaseLetter)
      rules.push({ label: "An uppercase letter", ok: !!s.containsUppercaseLetter });
    if (o.containsNumericCharacter) rules.push({ label: "A number", ok: !!s.containsNumericCharacter });
    if (o.containsNonAlphanumericCharacter)
      rules.push({ label: "A symbol (e.g. ! @ # $)", ok: !!s.containsNonAlphanumericCharacter });
    return { valid: s.isValid, rules };
  } catch {
    // Policy couldn't be loaded (offline?): fall back to Firebase's minimum and let
    // the server have the final word on submit.
    const ok = password.length >= 6;
    return { valid: ok, rules: [{ label: "At least 6 characters", ok }] };
  }
}

/** Only same-site paths: never let ?next= send someone to another domain. */
export function safeNext(next: string | null | undefined, fallback = "/dashboard"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  return next;
}
