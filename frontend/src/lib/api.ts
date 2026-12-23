import type {
  PulseGenerate,
  PulseRecap,
  Ranks,
  Attention,
  ContributionsByRepo,
  ContributionsSummary,
  ContributionYear,
  FollowerEvent,
  NotableBy,
  NotableFollowers,
  FollowerStats,
  GitHubUser,
  InsightRange,
  Insights,
  Paginated,
  Profile,
  Relationship,
  RepeatFollower,
  Repo,
  RepoAnalytics,
  ReposOverview,
  StarPoint,
  Stargazers,
  UnstarredPage,
  SyncResult,
  SyncStatus,
  TrafficDay,
} from "./types";
import { authFetch, githubApi, type SyncJob } from "./auth";
import { API_BASE, appPathname, BASE_PATH } from "./base-path";
import { clearShareSession, SHARE_CLOSED, shareHeaders, shareSession } from "./share";

export const API = `${API_BASE}/api`;

/**
 * The demo (/demo/*) renders the very same dashboard pages, but reads the demo
 * account's data from /demo/api/* (read-only, see backend/app/demo.py). Decided
 * per call from the current URL, so the same hooks and pages serve both.
 */
export function isDemo(): boolean {
  return appPathname().startsWith("/demo");
}

/** A shared tracked profile (/shared/*): /shared/api/*, with the link's token and code. */
function isShared(): boolean {
  return appPathname().startsWith("/shared");
}

function apiRoot(): string {
  if (isShared()) return `${API_BASE}/shared/api`;
  return isDemo() ? `${API_BASE}/demo/api` : API;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string = "",
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  if (isShared()) {
    const res = await fetch(`${apiRoot()}${path}`, { signal, headers: shareHeaders() });
    if (!res.ok) {
      const err = await apiError(res);
      // The link was changed, the code rotated, or they connected GitHub: back
      // to the code page, which says which.
      if (SHARE_CLOSED.has(err.code)) {
        const token = shareSession()?.token ?? "";
        clearShareSession();
        window.location.assign(`${BASE_PATH}/shared#${token}`);
      }
      throw err;
    }
    return res.json() as Promise<T>;
  }
  const res = await authFetch(`${apiRoot()}${path}`, { signal });
  if (!res.ok) throw await apiError(res);
  return res.json() as Promise<T>;
}

/** The server's own reason when it gave one ({"detail": "..."} from FastAPI). */
async function apiError(res: Response): Promise<ApiError> {
  let message = res.status === 404 ? "Not found" : `Request failed (${res.status})`;
  let code = "";
  try {
    const body = await res.json();
    const d = body?.detail;
    if (typeof d === "string" && d) message = d;
    else if (d && typeof d === "object") {
      if (typeof d.message === "string") message = d.message;
      if (typeof d.code === "string") code = d.code;
    }
  } catch {
    // Not JSON (a gateway page, say): keep the generic message.
  }
  return new ApiError(message, res.status, code);
}

function query(params: Record<string, string | number | undefined>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : "";
}

export interface ListArgs {
  page?: number;
  per_page?: number;
  search?: string;
}

/** Fields the backend will sort repositories on. Anything else falls back to stars. */
export type RepoSort =
  | "name"
  | "stars"
  | "pushed_at"
  | "watchers"
  | "commits_total"
  | "branches"
  | "views_all_time";
export type SortOrder = "asc" | "desc";
export type Visibility = "all" | "public" | "private";

export interface RepoListArgs extends ListArgs {
  sort?: RepoSort;
  order?: SortOrder;
  visibility?: Visibility;
}

