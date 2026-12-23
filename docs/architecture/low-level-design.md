# Low-Level Design

> **Scope:** code structure, request guards, the API contract, data schemas and
> the key algorithms. Read the [High-Level Design](high-level-design.md) first for the big picture.

## 1. Backend modules

```
backend/app/
├── main.py              App assembly: middleware (CORS, gzip), routers, /demo mount, /health
├── config.py            Every setting, read from environment variables
├── database.py          Shared MongoClient (a connection pool), opened at startup
├── indexes.py           Index definitions, created at startup and by the scheduler
├── tenant.py            Tenant context + ScopedCollection (per-account isolation)
├── access.py            Who gets in (open, or admins only), members list, plan grants
├── demo.py              Demo tenant resolution + read-only guard
├── account_deletion.py  Deleting an account: the 30-day wait, then erasing it
├── github_account.py    Connect/disconnect GitHub, token storage, account registry
├── cron.py              Scheduled syncs: dispatch() (full syncs) and
│                        main() for local runs
├── scheduler.py         Optional in-process scheduler (local server only)
├── lambda_handler.py    AWS Lambda entry points: api (Mangum) and worker
├── metrics.py           CloudWatch custom metrics (Embedded Metric Format log lines)
├── insights.py          Admin usage figures (Sessions tab)
├── usage.py             Admin all-time totals (Metrics tab)
├── models/follower.py   Follower snapshot and event documents
├── auth/
│   ├── firebase.py      Firebase ID-token verification (Google public keys)
│   ├── firebase_admin.py Optional admin actions: set a password, revoke refresh tokens
│   ├── sessions.py      One session per sign-in per device; activity and usage totals
│   ├── deps.py          Guards: require_session → require_identity → require_user
│   │                    → require_tenant / require_admin
│   ├── users.py         The app's user record for each Firebase account
│   └── crypto.py        Token encryption (Fernet)
├── billing/
│   ├── plans.py         Free / Pro / Pro Max: limits, the Sync-now cap, time display
│   ├── service.py       The `billing` field on users; applying gateway updates safely
│   ├── razorpay.py      Razorpay subscriptions, checkout verification, webhooks
│   └── stripe.py        Stripe Checkout, Billing Portal, webhooks
├── routes/              HTTP endpoints (thin: validate, call a service, shape the response)
│   ├── auth.py          /api/auth/*, /api/github/*
│   ├── access.py        /api/access/status, /api/admin/members*
│   ├── admin.py         /api/admin/session, overview, errors, activity, members/{email}, insights, metrics, sessions
│   ├── billing.py       /api/billing/*
│   ├── settings.py      /api/settings, /api/settings/activity
│   ├── followers.py     /api/profile, /api/sync*, /api/followers*, /api/following
│   ├── repos.py         /api/repos*
│   ├── insights.py      /api/insights
│   └── contributions.py /api/contributions*
└── services/            Business logic, all reading through tenant_db()
    ├── github_service.py         GitHub REST/GraphQL client (pooled session, Retry-After)
    ├── follower_service.py       Follower diff, events, relationships
    ├── following_service.py      Following list
    ├── repo_service.py           Repository stats, daily traffic, overview, upkeep
    ├── repo_health_service.py    Open issues/PRs, releases, license; "waiting on you"
    ├── star_service.py           Star history backfill, from the first star
    ├── stargazer_service.py      Who stars each repository, and who took a star back
    ├── repo_identity.py          Keeps a repository's history when it is renamed
    ├── contributions_service.py  Contribution calendars per year; work by repository
    ├── profile_service.py        Cached GitHub profile
    ├── profile_views_service.py  Daily profile-view readings
    ├── insights_service.py       Dashboard trends for a range
    ├── sync_state.py             "Last synced" markers (polled by the browser)
    └── sync_runner.py            Full sync orchestration + background jobs
```

**Layering rule:** routes → services → `tenant_db()` → MongoDB. Services never
receive a user id as a parameter. They read it from the tenant context, so
scoping can't be skipped by mistake.

## 2. Request guards

