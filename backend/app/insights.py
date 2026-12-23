"""Usage figures for the admin console's Sessions tab.

Built from three collections:
  sessions  one per sign-in on one device (who, device, when, active minutes)
  activity  one per person per day: the 2-minute blocks they used the app in
  users     accounts (created_at, last_seen_at as a fallback)

With include_shared, visits to shared pages of tracked profiles are added
(share_sessions, share_activity; see share_sessions.py), one row per profile,
named "@login".

Days and hours are in the viewer's time zone (`tz`, minutes east of UTC), so a
day on the chart is the admin's own day, not a UTC one.
"""

from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone

from . import access, database, share_sessions
from .auth import sessions
from .auth.sessions import SLOT, SLOT_MINUTES, aware

# What each collection holds, for the "what we track" list. Unknown ones are
# still counted, just without a description.
COLLECTIONS = {
    "users": "Accounts: email, GitHub link, plan",
    "sessions": "Sign-ins, one per device (ended ones included, so their tokens stay refused)",
    "activity": "Minutes used, per person per day",
    "share_sessions": "Shared-page visits, one per browser that opened a link",
    "share_activity": "Minutes on shared pages, per tracked profile per day",
    "tracked_profiles": "Tracked profiles and their shared links",
    "usage_totals": "All-time sessions, minutes and days used, per person (never cleared)",
    "session_cutoffs": "\"Sign out everywhere\" times",
    "pro_grants": "Pro plans given by an admin",
    "sync_jobs": "GitHub sync runs",
    "github_accounts": "Linked GitHub accounts",
    "repo_snapshots": "Repository stats, per sync",
    "traffic_daily": "Repository views and clones, per day",
    "star_snapshots": "Star counts, per repository, one row per change",
    "stargazer_lists": "Who stars each repository now, one row per repository",
    "star_events": "Stars taken back, one row per person",
    "sync_days": "Days a repository sync ran",
    "follower_snapshots": "Followers, per sync",
    "following_snapshots": "Following, per sync",
    "follower_events": "Follows and unfollows",
    "contributions": "Contribution calendar",
    "contribution_repos": "Contributions per repository, last 12 months",
    "profile_views": "Profile views, read daily from the README counter",
    "attention_items": "Issues and pull requests waiting for a reply",
    "meta": "Last sync times",
    "rate_limits": "API rate-limit counters",
    "email_log": "Emails sent from the console",
    "error_events": "Errors people ran into, one per time it happened",
    "error_groups": "Errors marked as fixed",
    "admin_actions": "What admins did in the console",
    "sync_runs": "Sync history, last 90 days",
    "sync_schedule": "When each account syncs next",
    "email_contacts": "People invited, and who unsubscribed",
}


def _local(dt: datetime, tz: timedelta) -> datetime:
    return aware(dt) + tz


def _first_day(db, tz: timedelta, today: date) -> date:
    """The first local day with any record: the start of "all time"."""
    days = []
    a = db["activity"].find_one({}, {"day": 1}, sort=[("day", 1)])
    if a:
        days.append(date.fromisoformat(a["day"]))
    s = db["sessions"].find_one({"signed_in_at": {"$ne": None}}, {"signed_in_at": 1}, sort=[("signed_in_at", 1)])
    if s:
        days.append(_local(s["signed_in_at"], tz).date())
    return min(days, default=today)


