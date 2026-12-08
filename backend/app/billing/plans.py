"""Free, Pro and Pro Max.

              followers & following   repositories (full)   "Sync now"   AI repo analysis
    Free      every 24 hours          every 48 hours        5 a week     no
    Pro       every 12 hours          every 24 hours        3 a day      up to 5 repositories
    Pro Max   every 3 hours           every 24 hours        unlimited    every repository

Repository stats from GitHub are daily, so a full sync more than once a day adds
nothing; follower changes are what a higher plan sees sooner. Followers and
following are always checked together, so the two lists never disagree.

Each GitHub account has its own fixed times in its plan's cycles (schedule.py), as
often as the best plan among the people using it allows. "A day" for the
Sync-now cap is the day in IST (India Standard Time), midnight to midnight; "a
week" runs from Monday 00:00 IST.

Admins are always Pro Max. Everyone else starts on Free. An admin can give
someone Pro or Pro Max without paying (pro_granted, with the tier in
granted_plan; set on the Members page). With billing switched off
(BILLING_ENABLED=false) that is the only way to a paid plan: the plans and their
limits still apply, but nothing can be bought, and the app says paid plans are
coming soon, with an address to ask for one (CONTACT_EMAIL).

A paid or given plan belongs to one person *and* one GitHub account: the GitHub
account they had connected when they got it (or the first one they connect after).
It doesn't follow them to another GitHub account, and it doesn't pass to other
people who connect the same GitHub account (they share its data, not the plan).
"""

from datetime import datetime, timedelta, timezone

from .. import access, config, database
from ..github_account import account_id

FREE, PRO, PRO_MAX = "free", "pro", "pro_max"
PLANS = (FREE, PRO, PRO_MAX)
PAID_PLANS = (PRO, PRO_MAX)
_RANK = {FREE: 0, PRO: 1, PRO_MAX: 2}

# Statuses (normalized, see service.py) under which a subscription grants its plan.
# past_due keeps it while the gateway retries a failed renewal.
PRO_STATUSES = {"active", "past_due"}

# What each plan gets. None = no limit. "Sync now" presses are counted per
# manual_window: "day" (from midnight IST) or "week" (from Monday 00:00 IST).
DAY, WEEK = "day", "week"
LIMITS = {
    FREE:    {"sync_every_hours": 48, "audience_every_hours": 24, "manual_syncs": 5,    "manual_window": WEEK,
              "analysis_repos": 0},
    PRO:     {"sync_every_hours": 24, "audience_every_hours": 12, "manual_syncs": 3,    "manual_window": DAY,
              "analysis_repos": 5},
    PRO_MAX: {"sync_every_hours": 24, "audience_every_hours": 3,  "manual_syncs": None, "manual_window": DAY,
              "analysis_repos": None},
}

# A sync this recent counts as fresh (see is_due).
_SLACK = timedelta(minutes=30)


def _aware(dt: datetime | None) -> datetime | None:
    if dt is not None and dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def _now(now: datetime | None) -> datetime:
    return _aware(now) or datetime.now(timezone.utc)


def best(*plans: str) -> str:
    return max(plans, key=lambda p: _RANK.get(p, 0), default=FREE)


# ── Which plan a subscription or grant gives ────────────────────────────────

def billing_grants_pro(billing: dict | None, now: datetime | None = None) -> bool:
    """Does this subscription grant a paid plan (Pro or Pro Max) right now?"""
    b = billing or {}
    if b.get("status") in PRO_STATUSES:
        return True
    # Cancelled, but the period already paid for hasn't ended.
    end = _aware(b.get("current_period_end"))
    return b.get("status") == "canceled" and end is not None and end > _now(now)


def billing_plan(billing: dict | None, now: datetime | None = None) -> str:
    """The plan a subscription gives: free, pro or pro_max."""
    if not billing_grants_pro(billing, now):
        return FREE
    return PRO_MAX if (billing or {}).get("plan") == PRO_MAX else PRO


