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
  EmailAuthProvider,
  linkWithCredential,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  applyActionCode,
  confirmPasswordReset,
  sendEmailVerification,
  sendPasswordResetEmail,
  verifyPasswordResetCode,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  updatePassword,
  updateProfile,
  validatePassword,
  type User,
} from "firebase/auth";
import { firebaseAuth, githubProvider, signInToConsoleWithGitHub, signInWithGitHubPopup } from "./firebase";
import { reportProblem } from "./report";

import { deviceId } from "./device";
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
  "auth/expired-action-code": "This link has expired.",
  "auth/invalid-action-code": "This link was already used, or it has expired.",
  "auth/weak-password": "That password is too weak.",
  "auth/password-does-not-meet-requirements": "Your password doesn't meet the requirements below.",
  "auth/too-many-requests": "Too many attempts. Please wait a few minutes and try again.",
  "auth/user-disabled": "This account has been disabled.",
  "auth/network-request-failed": "Can't reach the server. Check your connection and try again.",
  "auth/operation-not-allowed": "This sign-in method isn't enabled in Firebase yet.",
  "auth/popup-closed-by-user": "The GitHub window was closed before finishing. Please try again.",
  "auth/cancelled-popup-request": "The GitHub window was closed before finishing. Please try again.",
  "auth/popup-blocked": "Your browser blocked the GitHub window. Allow pop-ups for this site and try again.",
  "auth/account-exists-with-different-credential":
    "This GitHub account's email already has a GitPulse account. Sign in with your email and password, then connect GitHub.",
  "auth/provider-already-linked": "This account already has a password.",
  "auth/credential-already-in-use": "That email is already used by another GitPulse account.",
  "auth/unauthorized-domain": "This website isn't authorised to use sign-in. Add it in Firebase → Authentication → Settings.",
};

