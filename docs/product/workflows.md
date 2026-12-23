# Workflows

Every journey through GitPulse, step by step: what the person sees and what the
system does underneath. Components are described in the [HLD](../architecture/high-level-design.md); endpoints
and schemas in the [LLD](../architecture/low-level-design.md).

| # | Workflow | Who |
|---|---|---|
| 1 | [Visitor views the demo](#1-visitor-views-the-demo) | Anyone |
| 2 | [Signing up](#2-signing-up) | Anyone |
| 3 | [Managing members](#3-managing-members) | Admin |
| 4 | [First sign-in and connecting GitHub](#4-first-sign-in-and-connecting-github) | New member |
| 5 | [Using the dashboard](#5-using-the-dashboard) | Member |
| 6 | [Scheduled sync](#6-scheduled-sync) | System |
| 7 | [Sessions and signing out](#7-sessions-and-signing-out) | Everyone, Admin |
| 8 | [Forgot password](#8-forgot-password) | Any account |
| 9 | [Where each person lands](#9-where-each-person-lands) | Everyone |

---

## 1. Visitor views the demo

**Goal:** let anyone explore a real GitPulse dashboard before signing up.

```mermaid
sequenceDiagram
    actor V as Visitor
    participant W as Web app
    participant A as API
    V->>W: Click "View demo"
    W->>A: GET /demo/api/... (no sign-in needed)
    A->>A: GET only? Scope to the demo account, hide private repos
    A-->>W: Owner's dashboard data
    W-->>V: Read-only dashboard + banner "Get your own dashboard"
```

- Open to **anyone**: no account or sign-in needed.
- Read-only: no Sync button, and any non-GET request is refused by the API.
- Private repositories of the demo account are filtered out on the server.

## 2. Signing up

**Goal:** anyone who wants a dashboard gets one, with no approval step.

1. **Get started** on the landing page (or **Get your own dashboard** on the demo
   banner) opens **Create your account** (`/signup`).
2. Firebase sends a verification link; `/verify-email` waits for it.
3. With a verified email the API lets them in (`require_user`), and they land on
   `/connect`.

- Sign-up is open: there is no approval step.
- In admins-only mode (`ACCESS_MODE=admins`) only admins get in; everyone else sees
  an "Admins only" screen with a link to the live app (403 `admins_only`).
- Every case, step by step: [scenarios.md](scenarios.md).

## 3. Managing members

**Goal:** see who uses GitPulse and adjust plans or passwords.

1. The admin signs in to the admin console and opens **Members** (`/admin/members`).
2. **Members**: everyone with an account, plus admins and anyone given a plan
   before signing up (admins first), with their GitHub account, plan and when they
   were last seen; searchable by email, name or GitHub login.
3. An admin can give Pro or Pro Max (also to an email that hasn't signed up yet:
   they have it from their first sign-in), take it back, or set a member's
   password, which also ends their sessions.
4. No restart is needed: plans are read on every request.

## 4. First sign-in and connecting GitHub

**Goal:** go from a fresh account to a populated dashboard.

```mermaid
sequenceDiagram
    actor U as New member
    participant W as Web app
    participant F as Firebase
    participant G as GitHub
    participant A as API
    U->>W: Sign up / sign in (verified email)
    W->>A: GET /api/auth/me
    A-->>W: Signed in, GitHub not connected
    W->>W: → /connect
    U->>W: "Connect GitHub"
    W->>F: OAuth popup (scopes: repo, read:user)
    F->>G: Authorize GitPulse
    G-->>F: Access token
    F-->>W: Token
    W->>A: POST /api/github/connect {token}
    A->>G: GET /user (check the token and its scopes)
    A->>A: Encrypt and store, start a background sync
    loop every 3 s
        W->>A: GET /api/github/sync
        A-->>W: step: profile → followers → following → repos → contributions
    end
    A-->>W: status: done
    W-->>U: Dashboard with their own data
```

- `repo` is requested because GitHub only shares traffic with that scope.
  GitPulse never writes to GitHub.
- A GitHub account can be connected to only one GitPulse account.
- The first sync takes from under a minute to around 10 minutes, depending on
  the number of repositories. The page shows each step as it happens.

## 5. Using the dashboard

- **Overview** (one range for the whole page: 7, 30 or 90 days, or All time, the default):
  - **Headline figures:** followers, stars, repository views, profile views and
    contributions, each with its change over the range, plus highlights.
  - **Trends:** traffic, audience, stars and trending repositories over the range.
  - **Repositories:** top repositories, languages by repository count, where
    visitors come from and popular pages.
  - **Contributions:** heatmap by year, rhythm (streaks, best day, weekdays), and
    where your work went over the last 12 months, organisation repositories included.
  - **Needs attention:** open issues and PRs, typical time to close an issue or
    merge a PR, the items waiting on your reply (longest wait first), and an upkeep
    checklist (untouched for a year; no description; public without a license or topics).
- **Audience:** summary cards that double as shortcuts. Tabs: Followers,
  Following, Not following back, Fans (follow you, you don't follow back), Back and
  forth (followed and unfollowed more than once), Lost. Each follow or unfollow
  shows the date it was noticed, and each person's full history is one click away.
- **Repositories:** sortable table. Open a repository for daily traffic, referrers,
  popular files, issues, PRs, releases, license and its star history from the first star.
- **Profile views:** read from the view counter in your profile README, if you use
  one (komarev); otherwise the card explains how to add one.
- **Sync:** refreshes everything now, as a background job whose progress the top
  bar follows (Free: 5 a week, from Monday 00:00 IST; Pro: 3 a day; Pro Max: any time). Open
  tabs notice syncs that ran elsewhere by polling `/api/sync-status` and refresh themselves.

Data shown on load comes from the browser's saved cache, so it appears instantly,
and is refreshed in the background. If a section can't load, it says why and
offers **Retry**; if a refresh fails, the older data stays with a note saying how
old it is. A tab left open across a new release reloads itself onto the new version.

## 6. Scheduled sync

**Goal:** keep everyone's history growing without anyone being online.

```mermaid
sequenceDiagram
    participant S as EventBridge
    participant W as Sync worker (Lambda)
    participant D as MongoDB
    participant G as GitHub
    S->>W: sync_all, every 5 minutes
    W->>D: Ensure indexes
    W->>D: Accounts whose set time has come (next_at <= now)
    loop each due account, Pro Max then Pro then Free, up to SYNC_MAX_RUNNING at once
        W->>W: Claim it, set its next time, start a job, invoke a worker run
    end
    Note over W: Each per-user run, up to 15 minutes:
    W->>W: Decrypt their token, scope to them
    W->>G: Profile, followers, following, repos, traffic
    W->>G: Issues, PRs, releases (GraphQL, 8 repos per request)
    W->>G: Star history, once per repository
    W->>G: Newest stargazers; the full list when someone may have left
    W->>G: Contributions, and contributions by repository
    W->>G: Profile README view counter (once a day, or when someone started the sync)
    W->>D: Snapshots, events, daily traffic, star history, attention items, profile views
```

- One user's failure (revoked token, rate limit) is logged and skipped; it never
  stops the others.
- A failed GitHub call never overwrites a stored value with zero. The previous
  value is kept until the next successful sync.
- Days are upserted, so overlapping runs never double-count traffic.
- The issues/PRs step, the star backfill and profile views are optional: if they
  fail, the sync still succeeds with everything else (a revoked token still fails it).
- Between full syncs, followers & following are checked together on their own, shorter cycle (every 24, 12 or 3 hours by plan).
- **Followers are never duplicated.** Each person is stored once, keyed by their
  GitHub id, so a renamed account stays the same person. Every sync compares the
  current list with the stored one and writes a "followed" or "unfollowed" event
  only for the differences. GitHub doesn't say when someone followed, so each event
  is dated by the check that noticed it.

## 7. Sessions and signing out

**Goal:** signing out, or an admin ending a session, takes effect at once.

1. A session is one sign-in on one device, identified by the account id plus the
   sign-in time in the Firebase token. That time stays the same when the token is
   refreshed every hour, so one record covers the whole sign-in.
2. Every API request checks the record (one indexed lookup). The first request
   of a sign-in creates it. Last active, IP and browser are updated at most once
   per 2-minute block.
   - The browser sends a random device id (`X-Device-Id`, kept in localStorage).
     A new sign-in from a device that already has a session (connecting GitHub
     opens a popup, which Firebase counts as a new sign-in) ends the old session
     as `replaced`, so one browser is one session.
   - While the app is open, visible and in use, the browser calls
     `POST /api/auth/ping` once a minute. Each 2-minute block with a request adds
     2 minutes to the session and to the person's `activity` record for that day.
     "Online" means a request in the last 5 minutes.
3. **Sign out** ends the record (`POST /api/auth/signout`), then signs out of
   Firebase in the browser. A copied token is refused from then on.
4. **Admin → Sessions** shows who's online, last seen, sessions and time spent
   (with or without admins), and lists every signed-in device. **End** stops one device.
   **Sign out everywhere** ends all of a person's sessions, refuses any sign-in
   from before that moment, and asks Firebase to stop refreshing their tokens.
   Setting a member's password does the same.
5. A device whose session ended gets a 401 on its next request and lands on the
   sign-in page with "You were signed out".
6. Records unused for 90 days are deleted automatically. Ended and replaced
   sessions aren't shown anywhere; they're kept until then only so their tokens
   stay refused. Daily `activity` records are kept for 400 days.

## 8. Forgot password

1. **Forgot password?** on the sign-in page → enter the email.
2. Firebase emails a reset link. The page says the same thing whether or not the
   account exists.
3. The link opens Firebase's reset page → new password → sign in again.

## 9. Where each person lands

| Situation | Landing page | `/demo/*` | `/dashboard` |
|---|---|---|---|
| Not signed in | Get started (→ sign up), View demo, Sign in | ✅ read-only demo | → sign in, then back |
| Email not verified | | ✅ | → verify |
| Not an admin, in admins-only mode | Open my dashboard | ✅ read-only demo | "Admins only" screen with a link to the live app |
| GitHub not connected | Open my dashboard | ✅ | → `/connect` |
| First sync running | Open my dashboard | ✅ | → `/connect` progress |
| Has data | Open my dashboard | ✅ | ✅ their dashboard |
| Admin | Open my dashboard | ✅ | ✅ plus **Admin** in the sidebar (Overview, Sessions, Metrics, Members) |
