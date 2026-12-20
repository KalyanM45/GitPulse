/**
 * Shared pages (/shared/*): a tracked profile's dashboard, opened with one link,
 * /shared#t=<token>&c=<access code> (older links carry only the token and ask for
 * the code). Everything after the # stays in the browser, never in a server log.
 * Once opened, both are kept in this browser's localStorage, so the page opens
 * again without the link, and sent as headers to /shared/api/*
 * (backend/app/tracked.py).
 */

import { API_BASE } from "./base-path";
import { deviceId } from "./device";
import type { SyncJob } from "./auth";

export interface ShareInfo {
  login: string;
  name: string;
  avatar_url: string;
  tracked_since: string | null;
  last_sync_at: string | null;
  /** The sync running for it, if any: the first visit waits for the first one. */
  job?: SyncJob | null;
}

/** Read a link's #t=<token>&c=<code> (or the older #<token>). */
export function parseShareHash(hash: string): { token: string; code: string } {
  const raw = hash.replace(/^#/, "").trim();
  if (!raw.includes("=")) return { token: raw, code: "" };
  const p = new URLSearchParams(raw);
  return { token: p.get("t") ?? "", code: p.get("c") ?? "" };
}

/** The full link for a token and code, as an admin sends it. */
export function shareLink(origin: string, token: string, code: string): string {
  return `${origin}/shared#t=${encodeURIComponent(token)}&c=${encodeURIComponent(code)}`;
}

interface ShareSession {
  token: string;
  code: string;
  info: ShareInfo;
}

const KEY = "gitpulse.share";

export function shareSession(): ShareSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(KEY) ?? window.sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as ShareSession) : null;
  } catch {
    return null;
  }
}

export function clearShareSession(): void {
  try {
    window.localStorage.removeItem(KEY);
    window.sessionStorage.removeItem(KEY);
  } catch {
    // Storage blocked: nothing was kept anyway.
  }
}

export function shareHeaders(): Record<string, string> {
  const s = shareSession();
  if (!s) return {};
  const device = deviceId();
  return { "X-Share-Token": s.token, "X-Share-Code": s.code, ...(device ? { "X-Device-Id": device } : {}) };
}

/** The open shared page checks in while in use, so the admin console counts its time. */
export async function pingShare(): Promise<void> {
  await fetch(`${API_BASE}/shared/api/ping`, { headers: shareHeaders() });
}

/** Error codes that mean the link or code no longer opens the page. */
export const SHARE_CLOSED = new Set([
  "share_not_found",
  "share_code_wrong",
  "share_locked",
  "share_claimed",
  "share_expired",
]);

export class ShareError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string = "",
  ) {
    super(message);
  }
}

async function call(path: string, init: RequestInit): Promise<ShareInfo> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, init);
  } catch {
    throw new ShareError("Can't reach GitPulse. Check your connection and try again.", 0);
  }
  if (!res.ok) {
    let message = "Something went wrong. Please try again.";
    let errCode = "";
    try {
      const d = (await res.json())?.detail;
      if (typeof d === "string") message = d;
      else if (d && typeof d === "object") {
        if (typeof d.message === "string") message = d.message;
        if (typeof d.code === "string") errCode = d.code;
      }
    } catch {
      // Not JSON: keep the generic message.
    }
    throw new ShareError(message, res.status, errCode);
  }
  return (await res.json()) as ShareInfo;
}

function keep(session: ShareSession): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(session));
  } catch {
    window.sessionStorage.setItem(KEY, JSON.stringify(session));
  }
}

/** Check the link and code; kept in this browser when they open it. */
export async function openShare(token: string, code: string): Promise<ShareInfo> {
  const info = await call("/api/share/open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, code }),
  });
  keep({ token, code, info });
  return info;
}

/** The open page's info again (whose page, the running sync), without counting a view. */
export async function refreshShare(): Promise<ShareInfo> {
  const s = shareSession();
  if (!s) throw new ShareError("This shared page isn't open.", 401, "share_not_found");
  const info = await call("/api/share/status", { headers: shareHeaders() });
  keep({ ...s, info });
  return info;
}