export function authMessage(err: unknown, fallback = "Something went wrong. Please try again."): string {
  if (err instanceof FirebaseError) return MESSAGES[err.code] ?? fallback;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

// ── Session ────────────────────────────────────────────────────────────────

/**
 * A "Continue with GitHub" sign-in still finishing on the server (verifying the
 * email, connecting GitHub). Firebase reports the new user as soon as the popup
 * closes, before that: the auth provider waits for this, so the person doesn't
 * flash through "verify your email" on the way in.
 */
let githubSignIn: Promise<void> | null = null;

export async function waitForGitHubSignIn(): Promise<void> {
  await githubSignIn?.catch(() => undefined);
}

/** Has this account a password, besides GitHub? Accounts made with GitHub set one after. */
export function hasPassword(user: User): boolean {
  return user.providerData.some((p) => p.providerId === "password");
}

const expiredListeners = new Set<() => void>();

/** Called when the API rejects a freshly refreshed token: the session is over. */
export function onSessionExpired(fn: () => void): () => void {
  expiredListeners.add(fn);
  return () => expiredListeners.delete(fn);
}

/** fetch() for protected API routes: adds the ID token, retries once on 401. */
export async function authFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const user = firebaseAuth().currentUser;
  const device = deviceId();
  const send = (token: string | null) =>
    fetch(url, {
      ...init,
      headers: {
        ...(init.headers ?? {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(device ? { "X-Device-Id": device } : {}),
      },
    });

  // getIdToken() returns the cached token, refreshing it only when near expiry.
  let res = await send(user ? await tokenOf(user) : null);
  // Nobody signed in: a 401 is expected, and there is no session to end.
  if (res.status !== 401 || !user) return watchAccess(res);

  // The cached token may have been revoked or the clock may be off: force a new one.
  res = await send(await tokenOf(user, true));
  // Only a fresh token the API still refuses means the session really is over.
  if (res.status === 401) expiredListeners.forEach((fn) => fn());
  return watchAccess(res);
}

/**
 * The user's ID token. A refresh that fails because the network is down (offline,
 * or a laptop just woken from sleep) is thrown as a network error, like a failed
 * fetch: sending the request without a token would get a 401 and sign them out.
 * A refresh Firebase refuses for good (account disabled or deleted) signs them out
 * through Firebase itself.
 */
async function tokenOf(user: User, forceRefresh = false): Promise<string> {
  try {
    return await user.getIdToken(forceRefresh);
  } catch (e) {
    throw new TypeError(
      e instanceof FirebaseError && e.code === "auth/network-request-failed"
        ? "Network error: couldn't reach the sign-in service."
        : "Couldn't refresh your sign-in. Please try again.",
    );
  }
}

const accessListeners = new Set<() => void>();

/**
 * Called when the API says the signed-in user's standing changed mid-session:
 * the dev copy refused a non-admin (403 admins_only), or GitHub stopped accepting
 * their token (409 github_reconnect_required / github_not_connected). The auth
 * provider then re-reads the user, and the layouts move to the right screen.
 */
export function onAccessChanged(fn: () => void): () => void {
  accessListeners.add(fn);
  return () => accessListeners.delete(fn);
}

const consoleListeners = new Set<() => void>();

/** Called when the API says the admin console's own sign-in has run out. */
export function onConsoleClosed(fn: () => void): () => void {
  consoleListeners.add(fn);
  return () => consoleListeners.delete(fn);
}

const ACCESS_CODES = new Set(["admins_only", "github_reconnect_required", "github_not_connected"]);

function watchAccess(res: Response): Response {
  if (res.status !== 403 && res.status !== 409) return res;
  res
    .clone()
    .json()
    .then((body) => {
      if (ACCESS_CODES.has(body?.detail?.code)) accessListeners.forEach((fn) => fn());
      if (body?.detail?.code === "admin_session_required") consoleListeners.forEach((fn) => fn());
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

/** A sync waiting for a free slot: its place in line and when it should start
 * (assuming each sync ahead takes the typical time). */
export interface SyncQueue {
  position: number;
  ahead: number;
  estimated_start_at: string;
  queued_at: string;
}

export interface SyncJob {
  /** queued: waiting in line for a free slot; it starts by itself. */
  status: "queued" | "running" | "done" | "failed" | "idle";
  queue?: SyncQueue | null;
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
  /** The zone dates are shown in (IANA name), or null for the browser's own */
  timezone: string | null;
  /** Chose "Later" when asked to set a password after a GitHub sign-up */
  password_skipped: boolean;
  /** Asked for in Settings: the account is erased on delete_at */
  deletion: { requested_at: string; delete_at: string } | null;
}

export type Plan = "free" | "pro" | "pro_max";
export type PaidPlan = Exclude<Plan, "free">;

export interface PaymentProvider {
  id: "razorpay" | "stripe";
  label: string;
  region: string;
  /** Pro's price label */
  price: string;
  /** false: no tier is set up yet, shown as "coming soon" */
  available: boolean;
  /** Price and availability of each paid tier with this gateway */
  plans: Record<PaidPlan, { price: string; available: boolean }>;
}

export interface PlanLimits {
  /** Full sync (repositories and everything else) */
  sync_every_hours: number;
  /** Followers & following check (missing from an older API) */
  audience_every_hours?: number;
  /** "Sync now" presses per manual_window; null = no limit */
  manual_syncs: number | null;
  manual_window: "day" | "week";
  /** null = every repository */
  analysis_repos: number | null;
}

export interface Billing {
  enabled: boolean;
  plan: Plan;
  /** A plan given by an admin, without paying */
  granted: boolean;
  granted_plan: PaidPlan | null;
  /** The GitHub account their plan is tied to */
  pro_github_login: string | null;
  /** Entitled to a paid plan, but a different GitHub account is connected now, so it's paused */
  pro_on_other_github: boolean;
  subscription: {
    provider: "razorpay" | "stripe" | null;
    plan: PaidPlan;
    status: "active" | "past_due" | "canceled" | "incomplete" | null;
    current_period_end: string | null;
    cancel_at_period_end: boolean;
    can_manage_payment: boolean;
  } | null;
  providers: PaymentProvider[];
  /** Where to ask for a paid plan while they aren't on sale (billing off), or null */
  contact_email: string | null;
  plans: Record<Plan, PlanLimits>;
  sync: {
    /** When this account next syncs on its own (ISO), or null if not known */
    next_scheduled_at: string | null;
    /** "Sync now" presses per day or week (manual_window); null = no limit */
    manual_limit: number | null;
    manual_window: "day" | "week";
    /** Left in this day or week; null = no limit */
    manual_left: number | null;
    /** When the count starts again (ISO): next midnight IST, or Monday 00:00 IST */
    manual_resets_at: string;
    /** Why "Sync now" can't run, or null */
    manual_blocked: { code: "sync_not_in_plan" | "sync_limit"; message: string } | null;
  };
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
  checkout: (provider: PaymentProvider["id"], plan: PaidPlan) =>
    apiCall<CheckoutStart>("/api/billing/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider, plan }),
    }),
  changePlan: (plan: PaidPlan) =>
    apiCall<Billing>("/api/billing/change-plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plan }),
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

const jsonBody = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/**
 * Ask GitPulse to send an account email; false when it isn't set up to, and
 * Firebase should send its own.
 */
async function sentByUs(path: string, body?: unknown): Promise<boolean> {
  try {
    await apiCall(path, body ? jsonBody(body) : { method: "POST" });
    return true;
  } catch (e) {
    if (e instanceof AuthApiError && e.code !== "too_many_attempts") return false;
    throw e;
  }
}

/** The "Stop these emails" link: it says who, so there's no sign-in. */
export const emailApi = {
  stop: (token: string) => apiCall<{ stopped: boolean }>(`/api/email/stop?t=${encodeURIComponent(token)}`, { method: "POST" }),
  resume: (token: string) =>
    apiCall<{ stopped: boolean }>(`/api/email/resume?t=${encodeURIComponent(token)}`, { method: "POST" }),
};

// ── Access and members ──────────────────────────────────────────────────────

export interface Member {
  email: string;
  role: "admin" | "member";
  /** An admin set at deploy, who can't be removed here and who chooses the others */
  owner: boolean;
  signed_up: boolean;
  /** Started signing up and never got in: hasn't verified the email, or hasn't come back since */
  unfinished: "verify" | "come_in" | null;
  /** An admin can type in a new password for them */
  can_set_password: boolean;
  name: string;
  /** When they signed up */
  joined_at: string | null;
  pro_github_login: string | null;
  pro_on_other_github: boolean;
  github_login: string | null;
  avatar_url: string | null;
  last_seen_at: string | null;
  /** All-time minutes spent in GitPulse */
  minutes: number;
  /** The plan they have, or will have when they sign up */
  plan: Plan | null;
  /** On a paid plan because of a subscription (not because they're an admin or were given one) */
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

export interface SyncSchedule {
  plan: Plan;
  every_hours: number;
  /** The account's next automatic sync (ISO) */
  next_at: string;
  /** A retry after a failed automatic sync, if one is waiting (ISO) */
  retry_at: string | null;
  /** Its fixed place in the cycle, in IST, e.g. "daily at 00:05 IST" */
  place: string;
  /** The followers & following check, on its own shorter cycle */
  audience?: { every_hours: number; next_at: string | null; place: string | null };
}

export interface UserSettings {
  timezone: string | null;
  schedule: SyncSchedule;
}

export interface SyncRun {
  id: string;
  kind: "full" | "followers";
  trigger: "scheduled" | "retry" | "manual" | "connect";
  /** "you", "member" (someone else sharing this GitHub account) or null (automatic) */
  started_by: "you" | "member" | null;
  status: "running" | "done" | "failed";
  started_at: string;
  finished_at: string | null;
  duration_s: number | null;
  repos: number | null;
  error: string | null;
}

export const settingsApi = {
  /** Set the account to be deleted in 30 days; keepAccount takes it back. */
  deleteAccount: () => apiCall<Pick<AppUser, "deletion">>("/api/settings/deletion", { method: "POST" }),
  keepAccount: () => apiCall<Pick<AppUser, "deletion">>("/api/settings/deletion", { method: "DELETE" }),
  get: () => apiCall<UserSettings>("/api/settings"),
  save: (body: { timezone: string | null }) =>
    apiCall<UserSettings>("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  /** Sync history, newest first. `source`: only scheduled syncs, or only the ones you started. */
  activity: (opts: { page?: number; perPage?: number; source?: "scheduled" | "you" } = {}) => {
    const q = new URLSearchParams({ limit: String(opts.perPage ?? 20), page: String(opts.page ?? 1) });
    if (opts.source) q.set("source", opts.source);
    return apiCall<{ runs: SyncRun[]; more: boolean; total?: number }>(`/api/settings/activity?${q}`);
  },
};

export const accessApi = {
  /** Can this account use GitPulse? Everyone can, except on the admins-only dev copy. */
  status: () => apiCall<{ email: string; has_access: boolean; mode: "open" | "admins" }>("/api/access/status"),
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

/** All-time usage, from GET /api/admin/metrics. */
export interface AdminMetrics {
  generated_at: string;
  include_admins: boolean;
  /** When the earliest still-stored use happened: totals start there. */
  counting_since: string | null;
  accounts: { total: number; github_connected: number; by_plan: Record<Plan, number>; new_30d: number };
  usage: {
    people_used: number;
    never_used: number;
    minutes: number;
    sessions: number;
    active_days: number;
    avg_minutes_per_person: number;
    avg_sessions_per_person: number;
    avg_session_minutes: number;
    active_7d: number;
    active_30d: number;
  };
  monthly: { month: string; people: number; minutes: number; person_days: number; new_accounts: number }[];
  people: {
    email: string;
    admin: boolean;
    plan: Plan | null;
    has_account: boolean;
    github_login: string | null;
    joined_at: string | null;
    sessions: number;
    minutes: number;
    active_days: number;
    first_at: string | null;
    last_at: string | null;
  }[];
}

/** The console's own sign-in (GET/POST /api/admin/session). */
export interface ConsoleSession {
  email: string;
  name: string;
  /** Owners choose the other admins */
  owner: boolean;
  /** When it runs out (ISO) */
  until: string;
  /** The app's address, when the console is on a different site */
  app_url: string | null;
}

export type ProblemSource = "signin" | "connect" | "sync" | "api" | "page";

/** The same failure, however many times it happened. */
export interface Problem {
  id: string;
  source: ProblemSource;
  code: string;
  message: string;
  where: string;
  count: number;
  people: number;
  /** The latest person; not `sure` when it's a guess from their browser */
  who: { email: string; sure: boolean } | null;
  first_at: string;
  last_at: string;
  status: "open" | "fixed";
  /** Marked fixed once, then happened again */
  came_back: boolean;
  fixed_by: string | null;
  fixed_at: string | null;
}

export interface ProblemEvent {
  id: string;
  problem: string;
  source: ProblemSource;
  code: string;
  message: string;
  where: string;
  email: string | null;
  /** False: the email is what the browser said before anyone was signed in */
  email_verified: boolean;
  /** Nobody was signed in: the member who used this browser closest to then */
  likely_email: string | null;
  login: string | null;
  browser: string | null;
  status: number | null;
  trace: string[];
  at: string;
}

export type EmailStage = "verify" | "connect" | "reconnect" | "first_sync" | "quiet" | "active";

export interface EmailPerson {
  email: string;
  name: string;
  admin: boolean;
  stage: EmailStage;
  joined_at: string | null;
  last_seen_at: string | null;
  github_login: string | null;
  avatar_url: string | null;
  /** The last thing that went wrong for them in the past 30 days */
  problem: { source: string; what: string; at: string } | null;
  last_email: { subject: string; at: string } | null;
  /** They asked not to get these emails */
  opted_out: boolean;
  /** Why their address can't be written to, if an email bounced or was marked as spam */
  undeliverable: string | null;
}

/** Someone's public activity on GitHub over the last 365 days */
export interface InvitePerson {
  github_id: number;
  login: string;
  name: string;
  followers: number;
  repos: number;
  active: number;
  total: number;
  repo: { name: string; stars: number } | null;
  /** The versions that are true for them, best first */
  fits: string[];
}

export interface InvitesPage {
  admins_only: boolean;
  /** Resend is set up */
  ready: boolean;
  from: string | null;
  versions: { id: string; name: string; about: string; needs_github: boolean }[];
}

/** Someone with a shared page who hasn't signed up */
export interface SharedPerson {
  id: string;
  login: string;
  name: string;
  avatar_url: string;
  /** The email that's true for them now */
  version: string;
  added_at: string;
  last_viewed_at: string | null;
  /** Nobody opened the link in time */
  expired: boolean;
  /** Where they were written to before, if they were */
  email: string;
  unsubscribed: boolean;
  last_email_at: string | null;
}

export interface SharedEmailsPage {
  admins_only: boolean;
  ready: boolean;
  from: string | null;
  versions: { id: string; name: string; about: string }[];
  people: SharedPerson[];
}

export interface EmailDraft {
  template: string;
  subject: string;
  heading: string;
  message: string;
  button: string;
  /** A page of the app ("/connect") or an https address */
  link: string;
  /** For "custom": the whole email, pasted */
  html: string;
}

export interface EmailTemplate extends Omit<EmailDraft, "template" | "html"> {
  id: string;
  name: string;
  about: string;
  group: EmailStage | "issue" | "all";
}

export interface EmailsPage {
  /** The Resend key and sender address are set */
  ready: boolean;
  from: string | null;
  reply_to: string | null;
  max_per_send: number;
  people: EmailPerson[];
  templates: EmailTemplate[];
}

export type SentKind = "member" | "invite" | "shared";

export interface SentEmail {
  id: string;
  kind: SentKind;
  email: string;
  login: string;
  /** Set for people without an account: how to unsubscribe them */
  contact_id: string | null;
  unsubscribed: boolean;
  subject: string;
  template: string;
  by: string;
  status: "sending" | "sent" | "failed";
  error: string | null;
  /** The last thing Resend saw happen to it, e.g. "delivered" or "bounced" */
  delivery: string | null;
  at: string;
}

export interface AdminAction {
  id: string;
  at: string;
  admin: string;
  action: string;
  target: string;
  detail: string;
  ip: string;
  browser: string;
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
}

/** One member's account health: statuses and counts, nothing from their dashboard. */
export interface MemberDetail {
  member: Member;
  github: {
    login: string;
    connected_at: string | null;
    working: boolean;
    stopped_at: string | null;
    scopes: string[];
    last_sync_at: string | null;
    next_sync_at: string | null;
    sync_status: string;
    sync_error: string | null;
    repositories: number;
    followers: number;
  } | null;
  linked_login: string | null;
  next_step: "sign_up" | "verify" | "connect" | "reconnect" | "first_sync" | "done";
  syncs: {
    id: string;
    kind: "full" | "followers";
    trigger: string;
    status: "running" | "done" | "failed";
    started_at: string | null;
    duration_s: number | null;
    error: string | null;
  }[];
  sessions: Session[];
  usage: { sessions: number; minutes: number; active_days: number };
  problems: ProblemEvent[];
  actions: AdminAction[];
  timeline: { at: string; kind: string; detail: string }[];
}

/**
 * Sign in to the admin console: a fresh sign-in, then the API opens the console
 * for it. If the API refuses, the sign-in is undone, along with the account
 * Firebase made if this GitHub account had none.
 */
async function openConsole(signIn: () => Promise<{ user: User; isNew: boolean }>): Promise<ConsoleSession> {
  const run = (async () => {
    const { user, isNew } = await signIn();
    try {
      return await apiCall<ConsoleSession>("/api/admin/session", { method: "POST" });
    } catch (e) {
      if (isNew) await user.delete().catch(() => undefined);
      await authApi.signOut();
      throw e;
    }
  })();
  // The auth provider waits for this, as for a GitHub sign-in to the app.
  const settled = run.then(() => undefined);
  settled.catch(() => undefined);
  githubSignIn = settled;
  try {
    return await run;
  } finally {
    if (githubSignIn === settled) githubSignIn = null;
  }
}

export interface LiveLog {
  at: string;
  text: string;
}

/** A sync that is running or waiting in line, as the admin console sees it: counts, no names. */
export interface LiveSync {
  login: string;
  status: "running" | "queued";
  trigger: string | null;
  step: string | null;
  steps: { id: string; label: string }[];
  detail: { done: number; total: number } | null;
  started_at: string | null;
  progress_at: string | null;
  queue: SyncQueue | null;
  log: LiveLog[];
}

/** The weekly update of the shared list behind ranks. */
export interface LiveList {
  /** waiting: started, and carrying on at the next run */
  status: "running" | "paused" | "waiting" | "idle";
  step: string | null;
  /** 0 to 1 */
  progress: number;
  /** Of the current step: developers, then repositories */
  read: number;
  expected: number | null;
  count: number | null;
  /** Which GitHub key it used last: "main", "backup" or "admin" */
  key: string | null;
  started_at: string | null;
  finished_at: string | null;
  next_at: string | null;
  paused_until: string | null;
  /** When an admin may ask for an update; null = any time */
  ask_from: string | null;
  log: LiveLog[];
}

export interface LiveNow {
  now: string;
  max_running: number;
  syncs: LiveSync[];
  checks: { login: string; started_at: string }[];
  pulses: { login: string; year: number; started_at: string | null }[];
  list: LiveList;
  recent: {
    id: string;
    login: string;
    kind: "full" | "followers";
    trigger: string | null;
    status: "done" | "failed";
    finished_at: string | null;
    duration_s: number | null;
    error: string | null;
  }[];
}

export const adminApi = {
  openWithGitHub: () => openConsole(signInToConsoleWithGitHub),
  openWithPassword: (identifier: string, password: string) =>
    openConsole(async () => ({ user: await authApi.signIn(identifier, password), isNew: false })),
  /** The open console, or null when it needs signing in to. */
  session: async (): Promise<ConsoleSession | null> => {
    try {
      return await apiCall<ConsoleSession>("/api/admin/session");
    } catch (e) {
      if (e instanceof AuthApiError && (e.status === 401 || e.status === 403)) return null;
      throw e;
    }
  },
  /** `days` 0: all time */
  problems: (days: number, source: ProblemSource | "all") =>
    apiCall<{ problems: Problem[] }>(`/api/admin/errors?days=${days}${source === "all" ? "" : `&source=${source}`}`),
  problemEvents: (id: string, page: number) =>
    apiCall<Paged<ProblemEvent>>(`/api/admin/errors/${encodeURIComponent(id)}?page=${page}`),
  markProblem: (id: string, fixed: boolean) =>
    apiCall<{ ok: boolean }>(`/api/admin/errors/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fixed }),
    }),
  /** What is running right now (Live page) */
  live: () => apiCall<LiveNow>("/api/admin/live"),
  updateRanksList: () => apiCall<{ ok: boolean }>("/api/admin/live/ranks-list", { method: "POST" }),
  activity: (page: number) => apiCall<Paged<AdminAction>>(`/api/admin/activity?page=${page}`),
  member: (email: string) => apiCall<MemberDetail>(`/api/admin/members/${encodeURIComponent(email)}`),
  /** Firebase emails the reset link; the activity log is told it was sent. */
  sendReset: async (email: string) => {
    await authApi.sendPasswordReset(email);
    await apiCall<{ ok: boolean }>(`/api/admin/members/${encodeURIComponent(email)}/reset-sent`, { method: "POST" });
  },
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
  setRole: (email: string, role: Member["role"]) =>
    apiCall<{ changed: boolean }>(`/api/admin/members/${encodeURIComponent(email)}/role`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role }),
    }),
  emails: () => apiCall<EmailsPage>("/api/admin/emails"),
  emailLog: (page: number, kind: SentKind | "all") =>
    apiCall<Paged<SentEmail> & { sees_delivery: boolean }>(`/api/admin/emails/log?page=${page}${kind === "all" ? "" : `&kind=${kind}`}`),
  /** What to give ChatGPT so it writes an email in our design. */
  emailPrompt: () => apiCall<{ prompt: string }>("/api/admin/emails/prompt"),
  previewEmail: (draft: EmailDraft, name: string) =>
    apiCall<{ subject: string; html: string }>("/api/admin/emails/preview", jsonBody({ draft, name })),
  testEmail: (draft: EmailDraft) => apiCall<{ to: string }>("/api/admin/emails/test", jsonBody({ draft })),
  /** `sendId` stays the same when a send is tried again, so nobody gets it twice. */
  sendEmail: (sendId: string, draft: EmailDraft, emails: string[]) =>
    apiCall<{ sent: number; skipped: { email: string; why: string }[] }>(
      "/api/admin/emails/send",
      jsonBody({ send_id: sendId, draft, emails }),
    ),
  invites: () => apiCall<InvitesPage>("/api/admin/emails/invites"),
  invitePerson: (login: string) =>
    apiCall<InvitePerson>(`/api/admin/emails/invites/person?login=${encodeURIComponent(login)}`),
  /** Without a person, a made-up one. */
  previewInvite: (version: string, name: string, person: InvitePerson | null) =>
    apiCall<{ subject: string; html: string }>("/api/admin/emails/invites/preview", jsonBody({ version, name, person })),
  /** To the admin themselves. */
  testInvite: (version: string, name: string, person: InvitePerson | null) =>
    apiCall<{ to: string }>("/api/admin/emails/invites/test", jsonBody({ version, name, person })),
  sendInvite: (invite: { email: string; login: string; name: string; version: string }) =>
    apiCall<{ email: string; subject: string }>("/api/admin/emails/invites", jsonBody(invite)),
  sharedEmails: () => apiCall<SharedEmailsPage>("/api/admin/emails/shared"),
  /** Without a profile, a made-up person. */
  previewShared: (version: string, name: string, profile: string | null) =>
    apiCall<{ subject: string; html: string }>("/api/admin/emails/shared/preview", jsonBody({ version, name, profile })),
  testShared: (version: string, name: string, profile: string | null) =>
    apiCall<{ to: string }>("/api/admin/emails/shared/test", jsonBody({ version, name, profile })),
  sendShared: (body: { profile: string; email: string; name: string; version: string }) =>
    apiCall<{ email: string; subject: string }>("/api/admin/emails/shared", jsonBody(body)),
  /** Unsubscribe someone without an account. */
  stopInvites: (id: string) => apiCall<{ ok: boolean }>(`/api/admin/emails/invites/${id}/stop`, { method: "POST" }),
  overview: () => apiCall<AdminOverview>("/api/admin/overview"),
  /** Who's online, sessions, time spent; days and hours in this browser's time zone. */
  insights: (days: number, includeAdmins: boolean, includeShared = false) =>
    apiCall<AdminInsights>(
      `/api/admin/insights?days=${days}&include_admins=${includeAdmins}&include_shared=${includeShared}` +
        `&tz=${-new Date().getTimezoneOffset()}`,
    ),
  /** All-time totals: accounts, people who used it, sessions and hours. */
  metrics: (includeAdmins: boolean) => 
    apiCall<AdminMetrics>(`/api/admin/metrics?include_admins=${includeAdmins}&tz=${-new Date().getTimezoneOffset()}`),
  sessions: (status: SessionFilter, includeShared = false) =>
    apiCall<Session[]>(`/api/admin/sessions?status=${status}&include_shared=${includeShared}`),
  endSession: (id: string) =>
    apiCall<{ ok: boolean }>(`/api/admin/sessions/${encodeURIComponent(id)}/end`, { method: "POST" }),
  /** End every session of a member, on every device. */
  signOutEverywhere: (email: string) =>
    apiCall<{ ended: number; firebase_revoked: boolean }>(
      `/api/admin/members/${encodeURIComponent(email)}/sign-out`,
      { method: "POST" },
    ),
  tracked: () => apiCall<{ profiles: TrackedProfile[] }>("/api/admin/tracked"),
  /** Start tracking a GitHub user. The access code comes back once, here only. */
  addTracked: (login: string) =>
    apiCall<{ profile: TrackedProfile; code: string }>("/api/admin/tracked", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ login }),
    }),
  /** A new access code; with `link`, a new link too. The old ones stop working. */
  rotateTracked: (id: string, link: boolean) =>
    apiCall<{ profile: TrackedProfile; code: string }>(`/api/admin/tracked/${id}/code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ link }),
    }),
  syncTracked: (id: string) => apiCall<{ profile: TrackedProfile }>(`/api/admin/tracked/${id}/sync`, { method: "POST" }),
  removeTracked: (id: string) => apiCall<{ ok: boolean }>(`/api/admin/tracked/${id}`, { method: "DELETE" }),
};

/** A GitHub user whose public data an admin tracks and shares (backend/app/tracked.py). */
export interface TrackedProfile {
  id: string;
  login: string;
  name: string;
  avatar_url: string;
  added_at: string | null;
  share_token: string;
  /** They connected GitHub themselves: their own syncs take over, the link closes. */
  claimed: boolean;
  claimed_at: string | null;
  /** Syncs follow visits: none until opened, daily, weekly when quiet, then paused. */
  status: "claimed" | "not_opened" | "expired" | "active" | "idle" | "paused";
  opened_at: string | null;
  /** While not opened: when the link stops working. */
  link_expires_at: string | null;
  last_sync_at: string | null;
  next_sync_at: string | null;
  job: SyncJob | null;
  views: number;
  last_viewed_at: string | null;
  locked_until: string | null;
}

// ── Admin console ───────────────────────────────────────────────────────────

export type SessionFilter = "active" | "signed_in";

/** One sign-in on one device (every token refreshed from it shares it). */
export interface Session {
  id: string;
  email: string;
  signed_in_at: string | null;
  last_seen_at: string | null;
  /** Time spent on this device in this sign-in (counted in 2-minute blocks). */
  active_minutes: number;
  ip: string;
  user_agent: string;
  browser: string;
  os: string;
  mobile: boolean;
  /** Used in the last 5 minutes and not ended. */
  active: boolean;
  ended_at: string | null;
  /** "self" (signed out), "admin:<email>", "password" (an admin set a new one) or "replaced". */
  ended_by: string | null;
  /** The admin's own session, on this device. */
  current: boolean;
  /** A visit to a tracked profile's shared page ("@login"): nobody signed in, nothing to end. */
  shared?: boolean;
}

export interface AdminOverview {
  /** Errors nobody has marked fixed */
  open_problems: number;
  people: {
    members: number;
    signed_up: number;
    admins: number;
    github_connected: number;
    needs_reconnect: number;
  };
  plans: {
    free: number;
    /** On a paid plan (either tier) through a subscription / an admin's grant / being an admin */
    pro_paid: number;
    pro_granted: number;
    pro_other: number;
    by_tier: Record<Plan, number>;
  };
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
    status: "queued" | "running" | "done" | "failed" | "never";
    error: string | null;
    finished_at: string | null;
  }[];
}

export interface PersonUsage {
  email: string;
  admin: boolean;
  /** Visitors of a tracked profile's shared page, as one row ("@login"). */
  shared?: boolean;
  /** Used GitPulse in the last 5 minutes. */
  online: boolean;
  last_seen_at: string | null;
  /** Devices still signed in. */
  devices: number;
  last_device: string | null;
  /** Sign-ins in the period. */
  sessions: number;
  minutes: number;
  active_days: number;
  joined_at: string | null;
}

export interface AdminInsights {
  /** Days in the period; with all_time, from the first recorded day to today. */
  days: number;
  all_time?: boolean;
  include_admins: boolean;
  include_shared?: boolean;
  totals: {
    online_now: number;
    open_devices: number;
    /** Sign-ins in the period, admins included; the split is always given. */
    sessions: number;
    sessions_admins: number;
    sessions_members: number;
    /** Shared-page visits (only with include_shared). */
    sessions_shared?: number;
    minutes: number;
    avg_session_minutes: number;
    /** Average minutes per person on the days they used it. */
    avg_daily_minutes: number;
    people_active: number;
    dau: number;
    wau: number;
    mau: number;
    new_accounts: number;
  };
  daily: { day: string; people: number; minutes: number; sessions: number }[];
  hours: { hour: number; minutes: number }[];
  browsers: { name: string; count: number }[];
  systems: { name: string; count: number }[];
  people: PersonUsage[];
  tracked: { name: string; count: number; about: string }[];
  tracking_since: string | null;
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
  /** "Still here": keeps online status and time spent current (see Presence). */
  ping: () => apiCall<{ ok: boolean }>("/api/auth/ping", { method: "POST" }),

  signUp: async (email: string, password: string, name: string) => {
    const cred = await createUserWithEmailAndPassword(firebaseAuth(), email.trim(), password);
    if (name.trim()) await updateProfile(cred.user, { displayName: name.trim() }).catch(() => undefined);
    if (!(await sentByUs("/api/auth/email/verification"))) await sendEmailVerification(cred.user);
    return cred.user;
  },

  /**
   * "Continue with GitHub": one GitHub window signs in (creating the account on
   * first use) and connects GitHub. The server checks the email against the ones
   * GitHub has verified and starts the first sync. If it refuses, the half-made
   * sign-in is undone.
   */
  signInWithGitHub: async () => {
    let email: string | null = null;
    const run = (async () => {
      const { user, token } = await signInWithGitHubPopup();
      email = user.email;
      try {
        await apiCall<AppUser>("/api/auth/github", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ access_token: token }),
        });
        // The server may have just marked the email verified: pick that up.
        await user.reload();
        await user.getIdToken(true);
      } catch (e) {
        await authApi.signOut();
        throw e;
      }
    })();
    githubSignIn = run;
    try {
      await run;
    } catch (e) {
      reportProblem("signin", e, email);
      throw e;
    } finally {
      if (githubSignIn === run) githubSignIn = null;
    }
  },

  /** Add an email + password sign-in to an account made with GitHub. */
  setPassword: async (password: string) => {
    const user = firebaseAuth().currentUser;
    if (!user?.email) throw new Error("Sign in first.");
    const credential = () => EmailAuthProvider.credential(user.email!, password);
    try {
      await linkWithCredential(user, credential());
    } catch (e) {
      // Signed in a while ago: Firebase wants a fresh sign-in before adding one.
      if (e instanceof FirebaseError && e.code === "auth/requires-recent-login") {
        await reauthenticateWithPopup(user, githubProvider());
        await linkWithCredential(user, credential());
      } else {
        throw e;
      }
    }
    // Firebase now calls the email unverified, though GitHub vouched for it. If this
    // fails, /verify-email tries again.
    await authApi.restoreVerified().catch(() => false);
    await user.reload();
    await user.getIdToken(true);
  },

  /** True when this account's email was verified before, and is marked so again. */
  restoreVerified: async () =>
    (await apiCall<{ verified: boolean }>("/api/auth/email/restore", { method: "POST" })).verified,

  /**
   * Sign in with an email, or a GitHub username, and the password. A username is
   * checked on the server first, which answers with the account's email only when
   * the password is right.
   */
  signIn: async (identifier: string, password: string) => {
    let email = identifier.trim();
    if (!email.includes("@")) {
      const r = await apiCall<{ email: string }>("/api/auth/username", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ login: email.replace(/^@/, ""), password }),
      });
      email = r.email;
    }
    return signInWithEmailAndPassword(firebaseAuth(), email, password).then((c) => c.user);
  },

  /** Change the password, confirming the current one first (Firebase wants a recent sign-in). */
  changePassword: async (current: string, next: string) => {
    const user = firebaseAuth().currentUser;
    if (!user?.email) throw new Error("Sign in first.");
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, current));
    await updatePassword(user, next);
  },

  /** "Later" on the set-password step: don't ask again (Settings can add one). */
  skipPassword: () => apiCall<{ ok: boolean }>("/api/auth/password/skip", { method: "POST" }),

  resendVerification: async () => {
    const user = firebaseAuth().currentUser;
    if (user && !(await sentByUs("/api/auth/email/verification"))) await sendEmailVerification(user);
  },

  /** The code from a link in our emails; each works once. */
  confirmEmail: (code: string) => applyActionCode(firebaseAuth(), code),
  /** Whose password this code resets. */
  checkResetCode: (code: string) => verifyPasswordResetCode(firebaseAuth(), code),
  resetPassword: (code: string, password: string) => confirmPasswordReset(firebaseAuth(), code, password),

  /** The answer is the same whether or not the email has an account. */
  sendPasswordReset: async (email: string) => {
    if (!(await sentByUs("/api/auth/email/reset", { email: email.trim() })))
      await sendPasswordResetEmail(firebaseAuth(), email.trim());
  },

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
