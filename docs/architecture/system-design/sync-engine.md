# System Design: Sync Engine

## Goal

Turn GitHub's "current state only" APIs into a **growing history**, reliably, for
every connected user.

## What a sync does

One full sync for one user (`services/sync_runner.run_full_sync`):

| Step | GitHub calls | Stored as |
|---|---|---|
| 1. Profile | `GET /user` | `meta.profile:<user>` (cached 6 h; served instantly to every page) |
| 2. Followers | `GET /users/{login}/followers` (paged) + GraphQL names | `follower_snapshots` + `follower_events` (diff) |
| 3. Following | `GET /user/following` (paged) + GraphQL names | `following_snapshots` (GitHub's order kept) |
| 4. Repositories | `GET /user/repos`, then per repo: languages, traffic views/clones, referrers, popular paths, commit activity, commit count, branches, watchers | `repo_snapshots`, `traffic_daily`, `star_snapshots` |
| 5. Contributions | GraphQL `contributionsCollection` per year since the account was created, and contributions by repository for the last 12 months | `contributions`, `contribution_repos` |

Repositories are fetched 8 at a time in parallel. Then three **optional** steps
run; if one fails, the sync still succeeds with everything else (a revoked token
still fails it):

| Optional step | GitHub calls | Stored as |
|---|---|---|
| Issues and PRs (`repo_health_service`) | GraphQL, 8 repositories per request: open issues and PRs, releases, license | Figures on `repo_snapshots`; `attention_items` (replaced per repository checked) |
| Star history backfill (`star_service`) | Stars per day, once per repository that hasn't been backfilled: from stargazer dates up to 500 stars, from GitHub's daily star counts above that | `star_snapshots` marked `backfilled` |
| Stargazers (`stargazer_service`) | The star count and 50 newest stargazers of each public repository; the full list when those don't add up, and once a week | `stargazer_lists`, `star_events` |
| Profile views (`profile_views_service`) | The profile README's view counter: once a day on schedule, and on every sync someone starts | `profile_views` |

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
  never says when someone followed, so each event stores `event_at` (the check
  that noticed it) and `since_at` (the check before). The app shows the date of
  `event_at` in the person's time zone. The first sync's events are the baseline.
  If the list is rebuilt over existing history (an account connected again), each
  follower keeps the date of their last recorded follow and no event is repeated.
- **Stars:** a snapshot per repository per sync, plus the backfilled history, gives
  star growth from the first star.
- **Unstars:** the list of stargazers is compared with the last one by GitHub user
  id. If the total grew by exactly the number of new stars, nobody left and the full
  list isn't read. Someone missing must be missing from two readings before they
  count as gone, and an account GitHub no longer has is marked as such. The first
  sync is the baseline. Private repositories, and those over 20,000 stars, aren't
  compared.
- **Names change, ids don't:** each sync first asks GitHub for the account's current
  username by id. A repository whose id shows up under a new name takes its history
  along; a new repository that reuses an old name starts from nothing.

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
| "Sync" button | The same background job; the browser polls its progress | Free: not available (429 `sync_not_in_plan`); Pro: 3 per day, reset at 00:00 IST (429 `sync_limit` after); Pro Max: any time. A press made while a sync runs isn't counted |
| Every 5 minutes | EventBridge → worker `sync_all` (`app/schedule.py`): stops stalled jobs, starts the full syncs whose set time has come, then runs the followers & following checks that are due | See "Each account's set times" below. Locally: the in-process scheduler (`ENABLE_SCHEDULER`) |

### Each account's set times

Every account has two cycles, each with a fixed place:

| Plan | Followers & following check | Full sync (repositories and everything else) |
|---|---|---|
| Free | every 24 hours (288 places) | every 48 hours (576 places) |
| Pro | every 12 hours (144) | every 24 hours (288) |
| Pro Max | every 3 hours (36) | every 24 hours (288) |

Followers and following are always checked together, so the two lists never
disagree. Repository stats from GitHub (traffic, clones) are daily, so a full sync
more than once a day would add nothing; the follower check takes seconds, so it
runs more often.

Cycles are counted from 00:00 IST, 1 January 2026, in 5-minute places. A new
account takes the least-used place in each cycle, earliest first, so the first Free
account syncs at 00:00 IST every other day, the next at 00:05, and so on; when all
places are taken, accounts share them. Changing plan moves the account to the new
cycles.

The dispatcher, every 5 minutes:
- reads only the accounts due now (`next_at` is indexed);
- starts them Pro Max first, then Pro, then Free, with at most `SYNC_MAX_RUNNING`
  (default 40) running at once; the rest wait for the next run;
- claims each one with a conditional update on `next_at`, so two runs can't start
  the same account;
- sets the next time to the next place after now, so a late start never shifts the
  schedule and missed places aren't replayed;
- skips the run if a sync finished in the 30 minutes before the place;
- retries a failed scheduled sync once, 30 minutes later (not when the token was
  revoked).

A sync may take longer than 5 minutes: places only decide when a sync starts. An
account that has never synced, or whose data is older than its plan's interval,
is due at once. Plans and members are checked against the schedule every hour.

### The line

The cap holds for syncs people start too (connecting GitHub, "Sync now"). One
asked for while every slot is taken is stored as `queued` and waits in line,
first come first served; it starts the moment a running sync finishes, and the
dispatcher starts the line before any scheduled sync. Only one sync per account
runs or waits at a time, so pressing Sync again keeps the place. The app shows
the place in line and an expected start: each running sync is assumed to end
after the typical sync time (the median of the last 50 that finished), and the
line moves one place per freed slot. Time in line doesn't count toward the
run's duration in the activity log.

Followers & following checks (`check_audiences`, same run): due accounts are taken
Pro Max first and claimed by moving `a_next_at` to the next place in their cycle.
A check is skipped while a full sync of the account runs or when any sync finished
in the 30 minutes before its place, and isn't started when less than a minute of
the run is left (it stays due for the next run). A failed check isn't retried; the
next one comes at its next place.

Every run (scheduled, retry, Sync now, first sync after connecting, followers & following check)
is written to `sync_runs` and shown in the sync history on **Settings → Data syncs**, kept 90 days.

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
sync writes; the followers & following check moves `last_sync_at` only.
