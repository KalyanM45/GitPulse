# Workflows

Every journey through GitPulse, step by step: what the person sees and what the
system does underneath. Components are described in the [HLD](hld.md); endpoints
and schemas in the [LLD](lld.md).

| # | Workflow | Who |
|---|---|---|
| 1 | [Visitor views the demo](#1-visitor-views-the-demo) | Anyone |
| 2 | [Requesting access](#2-requesting-access) | Anyone |
| 3 | [Approving or removing access](#3-approving-or-removing-access) | Admin |
| 4 | [First sign-in and connecting GitHub](#4-first-sign-in-and-connecting-github) | Invited user |
| 5 | [Using the dashboard](#5-using-the-dashboard) | Invited user |
| 6 | [Scheduled sync](#6-scheduled-sync) | System |
| 7 | [Sessions and signing out](#7-sessions-and-signing-out) | Everyone, Admin |
| 8 | [Forgot password](#8-forgot-password) | Any account |
| 9 | [Where each person lands](#9-where-each-person-lands) | Everyone |

---

## 1. Visitor views the demo

**Goal:** let anyone explore a real GitPulse dashboard before asking for access.

```mermaid
sequenceDiagram
    actor V as Visitor
    participant W as Web app
    participant A as API
    V->>W: Click "View demo"
    W->>A: GET /demo/api/... (no sign-in needed)
    A->>A: GET only? Scope to the demo account, hide private repos
    A-->>W: Owner's dashboard data
    W-->>V: Read-only dashboard + banner "Request access for your account"
```

- Open to **anyone**: no account or sign-in needed.
- Read-only: no Sync button, and any non-GET request is refused by the API.
- Private repositories of the demo account are filtered out on the server.

## 2. Requesting access

**Goal:** turn an interested visitor into a request the owner can act on.

Requests come from a signed-in account with a verified email, so nobody can file
one in someone else's name. "Request access" on the landing page and the demo
banner leads to sign-up first; the form itself is on the invite-only screen.

```mermaid
sequenceDiagram
    actor V as Visitor
    participant W as Web app
    participant A as API
    participant M as Mail (SMTP)
    actor O as Owner
    V->>W: "Request access" (landing page or demo)
    W-->>V: Create an account → verify email
    W-->>V: Invite-only screen: "Why are you interested?"
    V->>W: Note
    W->>A: POST /api/access/request (signed in; email from the session)
    A->>A: Validate, rate-limit by IP, save as "pending"
    A-->>W: "Thanks, request received" (same reply for everyone)
    W-->>V: "Request pending"
    A-)M: (after responding) email to the owner, Reply-To = visitor
    M-)O: "GitPulse access request from …"
```

- The form has no email field: the request is for the signed-in account.
- The response never reveals whether an email is already invited.
- Re-submitting while pending updates the note but doesn't email again.
- Without SMTP configured, the request still appears on `/admin/access`.
- Members who press "Request access" see **Open my dashboard** instead.
- Every case, step by step: [scenarios.md](scenarios.md).

## 3. Approving or removing access

**Goal:** the owner decides who gets a dashboard, with immediate effect.

1. The admin opens **Admin → Access** in the sidebar (`/admin/access`, admins only).
2. **Access requests**: each shows the email, note and time. **Approve**
   adds the email to `invites`; **Reject** marks the request rejected.
3. **Members**: everyone with access, whether they've signed up, their GitHub
   account and when they were last seen. **Invite** by email directly, or
   **Remove** someone.
4. No restart is needed: access is checked on every request, so the next page
   load reflects the change. Approved people aren't emailed automatically, so the
   owner lets them know (replying to the request email is the quickest way).

## 4. First sign-in and connecting GitHub

**Goal:** go from a fresh invite to a populated dashboard.

```mermaid
sequenceDiagram
    actor U as Invited user
    participant W as Web app
    participant F as Firebase
    participant G as GitHub
    participant A as API
    U->>W: Sign up / sign in (invited email)
    W->>A: GET /api/auth/me
    A-->>W: Invited, GitHub not connected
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

- **Overview**, top to bottom:
  - **Snapshot:** eight figures (followers, stars, views, repositories, needs your
    reply, open pull requests, release downloads, forks).
  - **Needs attention:** open issues and PRs, typical time to close an issue or
    merge a PR, the issues and PRs waiting on your reply (longest wait first), and
    an upkeep checklist (not touched in a year; no description; public without a
    license or topics).
  - **Trends**, then **Repositories** (top repositories, languages by repository
    count, where visitors come from).
  - **Contributions:** heatmap, rhythm, and where your work went over the last 12
    months, by repository, with organization repositories marked.
- **Audience:** four summary cards that double as shortcuts. Tabs: Followers,
  Following, Not following back, Fans (follow you, you don't follow back), Back and
  forth (followed and unfollowed more than once), Lost. Each person's full
  follow/unfollow history is one click away.
- **Repositories**: sortable table. Open a repository for daily traffic, referrers,
  popular files, issues/PRs/releases/license and its star history (from the first
  star, not just from when we started tracking).
- **Sync**: refreshes everything now, as a background job whose progress the
  button follows (Free: not available, scheduled syncs only; Pro: 3 a day; Pro Max: any time). Open tabs notice syncs that ran elsewhere
  (scheduled or another tab) by polling `/api/sync-status`, and refresh themselves.

Data shown on load comes from the browser's saved cache (so it appears instantly)
and is refreshed in the background.

## 6. Scheduled sync

**Goal:** keep everyone's history growing without anyone being online.

```mermaid
sequenceDiagram
    participant S as EventBridge
    participant W as Sync worker (Lambda)
    participant D as MongoDB
    participant G as GitHub
    S->>W: sync_all, every 2 hours on the hour (UTC)
    W->>D: Ensure indexes
    W->>D: Every user with a connected GitHub account
    loop each user whose plan has a slot since their last sync (Free: even dates 00:00, Pro: 00:00/12:00, Pro Max: every 2h)
        W->>W: Start a job, invoke a worker run for that user
    end
    Note over W: Each per-user run, up to 15 minutes:
    W->>W: Decrypt their token, scope to them
    W->>G: Profile, followers, following, repos, traffic
    W->>G: Issues, PRs, releases (GraphQL, 8 repos per request)
    W->>G: Stargazer dates, once per repository (star history backfill)
    W->>G: Contributions, and contributions by repository
    W->>D: Snapshots, events, daily traffic, star history, attention items
```

- One user's failure (revoked token, rate limit) is logged and skipped; it never
  stops the others.
- A failed GitHub call never overwrites a stored value with zero. The previous
  value is kept until the next successful sync.
- Days are upserted, so overlapping runs never double-count traffic.
- The issues/PRs step and the star backfill are optional: if they fail, the sync
  still succeeds with everything else (a revoked token still fails the sync).
- **Followers are never duplicated.** Each person is stored once, keyed by their
  GitHub id, so a renamed account stays the same person. Every sync compares the
  current list with the stored one and writes a "followed" or "unfollowed" event
  only for the differences. GitHub doesn't say when someone followed, so "first
  seen" is the sync that noticed them.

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
| Not signed in | Request access (→ sign up), View demo, Sign in | ✅ read-only demo | → sign in, then back |
| Email not verified | | ✅ | → verify |
| Signed in, not invited | Request access (→ invite-only screen) | ✅ read-only demo | "Invite-only" screen: request form or "pending", plus a demo link |
| Invited, GitHub not connected | | ✅ | → `/connect` |
| Invited, first sync running | | ✅ | → `/connect` progress |
| Invited, has data | Open my dashboard | ✅ | ✅ their dashboard |
| Admin | | ✅ | ✅ plus **Admin** in the sidebar (Overview, Sessions, Access) |
