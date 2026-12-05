# High-Level Design

> **Scope:** what GitPulse is for, the requirements that shaped it, its major
> components and how they fit together, and the main design decisions with their
> trade-offs. For module-level detail see the [Low-Level Design](lld.md).

## 1. Problem

GitHub shows repository traffic (views, clones, referrers) for only the **last 14
days**, and it keeps no history of **who followed or unfollowed** you. Once a day
scrolls out of that window, the data is gone for good.

GitPulse records this data every day, so the history keeps growing: long-term
traffic, follower churn with timestamps, star growth and contribution trends on
one dashboard.

## 2. Requirements

### Functional

| # | Requirement |
|---|---|
| F1 | Users sign up with email and password, verify their email, and can reset a forgotten password. |
| F2 | Users connect their own GitHub account with one click (OAuth). No tokens are copied by hand. |
| F3 | The system syncs each connected account on a schedule and on demand. |
| F4 | Traffic is stored **day by day**, so history extends past GitHub's 14-day window. |
| F5 | Follower changes are recorded as timestamped events; renames are not counted as unfollows. |
| F6 | Access is **invite-only**: visitors request access; an admin approves, invites or removes people. |
| F7 | Any signed-in visitor can browse a **read-only demo** of the owner's real dashboard. |
| F8 | The owner is emailed when someone requests access. |

### Non-functional

| # | Requirement | How it's met |
|---|---|---|
| N1 | **Isolation:** a user can never see another user's data | Every query is scoped to the user centrally ([multi-tenancy](system-design/multi-tenancy.md)) |
| N2 | **Secrets at rest:** a database leak must not expose anyone's GitHub | GitHub tokens are encrypted ([security](system-design/security.md)) |
| N3 | **Low cost:** free tiers for a hobby-scale, invite-only app | Serverless and managed services; no always-on infrastructure required |
| N4 | **Resilience:** a GitHub hiccup must not wipe good data | Syncs keep previous values when a call fails ([sync engine](system-design/sync-engine.md)) |
| N5 | **Responsiveness:** the dashboard renders instantly | Cached reads from MongoDB, a persisted client cache, compressed responses |
| N6 | **Low running cost:** nothing runs (or bills) while idle | AWS Lambda for the API and syncs, inside the always-free tier for a small group; the same code still runs as a normal server locally |

## 3. System context

```mermaid
flowchart LR
    visitor([Visitor]) -->|browse, sign in| web
    user([Invited user]) -->|own dashboard| web
    admin([Admin]) -->|approve requests| web

    subgraph GitPulse
        web[Web app<br/>Next.js]
        api[API<br/>FastAPI]
        cron[Scheduled sync<br/>app.cron]
        db[(MongoDB)]
    end

    web -->|ID token + REST| api
    web -->|sign in, OAuth popup| firebase[Firebase Auth]
    api -->|verify tokens| firebase
    api --> db
    cron --> db
    api -->|REST + GraphQL, per-user token| github[GitHub API]
    cron --> github
    api -->|new request emails| smtp[SMTP]
```

## 4. Components

| Component | Responsibility | Technology |
|---|---|---|
| **Web app** | Landing page, auth screens, onboarding, dashboard, demo, admin | Next.js 15, React 19, TypeScript, Tailwind, TanStack Query |
| **Identity provider** | Accounts, passwords, email verification and reset, GitHub OAuth | Firebase Authentication |
| **API** | Verifies identity, enforces access, serves data, starts syncs, takes payments | Python, FastAPI on AWS Lambda (Function URL, via Mangum) |
| **Sync engine** | Pulls GitHub data and turns it into history | The same code, run by a separate sync-worker Lambda (up to 15 minutes per user) |
| **Scheduler** | Starts each user's sync when their plan says it's due; hourly follower sync for paid plans | Amazon EventBridge schedules → sync worker |
| **Billing** | Free, Pro and Pro Max plans, 6-monthly subscriptions; admins can give a plan for free. A paid plan belongs to one person and the GitHub account they had connected when they got it | Razorpay (India) and Stripe (international), via their webhooks |
| **Monitoring** | Logs, sync and payment metrics, alarms | Amazon CloudWatch (JSON logs, Embedded Metric Format, alarms, dashboard) |
| **Database** | Users, invites, snapshots, events, daily traffic | MongoDB Atlas |
| **Mail** | Notifies the owner of access requests | Any SMTP server (e.g. Gmail) |

## 5. Key flows (summary)

Each flow is described step by step in [workflows.md](workflows.md).