def granted_plan(user: dict) -> str:
    """The plan an admin gave this user without paying, if any."""
    if not user.get("pro_granted"):
        return FREE
    return PRO_MAX if user.get("granted_plan") == PRO_MAX else PRO


def entitled_plan(user: dict) -> str:
    """Given or paid for, whichever GitHub account is connected."""
    return best(granted_plan(user), billing_plan(user.get("billing")))


def has_pro_entitlement(user: dict) -> bool:
    return entitled_plan(user) != FREE


def pro_on_other_github(user: dict) -> bool:
    """Entitled to a paid plan, but it's tied to a GitHub account other than the
    one connected now, so it doesn't apply."""
    bound = user.get("pro_github_id")
    current = (user.get("github") or {}).get("id")
    return bool(bound and current and bound != current and has_pro_entitlement(user))


def plan_of(user: dict) -> str:
    # Plans apply whether or not billing is on: with it off, nobody can pay, and
    # Pro or Pro Max comes only from an admin (granted on the Members page).
    if access.is_admin(user.get("email", "")):
        return PRO_MAX
    if pro_on_other_github(user):
        return FREE
    return entitled_plan(user)


def is_pro(user: dict) -> bool:
    """On a paid plan (Pro or Pro Max)."""
    return plan_of(user) != FREE


def limits(plan: str) -> dict:
    return LIMITS.get(plan, LIMITS[FREE])


def bind_pro_github(user_id) -> None:
    """Tie this user's paid plan to the GitHub account connected now, if it isn't
    tied to one yet (and they have one, and a GitHub account connected)."""
    users = database.get_db()["users"]
    user = users.find_one({"_id": user_id},
                          {"pro_granted": 1, "granted_plan": 1, "billing": 1, "github": 1, "pro_github_id": 1})
    gh = (user or {}).get("github") or {}
    if user and gh.get("id") and not user.get("pro_github_id") and has_pro_entitlement(user):
        users.update_one({"_id": user_id, "pro_github_id": {"$exists": False}},
                         {"$set": {"pro_github_id": gh["id"], "pro_github_login": gh.get("login")}})


# ── Scheduled syncs ──────────────────────────────────────────────────────────

def last_synced_at(user_id) -> datetime | None:
    """When this account's data last had a complete (full) sync."""
    doc = database.get_db()["meta"].find_one({"_id": f"sync:{user_id}"}, {"last_full_sync_at": 1})
    return _aware((doc or {}).get("last_full_sync_at"))


def is_due(user: dict, now: datetime | None = None) -> bool:
    """Is this user's data older than their plan's sync interval? (Used when they
    connect GitHub: someone sharing the account may have synced it recently.)
    Regular syncs follow each account's own time instead (schedule.py)."""
    last = last_synced_at(account_id(user))
    if last is None:
        return True
    every = timedelta(hours=limits(plan_of(user))["sync_every_hours"])
    return last < _now(now) - every + _SLACK


# ── Times shown to people ────────────────────────────────────────────────────

def user_zone(user: dict):
    """The time zone this user chose in Settings; IST if none (or an unknown one)."""
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

    try:
        return ZoneInfo(user.get("timezone") or "Asia/Kolkata")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("Asia/Kolkata")


def local_time(user: dict, dt: datetime, with_day: bool = True) -> str:
    """A moment in the user's own time zone: "Dec 7, 6:05 AM IST" (or "6:05 AM IST")."""
    t = _aware(dt).astimezone(user_zone(user))
    clock = t.strftime("%I:%M %p").lstrip("0")
    zone = t.strftime("%Z")
    return (f"{t.strftime('%b')} {t.day}, " if with_day else "") + f"{clock} {zone}"


def next_scheduled_at(user: dict, now: datetime | None = None) -> datetime:
    from .. import schedule

    return _aware(schedule.for_user(user, now)["next_at"])


# ── "Sync now" ───────────────────────────────────────────────────────────────