export const api = {
  profile: (signal?: AbortSignal) => get<Profile>("/profile", signal),

  followers: ({ page = 1, per_page = 24, search }: ListArgs, signal?: AbortSignal) =>
    get<Paginated<GitHubUser>>(`/followers${query({ page, per_page, search })}`, signal),

  following: ({ page = 1, per_page = 24, search }: ListArgs, signal?: AbortSignal) =>
    get<Paginated<GitHubUser>>(`/following${query({ page, per_page, search })}`, signal),

  unfollowed: ({ page = 1, per_page = 24, search }: ListArgs, signal?: AbortSignal) =>
    get<Paginated<FollowerEvent>>(
      `/followers/unfollowed${query({ page, per_page, search })}`,
      signal,
    ),

  relationship: (kind: Relationship, { page = 1, per_page = 24, search }: ListArgs, signal?: AbortSignal) =>
    get<Paginated<GitHubUser>>(
      `/followers/relationships/${kind}${query({ page, per_page, search })}`,
      signal,
    ),

  repeat: ({ page = 1, per_page = 24, search }: ListArgs, signal?: AbortSignal) =>
    get<Paginated<RepeatFollower>>(`/followers/repeat${query({ page, per_page, search })}`, signal),

  followerStats: (signal?: AbortSignal) => get<FollowerStats>("/followers/stats", signal),
  notableFollowers: (by: NotableBy, signal?: AbortSignal) =>
    get<NotableFollowers>(`/followers/notable?limit=8&by=${by}`, signal),

  followerHistory: (login: string, signal?: AbortSignal) =>
    get<FollowerEvent[]>(`/followers/${encodeURIComponent(login)}/history`, signal),

  reposOverview: (signal?: AbortSignal) => get<ReposOverview>("/repos/overview", signal),

  repos: (
    {
      page = 1,
      per_page = 30,
      search,
      sort = "pushed_at",
      order = "desc",
      visibility = "all",
    }: RepoListArgs,
    signal?: AbortSignal,
  ) =>
    get<Paginated<Repo>>(
      `/repos${query({ page, per_page, search, sort, order, visibility })}`,
      signal,
    ),

  attention: (signal?: AbortSignal) => get<Attention>("/repos/attention", signal),

  repoTraffic: (name: string, signal?: AbortSignal) =>
    get<TrafficDay[]>(`/repos/${encodeURIComponent(name)}/traffic`, signal),

  repo: (name: string, signal?: AbortSignal) =>
    get<Repo>(`/repos/${encodeURIComponent(name)}`, signal),

  repoAnalytics: (name: string, days: InsightRange, signal?: AbortSignal) =>
    get<RepoAnalytics>(`/repos/${encodeURIComponent(name)}/analytics?days=${days}`, signal),

  stargazers: (name: string, signal?: AbortSignal) =>
    get<Stargazers>(`/repos/${encodeURIComponent(name)}/stargazers`, signal),

  unstarred: (args: { page: number; per_page: number; repo?: string }, signal?: AbortSignal) =>
    get<UnstarredPage>(`/repos/unstarred${query(args)}`, signal),

  starHistory: (name: string, signal?: AbortSignal) =>
    get<StarPoint[]>(`/repos/${encodeURIComponent(name)}/star-history`, signal),

  contributions: (withLatest = false, signal?: AbortSignal) =>
    get<ContributionsSummary>(
      `/contributions${withLatest ? "?with_latest=true" : ""}`,
      signal,
    ),

  contributionYear: (year: number, signal?: AbortSignal) =>
    get<ContributionYear>(`/contributions/${year}`, signal),

  contributionsByRepo: (signal?: AbortSignal) =>
    get<ContributionsByRepo>("/contributions/repositories", signal),

  insights: (days: InsightRange, signal?: AbortSignal) =>
    get<Insights>(`/insights?days=${days}`, signal),

  ranks: (signal?: AbortSignal) => get<Ranks>("/ranks", signal),

  pulse: (year: number | undefined, signal?: AbortSignal) =>
    get<PulseRecap>(`/pulse${query({ year })}`, signal),

  /** Where the year's Generate stands, and the years there are. Reads no recap. */
  pulseGenerateStatus: (year: number | undefined, signal?: AbortSignal) =>
    get<PulseGenerate>(`/pulse/generate${query({ year })}`, signal),

  /**
   * Generate: gather the figures only GitHub search gives (ranks, commit hours,
   * busiest repository) and wait for them. A minute at most; nothing to gather
   * when done in the last day. The demo and shared pages are read-only: they use
   * what is stored.
   */
  pulseGenerate: async (year: number): Promise<PulseGenerate> => {
    if (isDemo() || isShared()) return get<PulseGenerate>(`/pulse/generate${query({ year })}`);
    const res = await authFetch(`${apiRoot()}/pulse/generate${query({ year })}`, { method: "POST" });
    if (!res.ok) throw await apiError(res);
    let st = (await res.json()) as PulseGenerate;
    const started = Date.now();
    while (st.status === "running") {
      if (Date.now() - started > 6 * 60_000) throw new ApiError("Gathering your year is taking unusually long.", 504);
      await new Promise((r) => setTimeout(r, 2500));
      st = await get<PulseGenerate>(`/pulse/generate${query({ year })}`);
    }
    if (st.status === "failed") throw new ApiError(st.error || "Couldn't gather your year.", 502);
    return st;
  },

  syncStatus: (signal?: AbortSignal) => get<SyncStatus>("/sync-status", signal),

  /**
   * "Sync now": start a background sync job and wait for it. The sync runs in
   * the worker (minutes, for a large account), so it is never held open in one
   * request; this polls the job until it ends.
   */
  sync: async (): Promise<SyncResult> => {
    if (isDemo() || isShared()) throw new ApiError("This page is read-only.", 403);
    let job: SyncJob;
    try {
      job = await githubApi.startSync();
    } catch (e) {
      const err = e as { message?: string; status?: number; code?: string };
      // Already running (another tab, or the scheduler): just wait for that one.
      if (err.status === 409 && err.code === "sync_running") job = { status: "running" };
      else throw new ApiError(err.message || "Sync failed", err.status ?? 0, err.code);
    }
    // Waiting in line has no time limit; the clock starts once the sync does.
    let started = Date.now();
    while (job.status === "running" || job.status === "queued") {
      if (job.status === "queued") started = Date.now();
      else if (Date.now() - started > 20 * 60_000) throw new ApiError("The sync is taking unusually long.", 504);
      await new Promise((r) => setTimeout(r, job.status === "queued" ? 5000 : 2000));
      job = await githubApi.syncStatus();
    }
    if (job.status === "failed") {
      throw new ApiError(
        job.error || "Sync failed. Please try again.",
        job.error_code === "github_reconnect_required" ? 409 : 500,
        job.error_code ?? undefined,
      );
    }
    if (!job.result) throw new ApiError("Sync finished without a result.", 500);
    return job.result;
  },
};