```mermaid
flowchart LR
    req[Request] --> ses[require_session<br/>valid token, session not ended]
    ses --> id[require_identity<br/>verified email]
    id --> usr[require_user<br/>let in? load user row]
    usr --> ten[require_tenant<br/>GitHub connected? set tenant]
    usr --> adm[require_admin<br/>email in ADMIN_EMAILS]
    req --> demo[require_demo_tenant<br/>no sign-in, GET only, tenant = demo account]
```

| Guard | Fails with |
|---|---|
| `require_session` | `401 not_authenticated` · `401 token_invalid` · `401 session_ended` · `503 auth_unavailable` |
| `require_identity` | `403 email_not_verified` |
| `require_user` | `403 admins_only` (admins-only environments) |
| `require_tenant` | `409 github_not_connected` · `409 github_reconnect_required` |
| `require_admin` | `403 not_admin` |
| `require_demo_tenant` | `403 demo_read_only` · `404 demo_unavailable` |

Errors use one shape: `{"detail": {"code": "...", "message": "..."}}`. The
frontend switches on `code` and shows `message`.

## 3. API reference

### Identity, sessions and GitHub

| Method | Path | Guard | Purpose |
|---|---|---|---|
| GET | `/api/auth/me` | user | Profile, GitHub connection, sync job, `last_synced_at`, `is_admin`, `billing` |
| POST | `/api/auth/ping` | session | Presence check-in, about once a minute while the app is in use |
| POST | `/api/auth/signout` | session | Ends this sign-in on the server; a copied token is refused from then on |
| POST | `/api/github/preview` | user | Body `{access_token}`: who the token belongs to, before linking |
| POST | `/api/github/connect` | user | Body `{access_token, confirmed}`: verified with GitHub, encrypted, stored; first sync started |
| GET | `/api/github/sync` | user | Background sync progress `{status, step, steps[], detail, error, error_code, result}` |
| POST | `/api/github/sync` | user | Start a background sync. `409 sync_running`; `429 sync_limit` once the plan's allowance is used (Free: 5 a week; Pro: 3 a day); `429 sync_not_in_plan` if a plan has none |
| POST | `/api/github/disconnect` | user | Remove the stored token; history is kept |

### Access and admin

| Method | Path | Guard | Purpose |
|---|---|---|---|
| GET | `/api/access/status` | identity | `{has_access, mode: "open" \| "admins"}` |
| GET | `/api/admin/members` | admin | Everyone with an account or a plan, with GitHub status, plan and last seen |
| PUT | `/api/admin/members/{email}/plan` | admin | Give Free, Pro or Pro Max without paying |
| PUT | `/api/admin/members/{email}/password` | admin | Set a new password and end their sessions (needs the Firebase admin key) |
| POST | `/api/admin/members/{email}/sign-out` | admin | End every session of that person |
| POST | `/api/admin/session` | admin, just signed in | Open the admin console for this sign-in (12 hours); the other admin routes need it |
| GET | `/api/admin/members/{email}` | admin | One member's connection, syncs, errors, devices and timeline |
| GET | `/api/admin/errors?days=&source=` | admin | Problems people ran into, grouped; `/{problem}` lists each time, PUT marks it fixed |
| GET | `/api/admin/activity` | admin | What admins changed |
| POST | `/api/errors` | anyone, rate-limited | The browser reports a failed sign-in, connection or page |
| GET | `/api/admin/overview` | admin | Members, connections, plans, broken connections and failed syncs |
| GET | `/api/admin/insights?days=&include_admins=` | admin | Usage for a period: online, active, sessions, minutes, devices, day by day |
| GET | `/api/admin/metrics?include_admins=` | admin | All-time totals: accounts by plan, people who used it, sessions, hours, month by month |
| GET | `/api/admin/sessions` | admin | Signed-in devices (filterable) |
| POST | `/api/admin/sessions/{sid}/end` | admin | End one session |

### Dashboard data (guard: tenant; also mounted read-only under `/demo/api/*`)

