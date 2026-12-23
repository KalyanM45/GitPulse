/**
 * Mirrors the FastAPI response shapes exactly. If a field isn't here,
 * the backend doesn't return it — don't invent one.
 */

export interface Paginated<T> {
  data: T[];
  total: number;
  page: number;
  per_page: number;
}

export interface Profile {
  login: string;
  name: string;
  avatar_url: string;
  html_url: string;
  bio: string | null;
  public_repos: number;
  followers: number;
  following: number;
  /** Optional on GitHub — "" when the profile doesn't set it. Skip the row, don't render a blank. */
  company: string;
  location: string;
  blog: string;
  email: string;
  twitter_username: string;
  created_at: string | null;
  public_gists: number;
}

export interface GitHubUser {
  github_id: number | null;
  login: string;
  /** Display name. Empty when the profile has none set — fall back to login. */
  name?: string;
  avatar_url: string;
  html_url: string;
  captured_at: string;
  /** The check before the one that first saw them: they followed after this. Null on the first sync. */
  since_at?: string | null;
  is_initial?: boolean;
  previous_logins?: string[];
  /** On followers rows: you follow them too. */
  you_follow?: boolean;
  /** On following rows: they follow you back. */
  follows_you?: boolean;
  /** On followers rows, read from their public profile during syncs (may be missing). */
  followers_count?: number | null;
  /** Public commits in the last 12 months. */
  commits_year?: number | null;
  company?: string | null;
  location?: string | null;
  /** Only when they made it public on their GitHub profile. */
  email?: string | null;
  following_count?: number | null;
  public_repos?: number | null;
}

/** A follower with the most followers of their own. */
export interface NotableFollower {
  github_id: number | null;
  login: string;
  name?: string;
  avatar_url: string;
  html_url: string;
  followers_count: number;
  /** Public commits in the last 12 months. */
  commits_year?: number | null;
  company?: string;
  location?: string;
  captured_at?: string | null;
}

export type NotableBy = "followers" | "commits";

export interface NotableFollowers {
  data: NotableFollower[];
  by?: NotableBy;
  /** Followers whose profile has been read so far, of total. */
  checked: number;
  total: number;
}

export type FollowerEventType = "followed" | "unfollowed";

export interface FollowerEvent {
  github_id: number | null;
  login: string;
  name?: string;
  avatar_url: string;
  html_url: string;
  event_type: FollowerEventType;
  /** The check that noticed the change. GitHub keeps no date for it. */
  event_at: string;
  /** The check before: the change happened after this. Null for older records. */
  since_at?: string | null;
  /** On lost-follower rows: you still follow them. */
  you_follow?: boolean;
}

export interface FollowerStats {
  total_followers: number;
  total_following: number;
  total_followed_events: number;
  total_unfollowed_events: number;
  /** You follow each other. */
  mutual: number;
  /** You follow them; they don't follow you. */
  not_following_back: number;
  /** They follow you; you don't follow them. */
  fans: number;
  /** People who followed and unfollowed more than once. */
  repeat: number;
  repeat_following_now: number;
}

export type Relationship = "not_following_back" | "fans" | "mutual";

/** Someone who followed and unfollowed more than once. */
export interface RepeatFollower {
  github_id: number | null;
  login: string;
  name?: string;
  avatar_url: string;
  html_url: string;
  follows: number;
  unfollows: number;
  /** Times they switched: follows + unfollows - 1. */
  changes: number;
  first_at: string;
  last_at: string;
  last_type: FollowerEventType;
  following_now: boolean;
}

