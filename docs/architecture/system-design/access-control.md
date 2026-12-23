# System Design: Access

## Goal

Anyone can sign up and get their own private dashboard. A deployment can also be
closed to everyone but the admins, for example to try out a build privately.

## Model

Firebase lets anyone create an account. The API checks every request
(`backend/app/access.py`, `backend/app/auth/deps.py`):

```mermaid
flowchart TD
    T[valid Firebase token] --> V{email verified?}
    V -- no --> U[403 email_not_verified]
    V -- yes --> M{ACCESS_MODE}
    M -- open --> Y[access: their own data only]
    M -- admins --> A{in ADMIN_EMAILS?}
    A -- yes --> Y
    A -- no --> N[403 admins_only]
```

| Mode | Who gets in |
|---|---|
| `open` (default) | Anyone with a verified email |
| `admins` | Only `ADMIN_EMAILS` |

Signing up is not the same as seeing someone else's data: every request is scoped
to the caller's own account (see [multi-tenancy](multi-tenancy.md) and
[security](security.md)).

## Admin console (`/admin`)

The console is separate from the app: nothing in the app links to it, and an admin
using the app sees what every member sees. Give it its own site by setting
`ADMIN_HOST` on the frontend and `ADMIN_APP_URL` on the API; the console and its API
then answer only there. Without them it stays at `/admin` on the app's site.

It has its own sign-in. A fresh sign-in calls `POST /api/admin/session`, which opens
the console for that session for 12 hours if the email is in `ADMIN_EMAILS`, the
sign-in is less than 10 minutes old and, with `ADMIN_APP_URL` set, the request comes
from the console's site. Every other `/api/admin/*` route needs an open console, so
a session from the app can't be used for admin work.

| Page | What it's for |
|---|---|
| Overview | What needs attention: open errors, broken connections, failed syncs |
| Errors | Failed sign-ins, GitHub connections, syncs, API requests and page crashes |
| Members | Everyone with an account, and a page per person: connection and sync health, errors, timeline, devices, plan, password, sign-out |
| Sessions, Metrics | Use over a period, and all-time totals |
| Shared | Public profiles shared by link |
| Activity | Every change an admin made |

A member's page holds statuses and counts only, never what is on their dashboard.

**Errors** (`backend/app/errors.py`). The browser reports a failed sign-in,
connection or page to `POST /api/errors`; the API records failed syncs and 5xx
answers itself. Tokens, query strings, request bodies and IP addresses are not
stored. Reports are rate-limited, capped per day and deleted after 90 days. The same
failure is counted as one problem; marked fixed, it reopens if it happens again.

**Activity** (`backend/app/audit.py`) records who did what, to whom, when and from
which device. The app never edits or deletes it.

Admins (`ADMIN_EMAILS`) always have Pro Max.
