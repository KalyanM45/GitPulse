# System Design: Sync Engine

## Goal

Turn GitHub's "current state only" APIs into a **growing history**, reliably, for
every connected user.

## What a sync does

One full sync for one user (`services/sync_runner.run_full_sync`):

| Step | GitHub calls | Stored as |
|---|---|---|
| 1. Profile | `GET /user` | `meta.profile:<user>` (cached 6 h; served instantly to every page) |
| 2. Followers | `GET /users/{login}/followers` (paged) + GraphQL names | `follower_snapshots` + `follower_events` (diff, with a time window) |
| 3. Following | `GET /user/following` (paged) + GraphQL names | `following_snapshots` (GitHub's order kept) |
| 4. Repositories | `GET /user/repos`, then per repo: languages, traffic views/clones, referrers, popular paths, commit activity, commit count, branches, watchers | `repo_snapshots`, `traffic_daily`, `star_snapshots` |
| 5. Contributions | GraphQL `contributionsCollection` per year since the account was created, and contributions by repository for the last 12 months | `contributions`, `contribution_repos` |

Repositories are fetched 8 at a time in parallel. Then three **optional** steps
run; if one fails, the sync still succeeds with everything else (a revoked token
still fails it):

| Optional step | GitHub calls | Stored as |
|---|---|---|
| Issues and PRs (`repo_health_service`) | GraphQL, 8 repositories per request: open issues and PRs, releases, license | Figures on `repo_snapshots`; `attention_items` (replaced per repository checked) |
| Star history backfill (`star_service`) | Stargazer dates, once per repository that hasn't been backfilled | `star_snapshots` marked `backfilled` |
| Profile views (`profile_views_service`) | The profile README's view counter, at most once a day | `profile_views` |

Finally `meta.sync:<user>` is stamped. Open browser tabs poll that timestamp and
refresh when it moves.

## Turning snapshots into history

```mermaid
flowchart LR
    G[GitHub: last 14 days of traffic] --> U{upsert by<br/>owner, repo, date}
    U --> T[(traffic_daily<br/>grows forever)]
    T --> S[lifetime totals = sum of stored days]
```

- **Traffic:** each day is upserted on `(owner, repo, date)`. Re-syncing the same
  window corrects a day instead of adding it twice; days that drop out of
  GitHub's window stay stored.
- **Followers:** the current list is diffed against the stored one by **GitHub
  user id**. Joins become `followed` events and departures become `unfollowed`
  events. A changed login is recorded as a rename, never as an unfollow. GitHub
  never says when someone followed, so each event stores `since_at` (the previous
  sync) and `event_at` (this one): the change happened in between. The first
  sync's events are the baseline.
- **Stars:** a snapshot per repository per sync, plus the backfilled history from
  stargazer dates, gives star growth from the first star.

## Reliability rules

| Situation | Behaviour |
|---|---|
| A per-repo call fails or GitHub is still computing stats (`202`) | Keep the previous value; it fills in next time. Never write a misleading `0`. |
| Traffic denied (`403`, missing scope) | Counted and logged with the fix; other data still syncs |
| GitHub suddenly returns **zero** followers while many are stored | Abort the follower step to protect the stored data |
| Token revoked (`401`) | Job fails with "Reconnect your GitHub account" |
| Rate limit (`403` on the user call) | Job fails with a retry-later message |
| One user fails during the scheduled run | Logged and skipped; the others continue |

## When syncs run

| Trigger | Mechanism | Notes |
|---|---|---|
| Right after connecting GitHub | A background job (`sync_jobs` tracks progress): the API invokes the sync-worker Lambda asynchronously, or starts a thread when run locally | One job per account at a time, enforced atomically; a job with no progress for 10 minutes is stopped (`sync_stalled`) |
| "Sync" button | The same background job; the browser polls its progress | Free: not available (429 `sync_not_in_plan`); Pro: 3 per UTC day (429 `sync_limit` after); Pro Max: any time. A press made while a sync runs isn't counted |
| Every 2 hours, on the hour UTC | EventBridge → worker `sync_all`: stops stalled jobs, then starts a job for each account whose last *full* sync finished before its plan's latest slot | Pro Max every 2h; Pro 00:00 and 12:00 UTC; Free 00:00 UTC on even dates (30th → 2nd after a 31-day month) |
| Hourly | EventBridge → worker `sync_followers`: followers only, for accounts with a Pro or Pro Max user, within the run's time budget | Locally: the in-process scheduler (`ENABLE_SCHEDULER`) |

Every finished sync writes `SyncSucceeded` / `SyncFailed` / `SyncReconnectNeeded`
and `SyncDurationSeconds` to CloudWatch (namespace `GitPulse`).

## Cost and scale

A sync is mostly **waiting on GitHub** (about nine calls per repository), so its
cost is time, not CPU. The repositories' calls therefore run **8 repositories at a
time** on threads (`repo_service._fetch_all_parallel`); results are stored in order
as they come back, so progress still counts up 1, 2, 3... Each thread runs in a copy
of the sync's context, which carries the account (its GitHub token) and the progress
heartbeat. Measured on a real account with 85 repositories: about 7 minutes one at a
time, under a minute in parallel; 200 repositories take ~3 minutes, well inside the
worker's 15-minute limit.

Planned improvements for larger user counts:

1. ~~Queue per user with parallel workers~~: done, one worker invocation per user.
2. **Skip unchanged repositories**: only fetch details for repos pushed since the
   last sync; fetch traffic once a day.
3. **Several syncs per worker at once**, since they're I/O-bound.
4. **Star snapshots only on change**, to slow storage growth.

## Stalled syncs

A job counts as alive while it makes progress, not for a fixed time: every step and
every GitHub request stamps `sync_jobs.progress_at` (written at most every 20 s). A
running job with no progress for 10 minutes (its process stopped, it hit Lambda's
15-minute limit, GitHub stopped answering) is marked `failed` with
`error_code: "sync_stalled"`, and the account can sync again. A long sync of a large
account is never cut off while it keeps moving. Stalled jobs are caught whenever a
job's status is read (every open tab polls it) and at the start of each scheduled run.
A run that was stopped and later wakes up can't overwrite a newer job.

## Seeing a sync in the app

`GET /api/sync-status` returns the account's job alongside `last_sync_at`. Open tabs
poll it every minute, every 4 seconds while a job runs. While one runs (whoever
started it, the schedule included), the top bar shows a thin animated line and a
progress panel: the step (of five) and, during the repositories step, how many of
how many and the repository being fetched (`job.detail`: `done`, `total`, `item`).
Pop-ups say when it starts, finishes or fails.

Commit totals on the overview leave out forks: a fork carries the history of the
repository it was copied from, so its commits are mostly other people's.

The scheduler decides what is due from `last_full_sync_at`, which only a complete
sync writes; the hourly follower sync moves `last_sync_at` only.