| Method | Path | Returns |
|---|---|---|
| GET | `/api/profile` | Cached GitHub profile (`?refresh=1` refetches, at most 10 an hour per account) |
| GET | `/api/sync-status` | `{last_sync_at, job}`, polled by open tabs |
| POST | `/api/sync` | Full sync inline, for local runs and scripts; limited by the caller's plan |
| GET | `/api/followers` | Current followers (paged, searchable) |
| GET | `/api/followers/stats` | Totals and relationship counts |
| GET | `/api/followers/unfollowed` | People who left and haven't come back |
| GET | `/api/followers/relationships/{kind}` | `not_following_back`, `fans` or `mutual` |
| GET | `/api/followers/repeat` | People who followed and unfollowed more than once |
| GET | `/api/followers/{login}/history` | Follow/unfollow timeline for one person |
| GET | `/api/following` | Accounts you follow, in GitHub's order |
| GET | `/api/repos` | Repositories (paged, sortable, filterable) |
| GET | `/api/repos/overview` | Totals, languages by repository, top repositories, upkeep (`hygiene`) |
| GET | `/api/repos/attention` | Open work figures and the issues and PRs waiting on you |
| GET | `/api/repos/{name}` | One repository |
| GET | `/api/repos/{name}/traffic` | Daily views and clones, all recorded history |
| GET | `/api/repos/{name}/star-history` | Stars over time, from the first star |
| GET | `/api/repos/{name}/stargazers` | Newest stargazers, how many follow the owner or star another repository, best day |
| GET | `/api/repos/unstarred?page=&per_page=&repo=` | People who took their star back, newest first |
| GET | `/api/contributions` | Per-year totals (`?with_latest=true` embeds the newest year) |
| GET | `/api/contributions/{year}` | Full calendar for one year |
| GET | `/api/contributions/repositories` | Contributions by repository over the last 12 months |
| GET | `/api/insights?days=7\|30\|90\|0` | Trends for a range (0 = all recorded): traffic, followers, stars, profile views, trending repositories, referrers, rhythm |

### Settings

| Method | Path | Guard | Purpose |
|---|---|---|---|
| GET | `/api/settings` | user | `{timezone, schedule {plan, every_hours, next_at, retry_at, place, audience {every_hours, next_at, place}}}` |
| POST | `/api/settings/deletion` | user | Set the account to be deleted in 30 days |
| DELETE | `/api/settings/deletion` | user | Keep the account |
| PUT | `/api/settings` | user | `{timezone}`: an IANA zone, or `null` for the browser's own. `422 unknown_timezone`; `429` after 30 changes an hour |
| GET | `/api/settings/activity` | user | Sync history, newest first: `?limit=30&before=<iso>&source=scheduled\|you` → `{runs[], more}` |

### Billing

| Method | Path | Guard | Purpose |
|---|---|---|---|
| GET | `/api/billing` | user | `{enabled, plan, granted, granted_plan, subscription, providers[], plans, contact, sync {next_scheduled_at, manual_per_day, manual_left_today, manual_blocked}}` |
| POST | `/api/billing/checkout` | user | `{provider, plan}` → Stripe `{url}` or Razorpay `{key_id, subscription_id}`. `404` when billing is off |
| POST | `/api/billing/change-plan` | user | Switch the live subscription's tier |
| POST | `/api/billing/razorpay/verify` | user | Razorpay Checkout's signed reply; the subscription is read back and must belong to the caller |
| POST | `/api/billing/cancel` | user | Cancel at the end of the paid period |
| POST | `/api/billing/portal` | user | Stripe Billing Portal URL |
| POST | `/api/billing/webhooks/stripe` | **signature** | `Stripe-Signature` HMAC, 5-minute tolerance |
| POST | `/api/billing/webhooks/razorpay` | **signature** | `X-Razorpay-Signature` HMAC of the raw body |

Webhooks answer `400` for a bad signature and `500` when an update couldn't be
applied, so the gateway retries.

