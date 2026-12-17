/**
 * Shared pages (/shared/*): a tracked profile's dashboard, opened with a link
 * (its token, after the #) and an access code sent separately. Both are kept in
 * this tab's sessionStorage only and sent as headers to /shared/api/*
 * (backend/app/tracked.py); closing the tab forgets them.
 */

import { API_BASE } from "./base-path";

export interface ShareInfo {
  login: string;
  name: string;
  avatar_url: string;
  tracked_since: string | null;
  last_sync_at: string | null;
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
    const raw = window.sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as ShareSession) : null;
  } catch {
    return null;
  }
}

export function clearShareSession(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // Storage blocked: nothing was kept anyway.
  }
}

export function shareHeaders(): Record<string, string> {
  const s = shareSession();
  return s ? { "X-Share-Token": s.token, "X-Share-Code": s.code } : {};
}

/** Error codes that mean the link or code no longer opens the page. */
export const SHARE_CLOSED = new Set(["share_not_found", "share_code_wrong", "share_locked", "share_claimed"]);

export class ShareError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string = "",
  ) {
    super(message);
  }
}

/** Check the link and code; kept for this tab when they open it. */
export async function openShare(token: string, code: string): Promise<ShareInfo> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/share/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, code }),
    });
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
  const info = (await res.json()) as ShareInfo;
  window.sessionStorage.setItem(KEY, JSON.stringify({ token, code, info } satisfies ShareSession));
  return info;
}
