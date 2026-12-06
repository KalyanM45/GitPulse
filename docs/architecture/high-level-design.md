# High-Level Design

> **Scope:** what GitPulse is for, the requirements that shaped it, its major
> components and how they fit together, and the main design decisions with their
> trade-offs. Module-level detail is in the [Low-Level Design](low-level-design.md).

## 1. Problem

GitHub shows repository traffic (views, clones, referrers, popular pages) for only
the **last 14 days**, and it keeps no history of **who followed or unfollowed**
you, or how many people opened your profile. Once a day scrolls out of that
window, the data is gone for good.

GitPulse records this data on a schedule, so the history keeps growing: long-term
traffic, follower changes with time windows, star growth from the first star,
profile views, contribution trends and what's waiting on you, on one dashboard.

## 2. Requirements

### Functional

| # | Requirement |
|---|---|
| F1 | People sign up with email and password, verify their email, and can reset a forgotten password. |
| F2 | They connect their own GitHub account with one click (OAuth). No tokens are copied by hand. |
| F3 | Each connected account syncs on a schedule set by its plan, and on demand where the plan allows. |
| F4 | Traffic is stored **day by day**, so history extends past GitHub's 14-day window. |
| F5 | Follower changes are recorded as events with the window in which they happened; renames are not counted as unfollows. |
| F6 | Sign-up is **open**: anyone with a verified email gets their own dashboard. Admins manage plans, passwords and sessions. |
| F7 | Anyone can browse a **read-only demo** of a real dashboard, with private repositories hidden. |
| F8 | Plans (Free, Pro, Pro Max) set sync frequency and on-demand syncs. Billing can be switched on or off per environment. |

### Non-functional

| # | Requirement | How it's met |
|---|---|---|
| N1 | **Isolation:** a user can never see another user's data | Every query is scoped to the user centrally ([multi-tenancy](system-design/multi-tenancy.md)) |
| N2 | **Secrets at rest:** a database leak must not expose anyone's GitHub | GitHub tokens are encrypted with a key kept outside the database ([security](system-design/security.md)) |
| N3 | **Resilience:** a GitHub hiccup must not wipe good data | A failed call keeps the previous value; optional steps can fail without failing the sync ([sync engine](system-design/sync-engine.md)) |
| N4 | **Responsiveness:** the dashboard renders instantly | Precomputed snapshots in MongoDB, a persisted client cache, compressed responses |
| N5 | **Low running cost:** nothing runs, or bills, while idle | AWS Lambda for the API and syncs; schedules can be switched off per environment |
| N6 | **Graceful failure in the UI** | Every section shows what failed and offers Retry; a new deploy reloads open tabs instead of crashing them |

## 3. System context

```mermaid
flowchart LR
    visitor([Visitor]) -->|demo, sign up| web
    user([Member]) -->|own dashboard| web
    admin([Admin]) -->|members, sessions, metrics| web

    subgraph GitPulse
        web[Web app<br/>Next.js]
        api[API<br/>FastAPI]
        worker[Sync worker]
        db[(MongoDB)]
    end

    web -->|ID token + REST| api
    web -->|sign in, OAuth popup| firebase[Firebase Auth]
    api -->|verify tokens| firebase
    api --> db
    api -->|start a sync| worker
    worker --> db
    worker -->|REST + GraphQL, the user's token| github[GitHub API]
    api -->|token check, profile| github
    pay[Razorpay / Stripe] -->|webhooks| api
```

## 4. Components

| Component | Responsibility | Technology |
|---|---|---|
| **Web app** | Landing page, auth screens, onboarding, dashboard, demo, plans, admin console | Next.js 15, React 19, TypeScript, Tailwind CSS 4, TanStack Query, Recharts |
| **Identity provider** | Accounts, passwords, email verification and reset, GitHub OAuth | Firebase Authentication |
| **API** | Verifies identity and sessions, enforces access and plans, serves data, starts syncs, handles payments | Python 3.13, FastAPI on AWS Lambda (Function URL, via Mangum) |
| **Sync worker** | Pulls GitHub data and turns it into history, one run per account | The same code as a second Lambda function (up to 15 minutes a run) |
| **Scheduler** | One dispatcher every 5 minutes: full syncs and followers & following checks, each account at its own set times | Amazon EventBridge rule → sync worker |
| **Billing** | Free, Pro and Pro Max; subscriptions; plans given by admins | Razorpay (India) and Stripe (international), via REST and webhooks |
| **Monitoring** | Logs, sync and payment metrics, alarms | Amazon CloudWatch (JSON logs, Embedded Metric Format, alarms, dashboard) |
| **Database** | Users, sessions, plans, snapshots, events, daily traffic | MongoDB Atlas |

## 5. Key flows

Each flow is described step by step in [workflows.md](../product/workflows.md).

