# User Scenarios

Every path a person can take through GitPulse: who they are, what they do, and
which screen they should land on. Use it as a checklist when changing anything
in sign-in, access, GitHub connection, plans or sessions.

Each row is the intended behaviour. The backend tests (`backend/tests`) cover the
API side of these paths; check the screens by hand after changing them.

## Who decides where a person lands

| Layer | File | Decides |
|---|---|---|
| Auth status | `frontend/src/components/auth/auth-provider.tsx` | `anonymous` · `unverified` · `forbidden` (admins-only mode, not an admin) · `authenticated` |
| Auth pages | `useAuthRedirect` in `components/auth/auth-ui.tsx` | `/login`, `/signup`, `/forgot-password` are for signed-out people; `/verify-email` for unverified ones |
| App pages | `app/(app)/layout.tsx` | `/dashboard`, `/audience`, `/repositories`, `/billing` |
| Onboarding | `app/connect/page.tsx` | Connect GitHub, confirm the link, first sync, reconnect |
| API guards | `backend/app/auth/deps.py` | `require_identity` (verified email), `require_user` (let in: everyone, or or admins only in admins-only mode), `require_admin`, `require_tenant` (usable GitHub token) |

---

## 1. Brand-new visitor (no account)

Anyone with a verified email gets in; there is no approval step.

