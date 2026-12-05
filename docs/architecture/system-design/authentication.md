# System Design: Authentication

## Goal

Know **who** is calling the API, with verified email addresses, without GitPulse
ever storing passwords.

## Design

Identity is delegated to **Firebase Authentication**. The browser signs in with
Firebase and receives a short-lived **ID token** (a JWT, ~1 hour, refreshed
automatically by the Firebase SDK). Every API call sends it as
`Authorization: Bearer <token>`, and the API verifies it on each request. The API
keeps no sessions of its own.

```mermaid
flowchart LR
    B[Browser] -- email + password --> F[Firebase Auth]
    F -- ID token --> B
    B -- Bearer token --> A[API]
    A -- fetch signing keys, cached 1h --> K[Google public keys]
    A --> V{signature, audience,<br/>issuer, expiry, verified email}
    V -- ok --> R[Request continues]
    V -- fail --> E[401 / 403]
```

## What Firebase handles

| Capability | Notes |
|---|---|
| Sign-up / sign-in | Email + password; the password policy is set in the Firebase console and mirrored live on the sign-up form |
| Email verification | A link is emailed; the app polls until the email is verified, then continues |
| Password reset | A link is emailed; reset happens on Firebase's page |
| Enumeration protection | Sign-in and reset don't reveal whether an email exists |
| GitHub OAuth | The "Connect GitHub" popup (see [multi-tenancy](multi-tenancy.md)) |

## Token verification in the API

Implemented in `backend/app/auth/firebase.py` with PyJWT, following Firebase's
documented rules for third-party JWT libraries:

| Check | Value |
|---|---|
| Signature | RS256 against Google's published keys; algorithm **pinned**, never read from the token |
| Audience (`aud`) | The Firebase project id |
| Issuer (`iss`) | `https://securetoken.google.com/<project id>` |
| Expiry / issued-at | Required, 30-second clock leeway |
| `auth_time` | Present and not in the future |
| `sub` | Non-empty (the Firebase uid) |
| `email_verified` | Must be true (checked in `require_identity`) |

Verification needs no service-account key: only public keys and the project id. If Google's key endpoint is unreachable, the API answers **503**
instead of 401, so a network hiccup doesn't sign users out.

## Session handling in the browser

`AuthProvider` (frontend) holds a small state machine driven by Firebase's
`onAuthStateChanged` and the API's `/api/auth/me`:

```mermaid
stateDiagram-v2
    [*] --> loading
    loading --> anonymous: no Firebase user
    loading --> unverified: email not verified
    loading --> forbidden: API says admins_only (admins-only mode)
    loading --> authenticated: API says ok
    unverified --> loading: link clicked (polled every 5 s)
    authenticated --> anonymous: sign out / session ended
```

`authFetch` attaches the current token and a per-browser device id (`X-Device-Id`)
to each request. On a 401 it forces one
token refresh and retries once; a second 401 ends the session. Signing out also
clears the cached dashboard data from the browser.

## Server-side sessions

A valid token isn't enough on its own: each sign-in on each device is a session
(`auth/sessions.py`), keyed by the Firebase uid and the token's `auth_time`, which
stays the same across hourly token refreshes.

- `require_session` checks the session with one indexed lookup. An ended session
  answers `401 session_ended`, and the browser signs out with a message.
- **Sign out** ends the session on the server (`POST /api/auth/signout`), so a
  copied token is refused from then on.
- **Sign out everywhere** and admin sign-outs set a cutoff (`session_cutoffs`) and
  revoke the Firebase refresh tokens when the optional admin key is configured.
- The app checks in once a minute while in use (`POST /api/auth/ping`). Activity is
  counted in 2-minute blocks for the admin Sessions and Metrics pages.
- Sessions are kept 90 days and daily activity 400 days; all-time totals are kept.

## Why not a custom auth system?

An earlier version used its own JWTs, Argon2 password hashing and email OTP
codes. Firebase replaced it to remove password storage, email delivery and
security upkeep from the codebase, and because it also provides GitHub OAuth.