1. **Visitor → demo:** View demo → read-only dashboard of the demo account, no sign-in.
2. **Sign-up and onboarding:** sign up → verify email → connect GitHub (OAuth popup, confirm the link) → first sync with live progress → dashboard.
3. **Scheduled sync:** EventBridge → worker finds the accounts whose set time has come (each account has its own place in its plan's cycle) → one worker run per account, highest plan first, a few at a time.
4. **Every API request:** verify token → check the session → load the user → scope to their GitHub account → read their data.
5. **Paid plan (when billing is on):** Plans page → hosted checkout → signed reply or webhook → subscription read back from the gateway → plan applied.

## 6. Deployment topology

```mermaid
flowchart TB
    browser[Browser]
    subgraph Vercel
        fe[Next.js frontend<br/>proxies /gitpulse/api/*]
    end
    subgraph AWS
        api[API Lambda<br/>FastAPI · Function URL · 30 s]
        worker[Sync worker Lambda<br/>15 min per run]
        eb[EventBridge<br/>dispatcher every 5 min]
        cw[CloudWatch<br/>logs · metrics · alarms]
    end
    subgraph "MongoDB Atlas"
        mdb[(Database)]
    end
    pay[Razorpay / Stripe]
    browser --> fe
    fe -->|HTTPS| api
    pay -->|webhooks| api
    api -->|async invoke: one account's sync| worker
    eb --> worker
    api --> mdb
    worker --> mdb
    api -.-> cw
    worker -.-> cw
```

- The API and the worker are the same code (`backend/app`), deployed as two
  functions by [`template.yaml`](../../template.yaml) (AWS SAM).
- The browser talks only to the app's own origin. Vercel forwards `/gitpulse/api/*`
  to the API's Function URL, so production needs no CORS.
- A sync never runs inside an API request: the API queues it on the worker and the
  browser polls its progress.
- **Deployments:** each deployment is its own stack with its own database. A
  deployment can be limited to admins (`ACCESS_MODE=admins`) and run with its
  schedules off (`SchedulesEnabled=false`), so it costs nothing while idle.
- **Delivery:** GitHub Actions tests and deploys the backend through an OIDC role
  (`infra/github-deploy-role.yaml`), with no long-lived AWS keys. Vercel builds the
  frontend.

## 7. Design decisions

| Decision | Chosen | Alternatives | Why |
|---|---|---|---|
| Authentication | **Firebase Auth** | Custom JWT + OTP; Clerk | Password storage, verification and reset emails, and GitHub OAuth, for free. The API only verifies tokens. |
| Server-side sessions | **A session record per sign-in, checked on every request** | Stateless tokens only | Sign-out and "sign out everywhere" take effect at once, and usage can be measured. One indexed lookup per request. |
| Connecting GitHub | **OAuth popup** (via Firebase) | Users paste a personal token | One click, no secrets copied around. Each user's own token gives each their own rate limit. |
| Database | **MongoDB** | PostgreSQL | Snapshot and event documents map naturally to GitHub's JSON. Atlas has a free tier. |
| Multi-tenancy | **Shared collections + `owner_id`**, enforced centrally | Database per user | Simple to operate. One wrapper enforces isolation, so a query can't forget it. |
| Same GitHub account, several users | **One copy of the data per GitHub account**; each user signs in to GitHub themselves | One copy per user | No duplicate syncs. The GitHub sign-in proves each person controls the account. A rejected token falls back to another user's. |
| Sync execution | **One async worker invocation per account** (a thread when run locally) | Job queue (SQS, Redis); one long cron job | Each sync gets its own 15 minutes and a failure affects one account. Lambda's async invocation is the queue. |
| Follow times | **The date of the check that noticed it, with frequent checks** | A time window between two checks | GitHub never says when someone followed. A date is honest; checks every 3 to 24 hours by plan keep it accurate. |
| Hosting | **AWS Lambda + EventBridge** | Always-on container | No idle cost, no warm-up pings, no separate job runner. |
| Payments | **Razorpay and Stripe, via REST** | One gateway; the gateways' SDKs | Razorpay covers UPI and Indian cards, Stripe the rest of the world. Every webhook is re-read from the gateway's API, so event order never matters. |
| Demo | **Same pages and endpoints, re-mounted read-only** | Screenshots or a fake dataset | Always real and current, with no duplicate code. |

## 8. Scalability

| Dimension | Today | Path to scale |
|---|---|---|
| Users | Open sign-up; sized for hundreds of accounts | Stateless API scales horizontally on Lambda |
| Sync throughput | One worker run per account, 8 repositories fetched in parallel within a run | Skip unchanged repositories; fetch fewer contribution years ([Future Scope](../product/future-scope.md)) |
| Followers & following checks | Run inside the dispatcher, within its time budget; a check takes seconds | One worker run per account |
| GitHub rate limits | Each user's own token (5,000 calls an hour each); `Retry-After` honoured | Already scales per user |
| Storage | One star snapshot per repository per sync | Snapshot only on change; archive old events |
| Read traffic | Indexed queries, every per-user index led by `owner_id` | Edge caching for the public demo |

## 9. Out of scope (for now)

- AI reports (shown as "coming soon")
- Organisation accounts and team dashboards
- Syncing organisation repositories (organisation work appears through
  contributions by repository instead)

Planned work is listed in [Future Scope](../product/future-scope.md).