### Other

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/demo` | Public profile of the demo account (for the demo banner) |
| GET | `/health` | Liveness. Never touches the database. |

Interactive API docs (`/docs`) are served when running locally and turned off on Lambda.

## 4. Data schemas

GitHub data is stored once per GitHub account. Per-account collections carry
`owner_id: ObjectId` (the account's data id, `users.github.data_id`), and every
index on them starts with `owner_id`.

### `users`
```
_id            ObjectId
firebase_uid   string     unique (sparse): the Firebase account
email          string     unique, lower-cased, verified by Firebase
name           string
created_at, last_seen_at  datetime
terms          { version, accepted_at }   shown when they signed up
deletion       { requested_at, delete_at, erasing_at? }   asked for in Settings
github {                  present once connected
  id           int        the GitHub account
  data_id      ObjectId   owner_id of the account's data
  login, name, avatar_url
  token_enc    string     Fernet-encrypted OAuth token
  scopes       [string]
  connected_at datetime
  token_revoked_at, token_revoked_reason   set when GitHub refuses the token
}
github_link    { id, login }   the GitHub account this login may connect, kept after disconnecting
billing {                 present once a checkout has started
  provider             "razorpay" | "stripe"
  plan                 "pro" | "pro_max"
  subscription_id, customer_id
  status               "active" | "past_due" | "canceled" | "incomplete"
  provider_status      the gateway's own status
  current_period_end   datetime
  cancel_at_period_end bool
  updated_at           datetime
}
```

A subscription grants its plan while `status` is active or past_due, or canceled
with `current_period_end` still ahead. Every update is the subscription as read
back from the gateway, and a subscription that doesn't grant a plan never replaces
one that does.

### Accounts, sessions and jobs
```
github_accounts  { _id: github id, data_id, login }          GitHub account → its data
pro_grants       { _id: email, granted, plan, granted_by, granted_at }
sessions         { _id: "<uid>:<auth_time>", uid, email, device_id, signed_in_at,
                   first_seen_at, last_seen_at, last_slot, active_slots, ip,
                   user_agent, ended_at, ended_by, expires_at }   TTL 90 days
session_cutoffs  { _id: uid, valid_after, by }               "sign out everywhere"
activity         { _id: "<uid>:<day>", uid, email, day, slots[], last_at, expires_at }
                                                             TTL 400 days
usage_totals     { _id: uid, email, sessions, minutes, active_days, first_at, last_at }
                                                             never cleared
rate_limits      { _id: "<key>|<window>", count, expires_at }   TTL
sync_jobs        { _id: account, status: "running" | "done" | "failed", step,
                   detail, started_at, progress_at, finished_at, error, error_code,
                   trigger, run_id }
sync_schedule    { _id: account, plan, offset, next_at, retry_at?,
                   a_offset, a_next_at, updated_at }   a_ = followers & following check
                                                 indexes: next_at, retry_at, (plan, offset),
                                                          a_next_at, (plan, a_offset)
sync_runs        { account, kind: "full" | "followers", trigger, started_by?, status,
                   started_at, finished_at, duration_s, repos, error, error_code,
                   expires_at }                  TTL 90 days
```

### GitHub data (per account)
```
follower_snapshots  { owner_id, github_id, login, name, avatar_url, html_url,
                      captured_at, previous_logins[], is_initial }
follower_events     { owner_id, github_id, login, name, avatar_url, html_url,
                      event_type: "followed" | "unfollowed",
                      since_at, event_at }        noticed at event_at; previous check at since_at
following_snapshots { owner_id, github_id, login, name, avatar_url, html_url,
                      position, captured_at }
repo_snapshots      { owner_id, name, full_name, description, is_private, is_fork,
                      is_archived, stars, forks, watchers, languages{}, topics[],
                      commits_total, commits_last_year, branches,
                      traffic_views_total, traffic_clones_total,             GitHub's 14 days
                      views_all_time, clones_all_time, traffic_days_recorded, accumulated
                      open_issues_only, open_prs, releases_count, license, health_synced_at,
                      referrers[], popular_paths[], pushed_at, synced_at }
traffic_daily       { owner_id, repo, date: "YYYY-MM-DD", views, views_uniques,
                      clones, clones_uniques }                 unique (owner_id, repo, date)