export interface Repo {
  name: string;
  full_name: string;
  description: string;
  html_url: string;
  homepage: string;
  is_fork: boolean;
  is_archived: boolean;
  is_private: boolean;
  language: string;
  languages: Record<string, number>;
  topics: string[];
  stars: number;
  forks: number;
  watchers: number;
  open_issues: number;
  size: number;
  created_at: string;
  updated_at: string;
  /** Last commit push. This — not updated_at — is what "last updated" means. */
  pushed_at: string;
  /** Total commits on the default branch — what GitHub shows on the repo page. */
  commits_total: number;
  /** Last 52 weeks only. A finished repo can have hundreds of commits and 0 here. */
  commits_last_year: number;
  /** Commits per week over the last 52 weeks (days: Sunday to Saturday). Missing
   * until a sync has recorded it. */
  commit_weeks?: CommitWeek[];
  branches: number;
  /** GitHub's rolling 14-day window. */
  traffic_views_total: number;
  traffic_views_unique: number;
  traffic_clones_total: number;
  traffic_clones_unique: number;
  /** Accumulated day-by-day in our DB — keeps growing past GitHub's 14 days. */
  views_all_time: number;
  views_uniques_all_time: number;
  clones_all_time: number;
  clones_uniques_all_time: number;
  traffic_days_recorded: number;
  referrers: { referrer: string; count: number; uniques: number }[];
  popular_paths: { path: string; title: string; count: number; uniques: number }[];
  stars_since_last_sync: number;
  synced_at: string;
  /** From the health step (GraphQL). Missing until the first sync that runs it. */
  license?: string;
  open_issues_only?: number;
  open_prs?: number;
  bot_prs_open?: number;
  waiting_count?: number;
  median_issue_close_hours?: number | null;
  median_pr_merge_hours?: number | null;
  releases_count?: number;
  release_downloads?: number;
  latest_release?: { tag: string; name: string; published_at: string | null; url: string } | null;
  health_synced_at?: string;
  /** Forks with a push of their own, of the 30 most recently pushed. */
  active_forks_count?: number;
  active_forks?: { full_name: string; url: string; pushed_at: string; stars: number }[];
}

export type RepoSummary = Pick<
  Repo,
  | "name"
  | "stars"
  | "forks"
  | "language"
  | "html_url"
  | "description"
  | "is_private"
  | "watchers"
  | "commits_total"
  | "commits_last_year"
  | "branches"
  | "pushed_at"
  | "traffic_views_total"
  | "traffic_views_unique"
  | "views_all_time"
>;

export interface CommitWeek {
  /** The week's Sunday, YYYY-MM-DD. */
  week: string;
  total: number;
  days: number[];
}

/** /repos/{name}/analytics: the repository page over one range. */
export interface RepoAnalytics {
  range: Insights["range"];
  repo: Repo;
  traffic: Insights["traffic"] & { views_uniques: number; clones_uniques: number };
  stars: Insights["stars"];
  /** Lifetime star history, not only the range. */
  star_history: StarPoint[];
  /** Average views per weekday over recorded days, index 0 = Sunday. */
  weekday_views: { avg: number[]; busiest: number | null };
  /** This repository's views in the range against the account's other repositories. */
  standing: { rank: number | null; repos_viewed: number; share: number | null };
  waiting: AttentionItem[];
  last_sync: string | null;
}

export interface TrafficDay {
  repo: string;
  date: string;
  views: number;
  views_uniques: number;
  clones: number;
  clones_uniques: number;
}

export interface ReposOverview {
  total_repos: number;
  public_repos: number;
  private_repos: number;
  total_stars: number;
  total_forks: number;
  total_watchers: number;
  total_branches: number;
  total_views: number;
  total_views_unique: number;
  total_clones: number;
  total_clones_unique: number;
  /** All-time commits across every repo. */
  total_commits: number;
  /** Last 52 weeks only. */
  total_commits_year: number;
  /** How many distinct days of traffic we have on record. */
  traffic_days_recorded: number;
  top_languages: { name: string; bytes: number; count: number }[];
  /** Repositories by their main language (forks left out). */
  primary_languages: { name: string; count: number }[];
  hygiene: RepoHygiene;
  most_starred: RepoSummary[];
  most_viewed: RepoSummary[];
  synced_at: string | null;
}

export interface RepoLink {
  name: string;
  html_url: string;
}

export interface RepoHygiene {
  checked: number;
  archived: number;
  public: number;
  /** No push for a year, not archived. */
  stale: RepoLink[];
  no_description: RepoLink[];
  /** Public repositories only. */
  no_license: RepoLink[];
  no_topics: RepoLink[];
}

