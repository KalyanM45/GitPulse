# Future Scope

The GitPulse roadmap: what's planned next, why it matters and roughly what it
takes. Items are grouped by theme and listed in rough priority order within each
group. Ideas and pull requests for any of them are welcome; open an issue first
for anything large, so the approach can be agreed. Finished items move to
[Delivered](delivered.md), with how they work.

| Theme | Items |
|---|---|
| [Product](#product) | Landing page refresh, Issues page, choosing your sync time, paid plans, AI reports, profile view counter |
| [Platform and infrastructure](#platform-and-infrastructure) | Terraform, per-environment OAuth apps, deploy checks, CI updates |
| [Security](#security) | Content-Security-Policy, origin-verified API, read-only GitHub App, key rotation, account deletion |
| [Performance and scale](#performance-and-scale) | Demo caching, lighter syncs, smaller bundles |
| [Developer growth](#developer-growth) | README stat badges, public profiles, comparing your repositories, weekly digest, milestone alerts, friend comparison and leaderboards, an AI growth coach |
| [Experience and polish](#experience-and-polish) | Payments UX, page titles and link previews, accessibility, visual smoothness |

---

## Product

### 1. Refresh the landing page
The landing page (`frontend/src/app/page.tsx`, `components/landing/`) was written
before most of today's features existed. Bring it up to date:
- show what the dashboard really offers now: traffic history, follower changes
  with time windows, profile views, star history from the first star, Needs
  attention, contribution rhythm and the Audience views
- real screenshots or a short loop of the live demo instead of illustrations
- a clear plans section that matches the Plans page (Free now, paid plans soon)
- lighter visuals: static gradients instead of animated blurred shapes, so the
  page scrolls smoothly on phones (see [Experience and polish](#experience-and-polish))
- an Open Graph image, so shared links show a proper card

### 2. An Issues page
Issues and pull requests appear today only on the Overview, in Needs attention,
and only the ones waiting on you. Give them their own page next to Overview,
Audience and Repositories:
- every open issue and pull request across your repositories, in one table
- filters: repository, issue or pull request, label, author, age, waiting on you
- the Open work figures (open issues, open pull requests, time to close, time to
  merge) with their history over time
- a link to each item on GitHub

Most of the data is already fetched during sync (`attention_items`). It needs a
wider fetch (all open items, not only those waiting on you), a paged and filtered
API route, and the page.

### 3. Choose your own sync time
Each account already syncs at its own set time, given by GitPulse and shown on
Settings → Data syncs ([Delivered](delivered.md#each-accounts-own-sync-time)).
Let each person choose it:
- pick the time of day, in their own time zone, from the places still free in
  their plan's cycle
- pause and resume automatic syncs
- `PUT /api/settings/schedule`

The dispatcher already reads each account's own time, so only choosing it is new.

### 4. Paid plans
Pro and Pro Max are fully built (limits, Razorpay and Stripe checkout, plan
changes, cancellation) and currently shown as "coming soon". Before switching
billing on:
- allow only one active subscription per person: if a second checkout completes,
  keep the first and cancel the second automatically
- reuse a pending checkout for the same plan instead of creating a new one per click
- after paying, show "Payment received, activating your plan…" and wait for the
  plan to turn active, rather than relying on the verify call alone
- run a real purchase, renewal, plan change and cancellation end to end on each gateway

### 5. AI repository reports
The **Analyse** button on Repositories (today "coming soon") opens a report written
by AI about one repository: how the code works, how it is built and shipped, how it
got here, and how it is doing.

**What the report covers**
1. **Overview:** what the project does, who it is for and how mature it looks.
2. **Tech stack:** languages, frameworks and libraries grouped by role (interface,
   API, data, testing), with versions; each one cites the file that shows it.
3. **Tools and services:** CI/CD, hosting, databases, sign-in and outside APIs,
   found from configuration and the names (never the values) of environment variables.
4. **Architecture and workflow:** the main parts and how they talk, how a request
   or a piece of data moves through them, and a diagram.
5. **Build and delivery pipeline:** how to run, test, build and deploy it, read
   from the CI workflows, scripts and infrastructure files.
6. **Code map:** the main folders and what lives in each.
7. **History:** the project's story from its commits, pull requests, issues and
   releases: the phases it went through and the main features, each with its commits.
8. **Problems and root causes:** the problems the project ran into, found from fix
   and revert commits and the issues they close. For each one: what went wrong,
   the root cause, how it was fixed and what changed afterwards, with links to the
   commits. Each one is marked as confirmed (an issue or commit says so) or inferred.
9. **Quality signals:** tests, type checks, linting, CI, documentation, license, and
   a warning when something like a committed secrets file is found.
10. **Activity and reach:** traffic, stars, commit rhythm and response times, from
   the data GitPulse already keeps.
11. **Next steps:** three to five concrete improvements.

**How it works**
- Code does the counting and the fact finding; AI only reads and writes. A scan
  fetches the file tree (one call), the files that describe the project (README,
  manifests, Dockerfiles, CI workflows, infrastructure, configuration) and the
  commit history with pull requests, closed issues and releases. Rules detect the
  stack and pick the 20–30 most telling source files, plus the diffs of the main
  fix commits. Generated files, lockfiles, vendored code and binaries are skipped.
- One AI request writes the report as structured sections, so every claim can
  cite a file or a commit and the page can link to it. Very large repositories are
  covered in part, and the report says so.
- One report is kept per repository, tagged with the commit it read: analysing
  again does nothing until the code changes. The code itself is never stored.
- Reports run in the background, like syncs, and queue when the day's AI quota
  is used up.
- Private repositories send only figures by default; their code is read only when
  the owner turns that on. The public demo never shows a private repository's report.

**Before it ships:** choose the AI provider and test the quality and cost on real
repositories, set the number of reports per plan per day, and decide on the
diagram library (loaded only on the report page). Until it ships, every mention of
it says "coming soon".

### 6. A GitPulse profile view counter
Profile views are read today from the komarev badge in a profile README, once a
day. A GitPulse-hosted badge would give hourly counts, unique visitors and
referrers, without a third party. It means serving an image endpoint and counting
hits cheaply.

---

## Platform and infrastructure

### 7. Terraform for everything
The backend is described in `template.yaml` (AWS SAM). Everything else (the Vercel
project, MongoDB Atlas, Firebase, the GitHub OAuth apps, environment secrets and
DNS) is configured by hand. Move it to Terraform so every environment is built from
the same files, a new environment takes one command, and every change is reviewed in a
pull request. Import the existing resources first (`terraform import`), keep state
remote (S3 with locking), then decide whether the Lambda functions stay in SAM.

### 8. A GitHub OAuth app per environment
GitHub keeps a limited number of tokens per user for each OAuth app, so connecting
repeatedly in one environment can invalidate the token another environment holds.
Give each environment, local development included, its own GitHub OAuth app and
its own Firebase project.

### 9. Check deploy settings against the template
Add a CI step that compares the deploy configuration's parameter names with
`template.yaml`, so a renamed or removed parameter fails early with a clear message.
Then drop the parameters the template keeps only for older configurations
(`AllowedEmails`, the `Smtp*` group, `NotifyEmails`).

### 10. Keep GitHub Actions current
Move `actions/checkout` and `actions/setup-python` to the releases built for
Node.js 24, ahead of GitHub retiring the Node.js 20 runtime.

---

## Security

### 11. Content-Security-Policy
Add a CSP in `frontend/vercel.json`: `default-src 'self'`, plus Firebase and Google
sign-in, GitHub avatars and the payment gateways' checkout scripts. Ship it as
`Content-Security-Policy-Report-Only` first, then enforce it.

### 12. API reachable only through the app
The browser calls the API through the frontend's own origin. Have that proxy add a
secret header and have the API require it (payment webhooks excepted). Client IPs
then come only from the trusted proxy hop.

### 13. Read-only access to GitHub
GitHub only shares repository traffic with OAuth apps through the broad `repo`
scope. A GitHub App with read-only permissions (Administration: read, Metadata,
Contents: read) gives the same data with no write access at all.

### 14. Token key rotation
Encrypt GitHub tokens with `MultiFernet([new, old])` and re-encrypt on read, so the
encryption key can be rotated without everyone reconnecting GitHub.

### 15. Your data, your control
- Disconnecting GitHub also revokes the grant at GitHub, not only the stored token.
- A "Delete my account and data" button: the Firebase user, the user record, and
  any synced data not shared with another account.
- An audit trail of admin actions (plan changes, sign-outs, password changes).

---

## Performance and scale

### 16. Cache the public demo
Demo data changes only when the demo account syncs. Serve `/demo/api/*` with
`Cache-Control: public, s-maxage=300, stale-while-revalidate=600` so the edge
answers most requests, and rate-limit it per IP.

### 17. Lighter syncs
- Contributions: fetch the current and previous year on each sync and the full
  history once a week, instead of every year every time.
- Repositories: fetch details only for repositories pushed since the last sync;
  fetch traffic once a day.
- Stars: store a snapshot only when the count changes.
- Followers: store follow-back counts at sync time instead of computing them on
  each request, for accounts with very large audiences.

### 18. Smaller downloads and packages
- Load the Firebase SDK lazily on the landing page, which only needs to know
  whether someone is signed in (about 80–100 kB less on a first visit).
- Ship only production dependencies in the Lambda package (`uvicorn[standard]` and
  `apscheduler` are for local runs).

### 19. More precise usage figures
Count active time from the presence check-in and user-initiated requests only (not
background polling), and record each 2-minute block once per session even when
several requests arrive together.

---

## Developer growth

GitPulse keeps history GitHub throws away. These items turn that history into
reasons to come back and something worth sharing, starting with
[Year in Pulse](delivered.md#year-in-pulse). The rule for all of them: nothing
about an account is public unless its owner switches it on.

### 20. README stat badges
Live badges for a profile or repository README: stars gained this month,
followers, repository views, longest streak. Served as cached SVGs from stored
figures, so a busy README costs no GitHub calls. Each badge links back to
GitPulse.

### 21. Public profiles (opt-in)
A shareable page per account, off by default, showing only the sections its owner
picks (for example the archetype, streak and star growth, never private
repositories). Gives Year in Pulse and badges somewhere to link to.

### 22. Compare your own repositories
Two or three of your repositories side by side: views, clones, stars and
contributors over the same period, to see what actually draws people in.

### 23. Weekly digest
A short email each week: new stars and followers, traffic peaks, the repository
that grew most. Needs an email provider and an unsubscribe link on every message;
sent only to accounts that opt in.

### 24. Milestone alerts
A note when a repository passes a star milestone (100, 500, 1,000), a traffic
spike starts, or a streak is about to end. In-app first, then by email with the
digest.

### 25. Friend comparison and leaderboards (opt-in)
Compare growth with friends who also opted in, and optional leaderboards (by
language or country) built only from public profiles. Ranked on growth, not raw
totals, so newer developers can place.

### 26. An AI growth coach
Plain-language suggestions from your own history: which repositories are gaining
attention, when your audience is most active, what changed before a spike. Builds
on the [AI repository reports](#5-ai-repository-reports).

**Storage:** daily figures for many accounts add up. Badges and leaderboards read
from summaries kept per account, not from raw daily rows, so storage grows with
accounts rather than with days.

---

## Experience and polish

- **Visual smoothness:** lighter blur on the sticky top bar and the mobile menu;
  animate the contribution heatmap per column instead of per cell.
- **Page titles:** a title per page ("Audience · GitPulse") so tabs and history are
  easy to tell apart; `robots.ts` and an Open Graph image.
- **Accessibility:** build the mobile menu on the dialog primitive (focus trap,
  `aria-modal`); show a hint when a wide table scrolls sideways.
- **Privacy:** keep admin data (Metrics, Sessions) out of the browser's saved cache.
- **Traffic:** mark today's traffic as pending until GitHub reports it.
- **Device check:** review the error, empty and very-large-data states on desktop
  and phone.