star_snapshots      { owner_id, repo, stars, captured_at, backfilled? }
stargazer_lists     { owner_id, repo, total, data (compressed), full_at, checked_at,
                      tracked_since, recent[], followers, star_others, best_day }
star_events         { owner_id, repo, github_id, login, starred_at, event_at,
                      since_at, account_gone, returned_at? }   someone took a star back
attention_items     { owner_id, repo, kind: "issue" | "pr", number, title, url,
                      author, created_at, waiting_since, comments, replied }
contributions       { owner_id, year, total_contributions, total_commits, total_prs,
                      total_issues, total_reviews, weeks[] }    unique (owner_id, year)
contribution_repos  { owner_id, kind: "last_year", synced_at, repos[] }   work by repository
profile_views       { owner_id, date, count, gained }           unique (owner_id, date)
meta                { _id: "sync:<id>" | "profile:<id>" | ..., ... }
```

## 5. Key algorithms

### 5.1 Tenant scoping (`tenant.py`)

```python
class ScopedCollection:
    def _f(self, filter):                       # applied to every read and write
        filter["owner_id"] = current().user_id  # current() raises if no tenant is set
        filter |= visibility_filter()           # demo only: hide private repositories
        return filter
    def aggregate(self, pipeline):              # aggregations get a leading $match
        return col.aggregate([{"$match": self._f({})}, *pipeline])
```

The tenant is stored in a `ContextVar`. `require_tenant` is an **async**
dependency, so it runs in the request's own context; sync endpoints then run in a
worker thread that inherits a copy of it. Background jobs set it explicitly with
`with use(tenant):`, and the parallel repository fetch copies it into each thread.

### 5.2 Follower diff (`follower_service.sync_followers`)

```
current = GitHub followers, keyed by immutable github_id
stored  = follower_snapshots, keyed by github_id
new     = current − stored  → insert snapshot + "followed" event
lost    = stored − current  → delete snapshot + "unfollowed" event
both    = login changed?    → update login, add the old one to previous_logins (no event)
event_at = now; since_at = the previous sync (kept, not shown); none on the first sync
guard   : GitHub returns 0 while many are stored → abort (protects against a bad response)
```

GitHub never says when someone followed, so each change is recorded at the check
that noticed it, and the UI shows that date in the person's time zone. Checks run
every 3 to 24 hours depending on the plan. The first sync's events are
the baseline: everyone already following, not new followers.

### 5.3 Traffic accumulation (`repo_service`)

GitHub returns the last 14 days of views and clones. Each day is **upserted**
into `traffic_daily` on `(owner_id, repo, date)`: overlapping syncs correct a day
instead of double-counting it, and days that leave GitHub's window stay stored.
Lifetime totals are a `$sum` over everything stored.

### 5.4 Dashboard trends (`insights_service.get_insights`)

Everything is computed from stored sync data for the chosen range, with the
previous period of the same length for comparison:

- **Traffic:** daily sums across repositories. A day counts as *recorded* only if a
  sync ran within 14 days after it; other days are `null`, drawn as a gap, never as
  zero. A % change is given only when both periods are at least 80% recorded.
- **Stars:** per repository, the last snapshot of each day, carried forward between
  syncs. Backfilled points give history from the first star.
- **Followers:** the count on each day is the current total minus the net changes
  after it.
- **Profile views:** daily gains from the counter readings; the first reading is a
  baseline.
- **Rhythm:** streaks, active days, weekday averages and the best day from the
  contribution calendar. Today with no contributions yet doesn't break a streak.
- **Sources:** referrers and popular pages from the last sync (GitHub shares 14 days).

In the demo, the visibility filter keeps private repositories out of all of it.

### 5.5 "Waiting on you" (`repo_health_service`)

For every owned, non-fork, non-archived repository, open issues and PRs are read
with GraphQL (8 repositories per request). An item waits on you when someone else
opened it, it isn't from a bot or a draft, you weren't the last to comment or
review, and it moved in the last year. Items are replaced per repository checked.
Time to close and time to merge are medians over items opened by other people.

### 5.6 Profile views (`profile_views_service`)

GitHub has no API for profile views. When the profile README shows a komarev view
counter, a scheduled sync reads it at most once a day; a sync someone starts reads it
again. Each day stores the latest count, the number of GitPulse's own reads, and the
day's gain since the previous day's last read, less those reads. No counter is ever created for someone who doesn't use one.

### 5.7 Token verification (`auth/firebase.py`)

1. Fetch the signing key for the token's `kid` from Google (cached for an hour).
2. `jwt.decode` with the algorithm **pinned** to RS256, audience = project id,
   issuer = `https://securetoken.google.com/<project id>`, 30 s leeway.