| # | Action | Expected |
|---|---|---|
| 1.1 | Opens `/` | Landing page with **Sign in**, **Get started**, **View demo** |
| 1.2 | **View demo** | Read-only demo, no sign-in needed. Banner shows **Get your own dashboard**. No Sync button. |
| 1.3 | **Get started** (landing page or demo banner) | Goes to **Create your account** (`/signup`) |
| 1.4 | Signs up | Account created, verification email sent → **Check your email** (`/verify-email`). The address is shown here so they can spot a typo. |
| 1.5 | Clicks the link in the email (other tab) | The verify page notices within ~5s (or **I've verified my email**) → `/dashboard` → `/connect` |
| 1.7 | Closes the tab before verifying, comes back later, signs in | `/verify-email` again, with **Resend** |
| 1.8 | Signs up with a typo in the email | **Sign out and start over** on the verify page |

## 2. New member, first time

| # | Action | Expected |
|---|---|---|
| 2.1 | Signs in or opens any app page | → `/connect` (**Connect your GitHub**) |
| 2.2 | **Connect GitHub** → GitHub popup → approves | **Link this GitHub account?** screen with avatar and login, and a warning that the link is permanent |
| 2.3 | **Yes, link @login** | First sync starts. Step-by-step progress. **Go to dashboard** appears once there is data. |
| 2.4 | **Use a different GitHub account** | Back to step 1. Hint to log out at github.com/logout. |
| 2.5 | Closes the popup / the popup is blocked | Clear message, can try again |
| 2.6 | Refuses the `repo` permission | "GitPulse needs the 'repo' permission…" |
| 2.7 | First sync fails | **Sync didn't finish** + **Try again** |
| 2.8 | Leaves during the first sync, comes back | `/connect` shows the progress |
| 2.9 | GitHub account already used by another GitPulse user | Allowed. Both see the same data (shared account). |

## 3. Returning member

| # | Action | Expected |
|---|---|---|
| 3.1 | Opens `/` while signed in | **Open my dashboard** only (no "Sign in") |
| 3.2 | Presses **Get your own dashboard** on the demo banner while signed in | It reads **Open my dashboard** and goes there |
| 3.3 | Not signed in, presses **Get started** | Lands on sign-up; entering their email gives "An account with this email already exists. Try signing in instead." plus the **Sign in** link |
| 3.4 | Opens `/login` or `/signup` while signed in | Sent to `/dashboard` (or `?next=`) |
| 3.5 | Signs in from a link like `/login?next=/audience` | Lands on `/audience` |
| 3.6 | Forgot password | Same message whether the account exists or not. Reset link → sign in. |
| 3.7 | Tries to connect a different GitHub account later | Refused: "linked to GitHub @x… contact an admin" |
| 3.8 | Disconnects GitHub | Back to `/connect`. Only the same GitHub account can be reconnected. History is kept. |

## 4. GitHub connection breaks ("asked me to connect again")

| # | Situation | Expected |
|---|---|---|
| 4.1 | GitHub answers one request with 401 by mistake | The token is re-checked against GitHub. It still works, so it isn't flagged. The sync fails with "GitHub had a brief problem… try again". |
| 4.2 | GitHub can't be reached during that re-check | Not flagged |
| 4.3 | The user revoked GitPulse on GitHub, or more than ~10 tokens were issued for the same GitHub user, OAuth app and scopes (each **Connect GitHub** popup issues one) | Flagged with the failing request and time (`github.token_revoked_reason`). The next page load goes to **Reconnect GitHub**, which explains why. |
| 4.4 | The server's `TOKEN_ENCRYPTION_KEY` changed | **Reconnect GitHub** with "can no longer read your saved access after a server change" |
| 4.5 | Token refused while the dashboard is open | The first failing data request makes the app re-read the account and move to **Reconnect GitHub** |
| 4.6 | Reconnects | The same GitHub account is required. The flag clears. A failed last sync is retried at once. |
| 4.7 | Two people share a GitHub account, and one token is refused | Only that person is asked to reconnect. Syncs carry on with the other token. |
| 4.8 | Testing **Connect GitHub** locally against the production Firebase project | Can cancel production's token (see 5.3). Use a separate Firebase project for local development (`frontend/.env.example`). |

## 5. Plans: Free, Pro and Pro Max

| # | Action | Expected |
|---|---|---|
| 5.1 | Free user signs in | Upgrade card bottom-right, once per sign-in. Can be minimised or closed, and never blocks the page. |
| 5.2 | Free user looks at **Sync** | Disabled; the tooltip says Free syncs automatically every 48 hours and gives the next time in the user's time zone |
| 5.3 | Free user calls the sync API anyway | 429 `sync_not_in_plan` with the same explanation |
| 5.4 | Pro user presses **Sync** | Runs; the button shows how many of today's 3 are left. After the 3rd it's disabled until 00:00 IST, shown in the user's time zone (429 `sync_limit` from the API). |
| 5.5 | Pro user presses **Sync** while a sync is already running | 409, and the press isn't counted |
| 5.6 | Pro Max user | **Sync** any time, no count shown |
| 5.7 | Scheduled syncs | Each account at its own set times. Followers & following: Free every 24 hours, Pro every 12, Pro Max every 3, always together. Repositories: Free every 48 hours, Pro and Pro Max every 24. Paid plans start first when many are due. A sync up to 30 min before the set time counts for it; a failed one is retried once after 30 min. |
| 5.8 | Pro subscriber picks **Upgrade to Pro Max** on Billing | Same subscription switched to the Pro Max price, prorated (Stripe; Razorpay cards). Razorpay UPI subscriptions can't change plan: 409 asking to cancel and subscribe again. |
| 5.9 | Plan given by an admin before the user connected GitHub | Tied to the GitHub account they connect |
| 5.10 | Admin picks Free / Pro / Pro Max for a member on **Members** | Saved as a grant; admins themselves are always Pro Max |
| 5.11 | Billing switched off | **Plans** shows the paid plans as coming soon, with an address to ask for one. Everyone is on Free unless an admin gives them a plan; the limits still apply. |

## 6. Admin

| # | Action | Expected |
|---|---|---|
| 6.1 | Admin signs in | **Admin** in the sidebar opens the console: **Overview**, **Sessions**, **Metrics**, **Members** |
| 6.2 | Non-admin opens `/admin` | The console's sign-in; signing in there as a non-admin is refused. The API refuses admin calls with 403. |
| 6.3 | Sets a plan or password on **Members** (`/admin/members`) | Takes effect on the member's next request. A plan can be given to an email that hasn't signed up yet; they have it from their first sign-in. |
| 6.6 | Opens **Overview** (`/admin`) | Members, GitHub connections, Pro plans, people who signed up; **Needs your attention** (broken GitHub connections with the reason, failed syncs, or "All clear"); GitHub accounts and their last sync; plans. Refreshes every minute. |
| 6.7 | Opens **Sessions** (`/admin/sessions`) | Everything about usage in one tab. Period 7/30/90 days and an **Include admins** switch. Figures: online now, active today (and 7/30 days), sessions (members vs admins), minutes spent, average session, average day per person, people active, new accounts. **People** table: online/offline, last seen, last device, signed-in devices, sessions, time spent, active days. Day-by-day chart (people, time or sign-ins, or a table), time of day, browsers and systems, **What we store** (records per collection). **Signed-in devices**: Online or All signed in, email filter, End, Sign out everywhere. |
| 6.7a | Admin signs up, then connects GitHub (a popup) on the same browser | One session for that browser, not two |
| 6.7b | Looks for signed-out or ended sessions | Not listed. They're kept for 90 days only so a copied token from them stays refused. |
| 6.8 | Ends one session | That device is signed out on its next request and lands on sign-in with "You were signed out". The person's other devices carry on. |
| 6.9 | Ends their own session | Asked to confirm, then signed out of this device |
| 6.10 | **Sign out everywhere** (Sessions, or a member's row on Members) | Every session of that person ends, including sign-ins the server hasn't seen yet, and Firebase stops refreshing their tokens |
| 6.11 | Sets a member's password | Their existing sessions end too |
| 6.12 | Anyone but an admin signs in while `ACCESS_MODE=admins` | "Admins only" screen with a link to the live app. The API refuses them with 403 `admins_only`. |

## 7. Sessions

| # | Situation | Expected |
|---|---|---|
| 7.1 | Closes the browser and comes back | Still signed in (Firebase keeps the session) |
| 7.2 | The hourly ID token expires | Refreshed automatically. On a 401 the request is retried once with a new token. |
| 7.3 | The token is still refused after that retry | Signed out → `/login` |
| 7.3a | The token refresh itself fails (offline, or a laptop just woken from sleep) | The request fails like any network error and is retried; the person stays signed in |
| 7.4 | A signed-out visitor gets a 401 from the API (for example on the demo) | Nothing happens: there is no session to end |
| 7.5 | Signs out | Dashboard cache and upgrade-prompt state are wiped → `/login` |
| 7.6 | Signs out in one tab | Other tabs follow (Firebase syncs the auth state across tabs) |
| 7.7 | Another account signs in on the same browser | The previous account's cached data is wiped first |
| 7.8 | API down or cold-starting at sign-in | Let into the dashboard. Its requests show errors and retry, rather than locking the user out. |
| 7.9 | Unverified user opens `/dashboard` | → `/verify-email` |
| 7.10 | Non-admin opens `/connect` or `/billing` while `ACCESS_MODE=admins` | "Admins only" screen |
| 7.11 | Signs out, and someone had copied the ID token | The copy is refused straight away (401 `session_ended`), not after up to an hour |
| 7.12 | Session ended by an admin while the person is using the app | Next request → 401, the retry with a fresh token is refused too → signed out, `/login` says "You were signed out" |
| 7.13 | Session not used for 90 days | Its record is deleted (TTL index). The person is still signed in, and their next request starts a new record. There is no idle sign-out. |
| 7.14 | Leaves the app open in a visible tab and uses it | It checks in once a minute; each 2-minute block with activity counts as 2 minutes spent, and they show as online |
| 7.15 | Tab hidden, or no mouse/keyboard for 5 minutes | No check-ins: no time counted, and they show as offline after 5 minutes |
| 7.16 | Admin ends a session while that tab sits open | Signed out at the next check-in (within a minute), not only on the next click |

## 8. Settings

| # | Action | Expected |
|---|---|---|
| 8.1 | Opens **Settings** for the first time | General shows the browser's zone, "(from your browser)", the time there and a **Change** button; no list is shown |
| 8.2 | **Change** → picks a zone | Saved, the dialog closes, and every date in the app redraws in that zone |
| 8.3 | Picks "Use my browser's time zone" | The saved zone is cleared; dates follow the browser again |
| 8.4 | Zone with daylight saving (e.g. America/New_York) | Times and the abbreviation (EST / EDT) follow the date shown |
| 8.5 | API sent an unknown zone | 422 `unknown_timezone`, nothing saved |
| 8.6 | Opens **Data syncs** | Next sync, set times in their zone, interval, "Sync now" left this week (Free) or today (Pro), then the sync history |
| 8.7 | Filters history by **Scheduled** or **Started by you** | Only those syncs (a member's own syncs show under All), across the whole 90 days, with **Load more** |
| 8.8 | Two people share one GitHub account | Each sees their own syncs as "You" and the other's as "Another member" |
| 8.9 | A sync is running | Its row shows Running and updates until it finishes |

---
