# Delivered

Roadmap items that are built and available, with how each one works. Planned work
is in [Future Scope](future-scope.md).

| Item | Where to find it |
|---|---|
| [Display time zone](#display-time-zone) | Settings → General |
| [Each account's own sync time](#each-accounts-own-sync-time) | Settings → Data syncs |
| [Sync history](#sync-history) | Settings → Data syncs |
| [Bug reports and ideas](#bug-reports-and-ideas) | Sidebar → Report an issue |
| [Year in Pulse](#year-in-pulse) | Sidebar → Year in Pulse |
| [Who starred, who unstarred](#who-starred-who-unstarred) | Repositories, and each repository's page |
| [Delete your account](#delete-your-account) | Settings → General |

---

## Display time zone

Every date and time in the app is shown in one time zone, chosen by the person.

- **Default:** the browser's own zone. Nothing is asked up front; Settings →
  General shows the zone in use and the current time there, with a **Change**
  button.
- **Changing it:** a dialog lists every IANA time zone with its current offset and
  full name, searchable by city, region, name or offset ("Tokyo", "GMT+5:30").
  "Use my browser's time zone" returns to the default.
- **Daylight saving** is applied automatically. A zone's offset and abbreviation
  (EST / EDT) follow the date being shown, and "today" / "yesterday" are worked
  out in the chosen zone.
- **Server side:** the choice is stored on the user (`users.timezone`), checked
  against the server's zone database, and limited to 30 changes an hour.
  Messages written by the API, such as when the next sync is, use the same zone.

API: `GET /api/settings`, `PUT /api/settings` with `{ "timezone": "Europe/Berlin" }`
(`null` = browser default; an unknown zone is refused with 422 `unknown_timezone`).

## Each account's own sync times

Automatic syncs are spread across the day instead of all starting together. Each
account has two cycles: a quick followers & following check, and a full sync of
repositories and everything else.

| Plan | Followers & following | Full sync | Places (followers / full) |
|---|---|---|---|
| Free | every 24 hours | every 48 hours | 288 / 576 |
| Pro | every 12 hours | every 24 hours | 144 / 288 |
| Pro Max | every 3 hours | every 24 hours | 36 / 288 |

- **Why two cycles:** followers and following take seconds to check and change
  any time, so they're checked often, always together so both lists match.
  GitHub's repository stats are daily, so a full sync more than once a day adds
  nothing.
- **Follow dates:** GitHub keeps no date for a follow, so a follow or unfollow is
  shown with the date of the check that noticed it, in the person's time zone.

- **Places:** each plan's cycle is divided into 5-minute places, counted from
  00:00 IST. A new account takes the least-used place, earliest first: the first
  Free account syncs at 00:00 IST every other day, the next at 00:05, and so on.
  When every place is taken, accounts share them. Changing plan moves the account
  to the new plan's cycle.
- **Dispatcher:** runs every 5 minutes and starts only the accounts that are due,
  Pro Max first, then Pro, then Free, with at most `SYNC_MAX_RUNNING` (default
  40) running at once. The rest start on the next run.
- **A place sets when a sync starts, not how long it may take.** A large account
  can run well past 5 minutes.
- **Safety:** each due account is claimed with a conditional update before it
  starts, so two runs never start the same account. The next time is the next
  place after now, so a late start never shifts the schedule and missed places
  are not replayed.
- **Edge cases:** a "Sync now" in the 30 minutes before the place counts for it;
  a failed scheduled sync is retried once after 30 minutes (not when GitHub access
  was revoked); an account that has never synced, or whose data is older than its
  plan's interval, syncs at once. A followers & following check is skipped while a
  full sync runs or right after one, and a failed check waits for its next place.

Settings → Data syncs shows both cycles (how often, the set times in the person's
own zone, and the next run) and how many "Sync now" are left (this week on Free, today on Pro).

Details: [Sync engine](../architecture/system-design/sync-engine.md#each-accounts-set-time).

## Sync history

Settings → Data syncs lists every sync of the connected GitHub account from the
last 90 days, newest first.

| Column | Shows |
|---|---|
| When | Start time, in the person's zone |
| Source | **Scheduled** (with "Retry after a failed sync" or "Followers & following" where it applies), **Sync now** (You / Another member), or **First sync** (after connecting GitHub) |
| Status | Done, Failed (with the reason) or Running (updates every 10 seconds) |
| Duration, Repos | How long it took and how many repositories it covered |

- Filter by source: All, Scheduled, or Started by you. The filter runs on the
  server, so it covers the whole history; **Load more** pages back.
- People sharing one GitHub account see each other as "Another member", never by
  name or email.
- Stored in `sync_runs` with a 90-day TTL. No tokens or GitHub responses are kept.

API: `GET /api/settings/activity?limit=30&before=<iso>&source=scheduled|you`.

## Bug reports and ideas

**Report an issue** at the bottom of the sidebar offers two links, both opening
GitHub in a new tab:

- **Report a bug:** a new issue in the GitPulse repository, with a short template
  (what happened, what was expected, the page it happened on) already filled in.
- **Suggest an idea:** a new post in the Ideas category of GitHub Discussions, where
  ideas can be discussed and voted on.

Both are public, so the dialog reminds people not to include private details.

---

## Year in Pulse

A yearly recap as a one-minute vertical video with its own soundtrack, and a
share card. Pick any year with data; the current year shows the year so far.

**Scenes**, each shown only when there is data for it: contributions by month,
the year's calendar and longest streak, the busiest weekday, repository views and
clones, stars gained, followers gained and lost, top languages, and a GitHub
personality (for example The Marathoner, The Star Magnet or The Weekend Builder)
with the reason it was chosen. It plays in the page with a seek bar and mute.

**Soundtrack:** composed from the year itself. The tempo follows how often you
were active, the key follows the personality, a weekend-heavy year gets a
half-time groove, and the arpeggio's energy follows the monthly contributions.
Cuts, count-ups and the personality reveal land on the beat.

**Download and share:** a 1080 × 1920 MP4 (H.264 and AAC where the browser
supports them) for Reels, Shorts, TikTok, Stories and LinkedIn. It is made on the
device, so nothing is uploaded; Share video uses the device's share sheet where
available, otherwise it downloads.

**What GitHub doesn't keep:** GitHub shows traffic for the last 14 days only.
The recap adds up every day GitPulse recorded, and says from which day figures
were tracked when that is after January 1.

**Share card:** a 1080 × 1350 image (LinkedIn, X, Instagram) with the
personality, up to six figures and the year's calendar. It is drawn in the
browser from the recap, so nothing is uploaded; Share uses the device's share
sheet where available, otherwise Download, Copy text, X and LinkedIn.

**How it works:** `GET /api/pulse?year=` builds the recap from stored data, with
the same calculations as the dashboard, and makes no GitHub calls. Responses are
cached privately for five minutes. The demo shows the demo account's recap, with
private repositories left out.

---

## Who starred, who unstarred

**Unstarred:** each full sync compares a repository's stargazers with the last list
and names the people who took their star back, how long they'd had it, and whether
their account is simply gone. On Repositories for all of them, and on each
repository's page. GitHub doesn't record this, so it starts at the first sync.
When nobody has left, it says so and counts the days your stars have stayed.

**Stargazers:** the newest people to star a repository, which of them follow you,
how many also star another of your repositories, and its best day.

**Star history** now covers repositories of any size, and **forks** shows how many
were worked on since. The demo and shared pages show figures, never names.

How it's compared: [sync engine](../architecture/system-design/sync-engine.md).

---

## Delete your account

**Settings → General → Delete account** sets a date 30 days ahead. Syncs stop at
once, you stay signed in, and **Keep my account** takes it back until then. Signing
out never deletes anything.

On the day, the scheduler erases the account: the sign-in, usage, recorded errors and
the GitHub history. History shared with another login on the same GitHub account
stays until that login goes too. A running subscription has to be cancelled first,
and admin accounts can't be deleted here.

The privacy policy, terms and contact pages are linked at the bottom of the landing page.