3. Require `sub`; reject an `auth_time` in the future.
4. Key server unreachable → `503`, not `401`, so nobody is signed out by a network blip.

### 5.8 Sessions (`auth/sessions.py`)

A session is `(uid, auth_time)`: one sign-in on one device, the same across hourly
token refreshes. Each request checks it with one indexed lookup. Activity is
recorded in 2-minute blocks, at most one write per session per block, into the
session, the person's `activity` for the day and their `usage_totals`. A new
sign-in from a device that already has a session (same `X-Device-Id`) replaces it.

### 5.9 Background sync job (`sync_runner.start_job`)

Starting a job is one atomic upsert on `sync_jobs` that only matches when no job is
running for the account. On Lambda the job is handed to the worker with an
asynchronous invoke (`{"task": "sync_user"}`); locally it runs in a daemon thread.
Either way it runs under `with use(tenant)`, records its `step` and `detail` as it
goes, and stores the result or an `error_code` when it ends. Every step and GitHub
request refreshes `progress_at`; a job with no progress for 10 minutes is marked
`sync_stalled`.

## 6. Frontend structure

```
src/app/
├── page.tsx                  Landing (get started, view demo)
├── error.tsx                 Page error boundary: retry, or reload onto a new build
├── global-error.tsx          Last-resort error page
├── (auth)/                   login, signup, verify-email, forgot-password
├── connect/                  Connect GitHub, confirm the link, first-sync progress
├── (app)/layout.tsx          Guard for the signed-in app
│   ├── dashboard, audience, repositories
│   ├── billing               Plans (paid plans "coming soon" while billing is off)
│   └── admin/                Overview, Sessions, Metrics, Members (admins only)
└── demo/layout.tsx           Guard for the demo + separate in-memory query cache
    └── dashboard, audience, repositories   (re-exports of the (app) pages)

src/components/
├── auth/        AuthProvider (session state machine), auth forms, presence check-in
├── access/      Get-started button, admins-only screen
├── dashboard/   KPIs, trends, charts, heatmap, Needs attention, top repositories
├── audience/    Follow history drawer
├── repos/       Repository drawer
├── admin/       Usage charts and session widgets
├── billing/     Upgrade prompt
├── shell/       AppShell, sidebar, top bar, sync progress
├── landing/, demo/, motion/
└── ui/          Buttons, cards, tables, overlays, error states (QueryGate)

src/lib/
├── firebase.ts     Firebase init + GitHub OAuth popup
├── auth.ts         authFetch (token, device id, one retry on 401), API clients
├── api.ts          Dashboard API client (switches to /demo/api on /demo pages)
├── hooks.ts        TanStack Query hooks
├── persist.ts      Saved query cache (localStorage, 24 h, cleared on sign-out)
├── stale-build.ts  Detects a tab running an old build and reloads it once
├── plans.ts        Plan names, limits and wording
└── paths.ts        useBasePath(): "" or "/demo"
```

**Auth state machine** (`AuthProvider`):
`loading → anonymous | unverified | forbidden | authenticated`. Each layout maps
these states to a redirect or a screen (see [workflows.md](../product/workflows.md)).

**Failure handling:** every dashboard section is wrapped in `QueryGate`. When its
data failed to load it shows what happened and a Retry button; when a refresh
failed over older data, the data stays with a note saying how old it is.
