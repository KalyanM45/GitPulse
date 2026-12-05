# User Scenarios

Every path a person can take through GitPulse: who they are, what they do, and
which screen they should land on. Use it as a checklist when changing anything
in sign-in, access, GitHub connection, plans or sessions.

**Status:** ✅ works as intended · 🔧 fixed on 2026-12-05 · ⚠️ known limitation

Statuses were checked by reading the code paths and running the backend tests
(`backend/tests`), not by clicking through in a browser. Re-test the 🔧 rows by
hand after deploying.

## Who decides where a person lands

| Layer | File | Decides |
|---|---|---|
| Auth status | `frontend/src/components/auth/auth-provider.tsx` | `anonymous` · `unverified` · `forbidden` (not invited) · `authenticated` |
| Auth pages | `useAuthRedirect` in `components/auth/auth-ui.tsx` | `/login`, `/signup`, `/forgot-password` are for signed-out people; `/verify-email` for unverified ones |
| App pages | `app/(app)/layout.tsx` | `/dashboard`, `/audience`, `/repositories`, `/billing`, `/admin` |
| Onboarding | `app/connect/page.tsx` | Connect GitHub, confirm the link, first sync, reconnect |
| API guards | `backend/app/auth/deps.py` | `require_identity` (verified email), `require_user` (invited), `require_admin`, `require_tenant` (usable GitHub token) |

---

## 1. Brand-new visitor (no account)