export interface AttentionItem {
  repo: string;
  kind: "issue" | "pr";
  number: number;
  title: string;
  url: string;
  author: string;
  created_at: string;
  waiting_since: string;
  comments: number;
  /** Someone had commented, but not you, and not since their last word. */
  replied: boolean;
}

export interface Attention {
  items: AttentionItem[];
  totals: {
    open_issues: number;
    open_prs: number;
    bot_prs_open: number;
    waiting: number;
    release_downloads: number;
    releases: number;
    median_issue_close_hours: number | null;
    median_pr_merge_hours: number | null;
    /** How many items each median rests on; null when only older per-repository medians exist. */
    issue_close_count?: number | null;
    pr_merge_count?: number | null;
    repos_checked: number;
  };
}

export interface RepoContribution {
  name: string;
  url: string;
  owner: string;
  is_private: boolean;
  own: boolean;
  commits: number;
  prs: number;
  issues: number;
  reviews: number;
  total: number;
}

export interface ContributionsByRepo {
  repos: RepoContribution[];
  total: number;
  outside_total: number;
  synced_at: string | null;
}

export interface StarPerson {
  github_id: number;
  login: string;
  avatar_url: string;
  html_url: string;
  starred_at: string;
  follows_you: boolean;
}

/** Someone who took their star back. */
export interface Unstarred extends StarPerson {
  repo: string;
  /** The sync that noticed it. GitHub keeps no date for it. */
  event_at: string;
  /** The sync before: it happened after this. */
  since_at: string | null;
  /** Their GitHub account is gone, so they didn't choose to leave. Null: not checked. */
  account_gone: boolean | null;
}

export interface UnstarredPage extends Paginated<Unstarred> {
  /** When the first list was noted; null before that. */
  tracked_since: string | null;
  /** When someone last took a star back, or tracking began if nobody has. */
  kept_since: string | null;
  /** Stars on the repositories being watched. */
  stars: number;
}

export interface Stargazers {
  tracking: "on" | "waiting" | "too_many";
  /** The demo and shared pages: figures only, no names. */
  names_hidden: boolean;
  tracked_since: string | null;
  checked_at: string | null;
  total: number;
  lost_30d: number;
  followers: number | null;
  star_others: number | null;
  best_day: { date: string; stars: number } | null;
  recent: StarPerson[];
}

export interface StarPoint {
  stars: number;
  captured_at: string;
}

export interface ContributionDay {
  contributionCount: number;
  date: string;
  weekday: number;
}

export interface ContributionWeek {
  contributionDays: ContributionDay[];
}

export interface ContributionYear {
  username: string;
  year: number;
  synced_at: string;
  total_contributions: number;
  total_commits: number;
  total_issues: number;
  total_prs: number;
  total_reviews: number;
  restricted: number;
  weeks: ContributionWeek[];
}

export type ContributionYearSummary = Omit<ContributionYear, "weeks" | "restricted" | "username">;

export interface ContributionsSummary {
  years: ContributionYearSummary[];
  total_all_time: number;
  synced_at: string | null;
  /**
   * The full document for the most recent year, when the summary was requested
   * with `with_latest`. Present so the dashboard's heatmap does not need a second,
   * strictly sequential request — see useContributions.
   */
  latest?: ContributionYear | null;
}

export interface SyncStatus {
  /** ISO timestamp of the last completed sync, from any source. null before the first. */
  last_sync_at: string | null;
  /** The account's sync job: running now (from any source, schedule included), or how
   * the last one ended. Absent in the demo and before the first sync. */
  job?: import("./auth").SyncJob | null;
}

export interface SyncResult {
  synced_at: string;
  total_followers: number;
  new_followers: number;
  lost_followers: number;
  renamed: number;
  total_following: number;
  total_repos: number;
  total_contributions: number;
}

/* ── Insights (/insights): trends over a chosen range ───────────────────────── */

/** Days covered; 0 = everything recorded. */
export type InsightRange = 7 | 30 | 90 | 0;

/** One day of traffic across all repositories. null = not recorded: no sync ran
 * within GitHub's 14-day window after it (unknown, not zero). */
export interface TrafficPoint {
  date: string;
  views: number | null;
  views_uniques: number | null;
  clones: number | null;
  clones_uniques: number | null;
}