def compute(days: int, include_admins: bool, tz_minutes: int, include_shared: bool = False) -> dict:
    """`days` = 0: all time, from the first day anything was recorded."""
    db = database.get_db()
    now = datetime.now(timezone.utc)
    tz = timedelta(minutes=tz_minutes)
    today = _local(now, tz).date()
    all_time = days == 0
    if all_time:
        days = (today - _first_day(db, tz, today)).days + 1
    first_day = today - timedelta(days=days - 1)
    # Local midnight at the start of the period, in UTC.
    since = datetime.combine(first_day, datetime.min.time(), timezone.utc) - tz
    window = max(days, 30)  # DAU/WAU/MAU always need the last 30 days

    admins = access.admin_emails()

    def keep(email: str) -> bool:
        return include_admins or email not in admins

    # ── Sessions: one row per sign-in. "replaced" ones were the same browser
    # signing in again (e.g. the GitHub popup), so they aren't counted.
    sess = [s for s in db["sessions"].find({}, {
        "uid": 1, "email": 1, "signed_in_at": 1, "last_seen_at": 1, "ended_at": 1,
        "ended_by": 1, "active_slots": 1, "user_agent": 1,
    }) if s.get("ended_by") != "replaced"]
    shared_labels: set[str] = set()
    if include_shared:
        # A shared-page visit reads as a session that starts when the link is
        # first opened in that browser and is never signed out.
        for v in db["share_sessions"].find({}, {
            "login": 1, "first_seen_at": 1, "last_seen_at": 1, "active_slots": 1, "user_agent": 1,
        }):
            name = share_sessions.label(v.get("login", ""))
            shared_labels.add(name)
            sess.append({"email": name, "signed_in_at": v.get("first_seen_at"), "last_seen_at": v.get("last_seen_at"),
                         "ended_at": None, "active_slots": v.get("active_slots"),
                         "user_agent": v.get("user_agent", ""), "shared": True})
    everyones = [s for s in sess if s.get("signed_in_at") and aware(s["signed_in_at"]) >= since]
    in_period = [s for s in everyones if keep(s.get("email", ""))]
    online_cut = now - sessions.ACTIVE_WINDOW

    # The split is always shown, admins included or not.
    sessions_admins = sum(1 for s in everyones if s.get("email", "") in admins)
    sessions_shared = sum(1 for s in everyones if s.get("shared"))
    lengths = [int(s.get("active_slots") or 0) * SLOT_MINUTES for s in in_period if s.get("active_slots")]

    # ── Activity: per person per local day, and per local hour.
    act_from = (first_day if days >= window else today - timedelta(days=window - 1)) - timedelta(days=1)
    minutes_by_email_day: dict[tuple[str, date], int] = defaultdict(int)
    hours = [0] * 24
    day_q = {"day": {"$gte": act_from.isoformat()}}
    activity = list(db["activity"].find(day_q, {"email": 1, "day": 1, "slots": 1}))
    if include_shared:
        activity += [{**a, "email": share_sessions.label(a.get("login", ""))}
                     for a in db["share_activity"].find(day_q, {"login": 1, "day": 1, "slots": 1})]
    for a in activity:
        email = a.get("email", "")
        if not keep(email):
            continue
        start = datetime.fromisoformat(a["day"]).replace(tzinfo=timezone.utc)
        for slot in a.get("slots") or []:
            t = start + slot * SLOT + tz
            minutes_by_email_day[(email, t.date())] += SLOT_MINUTES
            if t.date() >= first_day:
                hours[t.hour] += SLOT_MINUTES

    def active_people(n_days: int) -> int:
        cut = today - timedelta(days=n_days - 1)
        return len({e for (e, d) in minutes_by_email_day if d >= cut})

    period = {k: v for k, v in minutes_by_email_day.items() if k[1] >= first_day}
    minutes_total = sum(period.values())
    person_days = len(period)

    # ── Day by day ──
    per_day_people: dict[date, set] = defaultdict(set)
    per_day_minutes: Counter = Counter()
    for (email, d), m in period.items():
        per_day_people[d].add(email)
        per_day_minutes[d] += m
    per_day_sessions = Counter(_local(s["signed_in_at"], tz).date() for s in in_period)
    daily = []
    for i in range(days):
        d = first_day + timedelta(days=i)
        daily.append({
            "day": d.isoformat(),
            "people": len(per_day_people[d]),
            "minutes": per_day_minutes[d],
            "sessions": per_day_sessions[d],
        })

    # ── People: who's online, last seen, how much they use it ──
    users = {u.get("email", ""): u for u in db["users"].find({}, {
        "email": 1, "created_at": 1, "last_seen_at": 1})}
    by_email: dict[str, list] = defaultdict(list)
    for s in sess:
        by_email[s.get("email", "")].append(s)
    people = []
    for email in set(users) | set(by_email) | shared_labels:
        if not email or not keep(email):
            continue
        mine = by_email.get(email, [])
        open_ = [s for s in mine if not s.get("ended_at")]
        seen = [aware(s["last_seen_at"]) for s in mine if s.get("last_seen_at")]
        if users.get(email, {}).get("last_seen_at"):
            seen.append(aware(users[email]["last_seen_at"]))
        latest = max(mine, key=lambda s: aware(s.get("last_seen_at")) or since, default=None)
        dev = sessions.device((latest or {}).get("user_agent", ""))
        people.append({
            "email": email,
            "admin": email in admins,
            "shared": email in shared_labels,
            "online": any(s.get("last_seen_at") and aware(s["last_seen_at"]) >= online_cut for s in open_),
            "last_seen_at": max(seen).isoformat() if seen else None,
            "devices": len(open_),
            "last_device": f"{dev['browser']} · {dev['os']}" if latest else None,
            "sessions": sum(1 for s in in_period if s.get("email") == email),
            "minutes": sum(m for (e, _), m in period.items() if e == email),
            "active_days": sum(1 for (e, _) in period if e == email),
            "joined_at": aware(users[email]["created_at"]).isoformat()
            if users.get(email, {}).get("created_at") else None,
        })
    people.sort(key=lambda p: (not p["online"], -(datetime.fromisoformat(p["last_seen_at"]).timestamp()
                                                   if p["last_seen_at"] else 0)))

    # ── Devices used in the period ──
    browsers: Counter = Counter()
    systems: Counter = Counter()
    for s in sess:
        if keep(s.get("email", "")) and s.get("last_seen_at") and aware(s["last_seen_at"]) >= since:
            d = sessions.device(s.get("user_agent", ""))
            browsers[d["browser"]] += 1
            systems[d["os"]] += 1

    # ── What's stored ──
    tracked = []
    for name in sorted(db.list_collection_names()):
        tracked.append({"name": name, "count": db[name].estimated_document_count(),
                        "about": COLLECTIONS.get(name, "")})
    tracked.sort(key=lambda t: -t["count"])
    first = db["activity"].find_one({}, {"day": 1}, sort=[("day", 1)])

    new_accounts = sum(1 for e, u in users.items()
                       if keep(e) and u.get("created_at") and aware(u["created_at"]) >= since)

    return {
        "days": days,
        "all_time": all_time,
        "include_admins": include_admins,
        "include_shared": include_shared,
        "totals": {
            "online_now": sum(1 for p in people if p["online"]),
            "open_devices": sum(p["devices"] for p in people),
            "sessions": len(in_period),
            "sessions_admins": sessions_admins,
            "sessions_members": len(everyones) - sessions_admins - sessions_shared,
            "sessions_shared": sessions_shared,
            "minutes": minutes_total,
            "avg_session_minutes": round(sum(lengths) / len(lengths)) if lengths else 0,
            "avg_daily_minutes": round(minutes_total / person_days) if person_days else 0,
            "people_active": len({e for (e, _) in period}),
            "dau": active_people(1),
            "wau": active_people(7),
            "mau": active_people(30),
            "new_accounts": new_accounts,
        },
        "daily": daily,
        "hours": [{"hour": h, "minutes": m} for h, m in enumerate(hours)],
        "browsers": [{"name": k, "count": v} for k, v in browsers.most_common()],
        "systems": [{"name": k, "count": v} for k, v in systems.most_common()],
        "people": people,
        "tracked": tracked,
        "tracking_since": first["day"] if first else None,
    }