| # | Action | Expected | Status |
|---|---|---|---|
| 1.1 | Opens `/` | Landing page with **Sign in**, **Request access**, **View demo** | ✅ |
| 1.2 | **View demo** | Read-only demo, no sign-in needed. Banner shows **Request access for your account**. No Sync button. | ✅ |
| 1.3 | **Request access** (landing page or demo banner) | Goes to **Create your account** (`/signup?next=/dashboard`). No form asking for an email before sign-in. | 🔧 Used to open a public form that asked for any email. Now a request can only come from a signed-in, verified account, for its own email. |
| 1.4 | Signs up | Account created, verification email sent → **Check your email** (`/verify-email`). The address is shown here so they can spot a typo. | ✅ |
| 1.5 | Clicks the link in the email (other tab) | The verify page notices within ~5s (or **I've verified my email**) → `/dashboard` → not invited → **GitPulse is invite-only** screen | ✅ |
| 1.6 | On the invite-only screen | Only a **Why are you interested?** note (no email field) + **Request access** + **view the live demo**. Footer: signed-in email and **Sign out**. | 🔧 Email field removed. The request uses the account's email. |
| 1.7 | Sends the request | Screen changes to **Request pending**. Owner is emailed once and the request shows on `/admin`. | 🔧 Used to show "Request received" and stay on the form screen. |
| 1.8 | **Check again** while pending | Re-reads the request. Still pending: says "Not approved yet". Approved: goes straight in (→ `/connect`). Rejected: back to the form with "wasn't approved, you can ask again". | 🔧 It used to re-read only the session, so a rejection wasn't shown until the page was reloaded, and nothing confirmed that the check had run. |
| 1.9 | Sends a note shorter than 10 characters | Button stays disabled | ✅ |
| 1.10 | Sends more than 5 requests in an hour from one IP | "Too many requests" (429) | ✅ |
| 1.11 | Calls `POST /api/access/request` without signing in | 401 | 🔧 |
| 1.12 | Puts someone else's email in the request body | Ignored. The request is filed under the signed-in email. | 🔧 |
| 1.13 | Closes the tab before verifying, comes back later, signs in | `/verify-email` again, with **Resend** | ✅ |
| 1.14 | Signs up with a typo in the email | **Sign out and start over** on the verify page | ✅ |

## 2. Waiting for approval, approved or rejected

| # | Action | Expected | Status |
|---|---|---|---|
| 2.1 | Pending user signs in | **Request pending** screen (not the form) | ✅ |
| 2.2 | Pending user presses **Request access** on the landing page | → `/dashboard` → **Request pending** | 🔧 It used to open the public form again. |
| 2.3 | Admin approves while the user is signed in | Next **Check again**, reload or visit lets them in → `/connect` | ✅ |
| 2.4 | Rejected user signs in | Invite-only screen with "Your earlier request wasn't approved" and the form | ✅ |
| 2.5 | Rejected user asks again | Back to pending, and the owner is emailed again | ✅ |
| 2.6 | Admin invites an email directly (it never requested) | Sign-up → verify → straight to `/connect` | ✅ |
| 2.7 | Admin invites an email that has a pending request | The request is settled. The user gets in. | ✅ |

## 3. Invited member, first time

| # | Action | Expected | Status |
|---|---|---|---|
| 3.1 | Signs in or opens any app page | → `/connect` (**Connect your GitHub**) | ✅ |
| 3.2 | **Connect GitHub** → GitHub popup → approves | **Link this GitHub account?** screen with avatar and login, and a warning that the link is permanent | ✅ |
| 3.3 | **Yes, link @login** | First sync starts. Step-by-step progress. **Go to dashboard** appears once there is data. | ✅ |
| 3.4 | **Use a different GitHub account** | Back to step 1. Hint to log out at github.com/logout. | ✅ |
| 3.5 | Closes the popup / the popup is blocked | Clear message, can try again | ✅ |
| 3.6 | Refuses the `repo` permission | "GitPulse needs the 'repo' permission…" | ✅ |
| 3.7 | First sync fails | **Sync didn't finish** + **Try again** | ✅ |
| 3.8 | Leaves during the first sync, comes back | `/connect` shows the progress | ✅ |
| 3.9 | GitHub account already used by another GitPulse user | Allowed. Both see the same data (shared account). | ✅ |

## 4. Returning member

| # | Action | Expected | Status |
|---|---|---|---|
| 4.1 | Opens `/` while signed in | **Open my dashboard** only (no "Sign in", no request form) | 🔧 It used to show **Request access** (which opened the public form) next to "Open my dashboard". |
| 4.2 | Presses **Request access** anywhere (demo banner, old link) | It reads **Open my dashboard** and goes there | 🔧 |
| 4.3 | Not signed in, presses **Request access** | Lands on sign-up; entering their email gives "An account with this email already exists. Try signing in instead." plus the **Sign in** link | ⚠️ One extra step for members who use the wrong button. New visitors are the main audience for that button. |
| 4.4 | Opens `/login` or `/signup` while signed in | Sent to `/dashboard` (or `?next=`) | ✅ |
| 4.5 | Signs in from a link like `/login?next=/audience` | Lands on `/audience` | ✅ |
| 4.6 | Forgot password | Same message whether the account exists or not. Reset link → sign in. | ✅ |
| 4.7 | Tries to connect a different GitHub account later | Refused: "linked to GitHub @x… contact an admin" | ✅ |
| 4.8 | Disconnects GitHub | Back to `/connect`. Only the same GitHub account can be reconnected. History is kept. | ✅ |

## 5. GitHub connection breaks ("asked me to connect again")

| # | Situation | Expected | Status |
|---|---|---|---|
| 5.1 | GitHub answers one request with 401 by mistake | The token is re-checked against GitHub. It still works, so it isn't flagged. The sync fails with "GitHub had a brief problem… try again". | 🔧 Any single 401 used to flag the token as dead and force a reconnect. |
| 5.2 | GitHub can't be reached during that re-check | Not flagged | 🔧 |
| 5.3 | The user revoked GitPulse on GitHub, or more than ~10 tokens were issued for the same GitHub user, OAuth app and scopes (each **Connect GitHub** popup issues one) | Flagged with the failing request and time (`github.token_revoked_reason`). The next page load goes to **Reconnect GitHub**, which explains why. | 🔧 The reason used to be neither recorded nor shown. |
| 5.4 | The server's `TOKEN_ENCRYPTION_KEY` changed | **Reconnect GitHub** with "can no longer read your saved access after a server change" | 🔧 Explanation added |
| 5.5 | Token refused while the dashboard is open | The first failing data request makes the app re-read the account and move to **Reconnect GitHub** | 🔧 It used to show "Request failed (409)" errors until the page was reloaded. |
| 5.6 | Reconnects | The same GitHub account is required. The flag clears. A failed last sync is retried at once. | ✅ |
| 5.7 | Two people share a GitHub account, and one token is refused | Only that person is asked to reconnect. Syncs carry on with the other token. | ✅ |
| 5.8 | Testing **Connect GitHub** locally against the production Firebase project | Can cancel production's token (see 5.3). Use a separate Firebase project for local development (`frontend/.env.example`). | ⚠️ Configuration, not code |

## 6. Plans: Free, Pro and Pro Max

| # | Action | Expected | Status |
|---|---|---|---|
| 6.1 | Free user signs in | Upgrade card bottom-right, once per sign-in. Can be minimised or closed, and never blocks the page. | ✅ |
| 6.2 | Free user looks at **Sync** | Disabled; the tooltip says Free syncs automatically at 00:00 UTC on even dates and gives the next time | 🆕 |
| 6.3 | Free user calls the sync API anyway | 429 `sync_not_in_plan` with the same explanation | 🆕 |
| 6.4 | Pro user presses **Sync** | Runs; the button shows how many of today's 3 are left. After the 3rd it's disabled until 00:00 UTC (429 `sync_limit` from the API). | 🆕 |
| 6.5 | Pro user presses **Sync** while a sync is already running | 409, and the press isn't counted | 🆕 |
| 6.6 | Pro Max user | **Sync** any time, no count shown | 🆕 |
| 6.7 | Scheduled syncs | Free 00:00 UTC on even dates (30th → 2nd after a 31st); Pro 00:00 and 12:00 UTC; Pro Max every 2 hours. A sync up to 30 min before a slot counts for it. | 🆕 |
| 6.8 | Pro subscriber picks **Upgrade to Pro Max** on Billing | Same subscription switched to the Pro Max price, prorated (Stripe; Razorpay cards). Razorpay UPI subscriptions can't change plan: 409 asking to cancel and subscribe again. | 🆕 |
| 6.9 | Plan given by an admin before the user connected GitHub | Tied to the GitHub account they connect | ✅ |
| 6.10 | Admin picks Free / Pro / Pro Max for a member on **Access** | Saved as a grant; admins themselves are always Pro Max | 🆕 |
| 6.11 | Billing switched off | No Billing link and no upgrade card; everyone has Pro Max | ✅ |

## 7. Admin

| # | Action | Expected | Status |
|---|---|---|---|
| 7.1 | Admin signs in | **Admin** in the sidebar opens the console: **Overview**, **Sessions**, **Access** | 🔧 New console. It used to be a single Access page. |
| 7.2 | Non-admin opens `/admin` | "Admins only". The API refuses admin calls with 403. | ✅ |
| 7.3 | Approves, rejects, invites, sets a plan or password | Takes effect on the member's next request | ✅ |
| 7.4 | Removes a member who is signed in | Their next API call gets 403 `not_invited`, and the app switches to the invite-only screen | 🔧 They used to keep a broken dashboard with errors until they reloaded. |
| 7.5 | Approving doesn't email the person | The owner lets them know | ⚠️ By design (see `workflows.md` §3) |
| 7.6 | Opens **Overview** (`/admin`) | Members, GitHub connections, Pro plans, waiting requests; **Needs your attention** (waiting requests, broken GitHub connections with the reason, failed syncs, or "All clear"); GitHub accounts and their last sync; plans. Refreshes every minute. | 🆕 |
| 7.7 | Opens **Sessions** (`/admin/sessions`) | Everything about usage in one tab. Period 7/30/90 days and an **Include admins** switch. Figures: online now, active today (and 7/30 days), sessions (members vs admins), minutes spent, average session, average day per person, people active, new accounts. **People** table: online/offline, last seen, last device, signed-in devices, sessions, time spent, active days. Day-by-day chart (people, time or sign-ins, or a table), time of day, browsers and systems, **What we store** (records per collection). **Signed-in devices**: Online or All signed in, email filter, End, Sign out everywhere. | 🆕 |
| 7.7a | Admin signs up, then connects GitHub (a popup) on the same browser | One session for that browser, not two | 🔧 The GitHub popup is a new Firebase sign-in, so it used to leave the first one behind as a second session. The browser now sends a device id, and a new sign-in replaces the old session on the same device. |
| 7.7b | Looks for signed-out or ended sessions | Not listed. They're kept for 90 days only so a copied token from them stays refused. | 🔧 There used to be an "Ended" filter. |
| 7.8 | Ends one session | That device is signed out on its next request and lands on sign-in with "You were signed out". The person's other devices carry on. | 🆕 |
| 7.9 | Ends their own session | Asked to confirm, then signed out of this device | 🆕 |
| 7.10 | **Sign out everywhere** (Sessions, or a member's profile in Access) | Every session of that person ends, including sign-ins the server hasn't seen yet, and Firebase stops refreshing their tokens | 🆕 |
| 7.11 | Sets a member's password | Their existing sessions end too | 🆕 |
| 7.12 | Anyone but an admin signs in on the **dev** copy (`ACCESS_MODE=admins`) | "Admins only" screen with a link to the live app. No request form; requests and invites are refused with 403 `admins_only`. | 🆕 |

## 8. Sessions

| # | Situation | Expected | Status |
|---|---|---|---|
| 8.1 | Closes the browser and comes back | Still signed in (Firebase keeps the session) | ✅ |
| 8.2 | The hourly ID token expires | Refreshed automatically. On a 401 the request is retried once with a new token. | ✅ |
| 8.3 | The token is still refused after that retry | Signed out → `/login` | ✅ |
| 8.4 | A signed-out visitor gets a 401 from the API (for example on the demo) | Nothing happens: there is no session to end | 🔧 It could trigger "sign out" and jump to `/login`. |
| 8.5 | Signs out | Dashboard cache and upgrade-prompt state are wiped → `/login` | ✅ |
| 8.6 | Signs out in one tab | Other tabs follow (Firebase syncs the auth state across tabs) | ✅ |
| 8.7 | Another account signs in on the same browser | The previous account's cached data is wiped first | ✅ |
| 8.8 | API down or cold-starting at sign-in | Let into the dashboard. Its requests show errors and retry, rather than locking the user out. | ✅ |
| 8.9 | Unverified user opens `/dashboard` | → `/verify-email` | ✅ |
| 8.10 | Verified but not invited user opens `/connect`, `/billing` or `/admin` | Invite-only screen | ✅ |
| 8.11 | Signs out, and someone had copied the ID token | The copy is refused straight away (401 `session_ended`), not after up to an hour | 🔧 Signing out used to be browser-only, so a copied token kept working until it expired. |
| 8.12 | Session ended by an admin while the person is using the app | Next request → 401, the retry with a fresh token is refused too → signed out, `/login` says "You were signed out" | 🆕 |
| 8.13 | Session not used for 90 days | Its record is deleted (TTL index). The person is still signed in, and their next request starts a new record. | 🆕 |
| 8.14 | Leaves the app open in a visible tab and uses it | It checks in once a minute; each 2-minute block with activity counts as 2 minutes spent, and they show as online | 🆕 |
| 8.15 | Tab hidden, or no mouse/keyboard for 5 minutes | No check-ins: no time counted, and they show as offline after 5 minutes | 🆕 |
| 8.16 | Admin ends a session while that tab sits open | Signed out at the next check-in (within a minute), not only on the next click | 🆕 |

---

## What changed on 2026-12-05

- **GitHub tokens:** a 401 is re-checked before the token is flagged, and the reason is recorded and shown (`github_account.mark_token_revoked`, `github_service.token_rejected`).
- **Request access:** sign-in required. The email comes from the session. No email field. Members see **Open my dashboard** (`routes/access.py`, `components/access/*`).
- **Mid-session changes:** a 403 `not_invited` or 409 reconnect from any request makes the app re-read the account (`lib/auth.ts` `onAccessChanged`, `auth-provider.tsx`).
- **Plans:** Free / Pro / Pro Max with fixed UTC sync slots and a daily "Sync now" cap (`billing/plans.py`); the **Sync** button shows what's left or why it's off (`shell/topbar.tsx`); Billing shows three plan cards and switches tiers in place (`POST /api/billing/change-plan`).
- **Session:** a 401 with nobody signed in no longer triggers a sign-out (`lib/auth.ts` `authFetch`).
- **Sign-out takes effect on the server:** every sign-in (one device) is a row in the new `sessions` collection, checked on each request (`auth/sessions.py`, `auth/deps.py` `require_session`). Signing out calls `POST /api/auth/signout`. "Sign out everywhere" stores a cutoff in `session_cutoffs` and revokes Firebase refresh tokens.
- **Admin console:** `/admin` (Overview), `/admin/sessions`, `/admin/access` (`routes/admin.py`, `app/(app)/admin/*`). Access-request emails now link to `/admin/access`.
- **Usage tracking:** `X-Device-Id` header (`lib/auth.ts`), once-a-minute check-in `POST /api/auth/ping` (`components/auth/presence.tsx`), active minutes per session and per person per day in the new `activity` collection (`auth/sessions.py`), figures from `GET /api/admin/insights` (`insights.py`). Time spent is counted from the deploy onward.
- **Deploy note:** deploy the backend and the frontend together. The new frontend calls `/api/auth/signout` and `/api/admin/*`.

## Insights added on 2026-12-05 (second round)

- **Needs your reply:** `services/repo_health_service.py` brings open issues and PRs, releases and the license for every owned, non-fork, non-archived repository (`github_service.fetch_repos_health`, GraphQL). An item waits on you when someone else opened it, it isn't a bot or a draft, you weren't the last to comment or review, and it has moved in the last year. It is stored in `attention_items` (replaced on every sync) and served by `GET /api/repos/attention`.
- **Open issues are now issues only.** GitHub's `open_issues_count` includes pull requests. The new `open_issues_only` and `open_prs` fields are kept apart.
- **Response times:** median time to close an issue and to merge a PR, counting only those opened by other people (your own and bots' are left out).
- **Star history from day one:** `services/star_service.py` reads stargazer dates once per repository (up to 4,000 stars) and writes daily points before tracking began, marked `backfilled`. They don't count as sync days.
- **Upkeep:** `repo_service.repo_hygiene`, in `/api/repos/overview` as `hygiene`. Languages are now counted by repository (`primary_languages`) instead of by bytes.
- **Where your work went:** contributions by repository over the last 12 months, including organization repositories (`contribution_repos`, `GET /api/contributions/repositories`).
- **Follow-back and back-and-forth:** `GET /api/followers/relationships/{not_following_back|fans|mutual}` and `GET /api/followers/repeat`. The second lists people with two or more unfollows, or who came back after leaving. `/api/followers/stats` gains the counts.
- **Organization repositories aren't synced.** That would need access to employer code, traffic needs push access, and it would eat into rate limits. Organization work shows up through contributions by repository instead.