export interface TrendingRepo {
  name: string;
  html_url: string;
  language: string | null;
  is_private: boolean;
  stars: number;
  stars_gained: number;
  views: number;
  clones: number;
  /** Views over the range for the sparkline: per day, or per range.bucket_days on long ranges. */
  spark: number[];
}

export interface NewFollower {
  login: string;
  avatar_url: string;
  html_url: string;
  event_at: string;
  since_at?: string | null;
  still_following: boolean;
}

export interface TrafficBucket {
  start: string;
  end: string;
  days: number;
  recorded_days: number;
  views: number | null;
  views_uniques: number | null;
  clones: number | null;
  clones_uniques: number | null;
}

export interface Insights {
  range: { days: InsightRange; start: string; end: string; bucket_days: number };
  traffic: {
    days: TrafficPoint[];
    /** The same days summed per range.bucket_days, newest bucket ending today.
     * Sums are null for a bucket with no recorded day. */
    buckets: TrafficBucket[];
    recorded_days: number;
    /** The first day GitPulse holds traffic for: when tracking began. */
    tracking_since?: string | null;
    views: number;
    clones: number;
    previous_views: number | null;
    previous_clones: number | null;
    /** Share change vs the previous period of the same length; null when either
     * period is too incompletely recorded to compare. */
    views_change: number | null;
    clones_change: number | null;
  };
  stars: { series: { date: string; stars: number | null }[]; gained: number; total: number | null };
  audience: {
    series: { date: string; followers: number | null }[];
    /** gained/lost are null for a stretch no sync checked: not recorded, not zero. */
    buckets: { start: string; end: string; gained: number | null; lost: number | null }[];
    bucket_days: number;
    total: number;
    gained: number;
    lost: number;
    net: number;
    previous_net: number | null;
    tracking_since: string | null;
    recent: NewFollower[];
  };
  trending: TrendingRepo[];
  rhythm: {
    current_streak: number;
    longest_streak: number;
    longest_start: string | null;
    longest_end: string | null;
    active_days: number;
    /** Calendar days in the range that have contribution data. */
    days: number;
    contributions: number;
    /** Average contributions per weekday in the range; index 0 = Sunday. */
    weekday_avg: number[];
    busiest_weekday: number | null;
    best_day: { date: string; count: number } | null;
    /** Contributions per day, week or month across the range (by its length), oldest first. */
    trend?: number[];
  };
  sources: {
    referrers: { referrer: string; count: number; uniques: number; repos: number }[];
    paths: { repo: string; path: string; title: string; count: number; uniques: number }[];
    referral_views: number;
  };
  /** Profile page views, from the profile README's komarev counter (read daily). */
  profile_views: {
    enabled: boolean;
    source: string | null;
    total: number | null;
    gained: number;
    previous_gained: number | null;
    /** views: gained that day; count: the counter after that day's read (older APIs leave it out). */
    series: { date: string; views: number | null; count?: number | null }[];
    buckets: { start: string; end: string; views: number | null }[];
    tracking_since: string | null;
  };
  last_sync: string | null;
}

/* ── Year in Pulse ─────────────────────────────────────────────────────────── */

export type PulseArchetype =
  | "marathoner"
  | "metronome"
  | "weekend_builder"
  | "collaborator"
  | "star_magnet"
  | "crowd_puller"
  | "connector"
  | "builder"
  | "spark";

/** Year in Pulse's Generate job for a year. "idle": Generate would search GitHub;
 * "done": nothing more to gather (gathered in the last day, or a finished year). */
export interface PulseGenerate {
  year: number;
  years: number[];
  status: "idle" | "running" | "done" | "failed";
  error: string | null;
  generated_at: string | null;
}