_IST = timezone(timedelta(hours=5, minutes=30))  # no daylight saving


def _window(user: dict) -> str:
    return limits(plan_of(user))["manual_window"]


def _window_start(window: str, now: datetime | None) -> datetime:
    """When the current day or week began, in IST."""
    t = _now(now).astimezone(_IST).replace(hour=0, minute=0, second=0, microsecond=0)
    return t - timedelta(days=t.weekday()) if window == WEEK else t


def manual_resets_at(user: dict, now: datetime | None = None) -> datetime:
    """When this user's Sync-now count starts again: next midnight IST, or next
    Monday 00:00 IST on a weekly allowance."""
    window = _window(user)
    return _window_start(window, now) + timedelta(days=7 if window == WEEK else 1)


def _period(window: str, now: datetime | None) -> str:
    """The key of the current counting period: "2026-12-08" for a day,
    "week:2026-12-07" (its Monday) for a week. A plan change moves to a different
    key, so the count starts again rather than carrying over."""
    start = _window_start(window, now).strftime("%Y-%m-%d")
    return f"week:{start}" if window == WEEK else start


def manual_syncs_used(user: dict, now: datetime | None = None) -> int:
    m = user.get("manual_syncs") or {}
    return int(m.get("count", 0)) if m.get("period") == _period(_window(user), now) else 0


def manual_syncs_left(user: dict, now: datetime | None = None) -> int | None:
    """Sync-now presses left in this day or week; None = no limit."""
    cap = limits(plan_of(user))["manual_syncs"]
    return None if cap is None else max(0, cap - manual_syncs_used(user, now))


def count_manual_sync(user: dict, now: datetime | None = None) -> bool:
    """Use one of this period's Sync-now presses. False if none are left
    (another request may have used the last one since `user` was read)."""
    cap = limits(plan_of(user))["manual_syncs"]
    if cap is None:
        return True
    if cap < 1:
        return False
    users = database.get_db()["users"]
    period = _period(_window(user), now)
    # A new period starts the count again; otherwise add one while under the cap.
    # Both are conditional updates, so two presses at once can't pass the cap.
    fresh = users.update_one({"_id": user["_id"], "manual_syncs.period": {"$ne": period}},
                             {"$set": {"manual_syncs": {"period": period, "count": 1}}})
    if fresh.modified_count:
        return True
    more = users.update_one({"_id": user["_id"], "manual_syncs.period": period, "manual_syncs.count": {"$lt": cap}},
                            {"$inc": {"manual_syncs.count": 1}})
    return bool(more.modified_count)


def refund_manual_sync(user: dict, now: datetime | None = None) -> None:
    """Give back a press whose sync didn't start (one was already running)."""
    if limits(plan_of(user))["manual_syncs"] is None:
        return
    database.get_db()["users"].update_one(
        {"_id": user["_id"], "manual_syncs.period": _period(_window(user), now), "manual_syncs.count": {"$gt": 0}},
        {"$inc": {"manual_syncs.count": -1}})


def sync_now_blocked(user: dict, now: datetime | None = None) -> dict | None:
    """Why "Sync now" can't run for this user ({code, message}); None = it can."""
    plan = plan_of(user)
    lim = limits(plan)
    if lim["manual_syncs"] == 0:
        return {"code": "sync_not_in_plan", "message": "Your plan doesn't include on-demand syncs."}
    if manual_syncs_left(user, now) == 0:
        cap, weekly = lim["manual_syncs"], lim["manual_window"] == WEEK
        reset = local_time(user, manual_resets_at(user, now), with_day=weekly)
        upsell = {FREE: " Pro gets 3 a day.", PRO: " Pro Max has no limit."}.get(plan, "")
        return {"code": "sync_limit",
                "message": f"You've used {'this week' if weekly else 'today'}'s {cap} on-demand syncs. "
                           f"They reset {'on ' if weekly else 'at '}{reset}, and scheduled syncs keep running."
                           + upsell}
    return None