1. **Visitor → demo:** sign up → verify email → read-only view of the owner's dashboard.
2. **Request → approval:** request form → owner emailed → approved at `/admin/access` → access immediately.
3. **Onboarding:** sign in → connect GitHub (OAuth popup) → first sync with live progress → dashboard.
4. **Scheduled sync:** EventBridge → worker finds users who are due → one worker run per user → snapshots, events and daily traffic updated.
5. **Upgrade:** billing page → Razorpay or Stripe checkout → signed reply or webhook → subscription read back from the gateway → Pro.
6. **Every API request:** verify token → check invite → scope to the user → read their data.

## 6. Deployment topology

```mermaid
flowchart TB
    browser[Browser<br/>app.hemakalyan.dev/gitpulse]
    subgraph Vercel
        fe[Next.js frontend<br/>proxies /gitpulse/api/*]
    end
    subgraph AWS
        api[API Lambda<br/>FastAPI · Function URL]
        worker[Sync worker Lambda<br/>15 min per run]
        eb[EventBridge schedules<br/>every 3h · hourly]
        cw[CloudWatch<br/>logs · metrics · alarms]
    end
    subgraph "MongoDB Atlas"
        mdb[(Database)]
    end
    pay[Razorpay / Stripe]
    browser --> fe
    fe -->|HTTPS| api
    pay -->|webhooks| api
    api -->|async invoke: one user's sync| worker
    eb --> worker
    api --> mdb
    worker --> mdb
    api -.-> cw
    worker -.-> cw
```

The API and the worker are the same code (`backend/app`), deployed as two
functions by [`template.yaml`](../template.yaml) (AWS SAM). The browser only ever
talks to the app's own origin; Vercel forwards `/gitpulse/api/*` to the API's
Function URL, so the backend needs no CORS in production. A sync never runs inside
an API request: the API queues it on the worker and the browser polls its progress.

## 7. Design decisions

| Decision | Chosen | Alternatives | Why |
|---|---|---|---|
| Authentication | **Firebase Auth** | Custom JWT + OTP; Clerk | Handles password storage, verification and reset emails, and GitHub OAuth for free. The API only verifies tokens. |
| How users connect GitHub | **OAuth popup** (via Firebase) | Users paste a personal token | One click, no copying secrets around. Each user's own token means each gets their own GitHub rate limit. |
| Database | **MongoDB** | PostgreSQL | Snapshot and event documents map naturally to GitHub's JSON. Atlas has a free tier. |
| Multi-tenancy | **Shared collections + `owner_id`**, enforced centrally | Database per user | Simple to operate. One wrapper enforces isolation, so individual queries can't forget it. |
| Same GitHub account, several users | **One copy of the data per GitHub account** (`owner_id` = the account's data id, kept in `github_accounts`); each user signs in to GitHub with their own token | One copy per user | No duplicate syncs: one sync shows up for everyone on the account. The GitHub sign-in proves each person controls it. A rejected token falls back to another user's. |
| Sync execution | **One async worker invocation per user** (a thread when run locally) | Job queue (SQS / Redis); one long cron job | Each sync gets its own 15 minutes and a failure affects one user. Lambda's async invocation is the queue, with no extra service to run. |
| Hosting | **AWS Lambda + EventBridge** | Always-on container (Render, Cloud Run) | No idle cost and no cold-start ping workflow; scheduled syncs need no separate job runner. |
| Payments | **Razorpay and Stripe, via REST** | One gateway; the gateways' SDKs | Razorpay covers UPI and Indian cards, Stripe the rest of the world. Every webhook is re-read from the gateway's API, so event order never matters. |
| Demo | **Same pages and endpoints, re-mounted read-only** | Static screenshots or a fake dataset | Always real and current, and no duplicate code to maintain. |
| Invite storage | **Database (`invites`)** | Environment variable list | Approvals take effect instantly, with no redeploy. |

## 8. Scalability

| Dimension | Today | Path to scale |
|---|---|---|
| Users | Invite-only, tens of users | Fine as is |
| Sync throughput | Users synced one after another | Queue with one task per user and parallel workers; skip repositories unchanged since last sync |
| GitHub rate limits | Each user's own token (5,000 calls/hour each) | Already scales per user |
| Storage | One star snapshot per repo per sync | Store a snapshot only when the count changes; archive old events |
| Read traffic | Indexed queries, every index led by `owner_id` | Horizontal API scaling (stateless) |

## 9. Out of scope (for now)

- Payments and plans
- AI analysis of repositories (shown as "Soon" on the landing page)
- Organisation accounts and team dashboards