export interface PulseRecap {
  year: number;
  years: number[];
  /** Last day counted: Dec 31, or today for the current year. */
  through: string;
  complete: boolean;
  login: string;
  contributions: {
    total: number;
    commits: number;
    prs: number;
    issues: number;
    reviews: number;
    private: number;
    active_days: number;
    days: number;
    longest_streak: number;
    longest_start: string | null;
    longest_end: string | null;
    monthly: number[];
    best_month: number | null;
    weekday_avg: number[];
    busiest_weekday: number | null;
    best_day: { date: string; count: number } | null;
    calendar: { offset: number; levels: number[] };
    /** Commits by hour of the day, 0–23, in the author's own time zone. */
    hours?: number[] | null;
  } | null;
  /** The GitHub account: its number is its place in line, `newest_id` the latest account today. */
  account?: { id: number; created_at: string; newest_id: number } | null;
  /** Places on GitHub, 1 = first, counted with GitHub search (so approximate). */
  ranks?: {
    followers: {
      count: number;
      world: number;
      users: number;
      country?: { name: string; rank: number } | null;
      region?: { name: string; rank: number } | null;
    } | null;
    repo: { name: string; world: number; language?: { name: string; rank: number } | null } | null;
  } | null;
  /** What the year's commits say about how the user works. */
  habits?: {
    /** Percent of the year's contributions made on Saturdays and Sundays. */
    weekend_share: number;
    longest_break?: { days: number; from: string; to: string } | null;
    busiest_repo?: { name: string; commits: number } | null;
  } | null;
  reach: {
    views: number;
    visitors: number;
    clones: number;
    tracking_since: string;
    recorded_days: number;
    monthly: (number | null)[];
    peak_day: { date: string; views: number };
    top_repos: { name: string; views: number; clones: number; language: string | null }[];
  } | null;
  stars: {
    gained: number;
    total: number;
    top_repos: { name: string; gained: number; stars: number }[];
    by_month: (number | null)[];
  } | null;
  audience: {
    followers: number;
    gained: number;
    lost: number;
    net: number;
    tracking_since: string;
    profile_views: number | null;
    profile_views_since: string | null;
  } | null;
  repositories: { created: number; languages: { name: string; share: number }[] };
  archetype: { key: PulseArchetype; reason: string };
}

/** A place on GitHub (1 = first) within a country, state or language. */
export interface RankPlace {
  name: string;
  rank: number;
}

/** Followers, stars of the most starred repository, followers gained lately */
export type RankMetric = "followers" | "top" | "gained";

/** A place in the shared list of developers. */
export interface FigureRank {
  count: number;
  world: number;
  /** Developers ranked by it */
  of: number;
  country: RankPlace | null;
  region: RankPlace | null;
}

export interface Ranks {
  /** When the sync last gathered them (once a day), or null before the first time */
  fetched_at: string | null;
  followers: {
    count: number;
    world: number;
    users: number;
    /** From your profile's location; null without one, or one that names no country */
    country: RankPlace | null;
    /** Your state or province */
    region: RankPlace | null;
  } | null;
  /** By your most starred repository; null below min_top_stars */
  top: (FigureRank & { repo: string }) | null;
  /** By followers gained in growth_days; null without growth, or not in the shared list */
  gained: FigureRank | null;
  /** Up to three public repositories with enough stars, most starred first */
  repos: { name: string; stars: number; world: number; language: RankPlace | null; forks?: number; by_forks?: number | null }[];
  account: { id: number; created_at: string; newest_id: number } | null;
  /** One row a day, oldest first */
  history: {
    day: string;
    followers: number | null;
    world: number | null;
    users: number | null;
    country: number | null;
    region: number | null;
    repos: Record<string, number>;
  }[];
  min_repo_stars: number;
  /** What it takes to be in the shared list: followers, or stars on one repository */
  min_followers: number;
  min_top_stars: number;
  /** Days between the last two weekly updates of the list; null before the second */
  growth_days: number | null;
  /** False until the shared list has been gathered once */
  list_ready: boolean;
  /** When the shared list was last updated (once a week) */
  list_at?: string | null;
  /** The shared top 100s ready so far, your row marked; null before the first time */
  boards: Partial<
    Record<RankMetric, { world: RankBoardRow[]; country?: RankBoardRow[]; region?: RankBoardRow[] }>
  > | null;
}

export interface RankBoardRow {
  rank: number;
  login: string;
  name: string | null;
  avatar_url: string | null;
  value: number;
  /** The repository, when ranked by most starred repository */
  repo?: string | null;
  /** This row is the signed-in account */
  you?: boolean;
}
