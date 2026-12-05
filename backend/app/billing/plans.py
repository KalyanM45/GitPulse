"""Free, Pro and Pro Max.

              scheduled full sync                  "Sync now"     AI repo analysis
    Free      00:00 UTC on even dates (2nd, 4th…)  no             no
    Pro       00:00 and 12:00 UTC                  3 a day        up to 5 repositories
    Pro Max   every 2 hours (00:00, 02:00… UTC)    unlimited      every repository

Paid plans (Pro, Pro Max) also get the hourly follower check.

The scheduler runs every 2 hours, on the hour UTC. A plan's *slots* are the times
above; an account is due a sync when its last full sync finished before the
latest slot of the best plan among its users. "A day" for the Sync-now cap is the
UTC day.

Free's dates are calendar dates, so after a 31st (and at the end of February) the
gap is three days rather than two: 30th → 2nd.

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

# What each plan gets. None = no limit.
LIMITS = {
    FREE:    {"sync_every_hours": 48, "manual_syncs_per_day": 0,    "analysis_repos": 0,    "hourly_followers": False},
    PRO:     {"sync_every_hours": 12, "manual_syncs_per_day": 3,    "analysis_repos": 5,    "hourly_followers": True},
    PRO_MAX: {"sync_every_hours": 2,  "manual_syncs_per_day": None, "analysis_repos": None, "hourly_followers": True},
}

# A sync that finished this shortly before a slot counts for that slot (someone
# pressed Sync now at 11:50; the 12:00 run needn't repeat it).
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

def last_slot(plan: str, now: datetime | None = None) -> datetime:
    """The most recent scheduled sync time of this plan, at or before now."""
    now = _now(now).astimezone(timezone.utc)
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    if plan == PRO_MAX:
        return now.replace(hour=now.hour - now.hour % 2, minute=0, second=0, microsecond=0)
    if plan == PRO:
        return midnight.replace(hour=12) if now.hour >= 12 else midnight
    day = midnight
    while day.day % 2:  # the latest even date
        day -= timedelta(days=1)
    return day


def next_slot(plan: str, now: datetime | None = None) -> datetime:
    """The next scheduled sync time of this plan, after now."""
    now = _now(now).astimezone(timezone.utc)
    step = {PRO_MAX: timedelta(hours=2), PRO: timedelta(hours=12)}.get(plan)
    if step:
        return last_slot(plan, now) + step
    day = last_slot(plan, now) + timedelta(days=1)
    while day.day % 2:
        day += timedelta(days=1)
    return day


def last_synced_at(user_id) -> datetime | None:
    """When this account's data last had a complete (full) sync."""
    doc = database.get_db()["meta"].find_one({"_id": f"sync:{user_id}"}, {"last_full_sync_at": 1})
    return _aware((doc or {}).get("last_full_sync_at"))


def is_due(user: dict, now: datetime | None = None) -> bool:
    """Is a scheduled full sync due for this user?"""
    last = last_synced_at(account_id(user))
    if last is None:
        return True
    return last < last_slot(plan_of(user), now) - _SLACK


# ── "Sync now" ───────────────────────────────────────────────────────────────

def _today(now: datetime | None) -> str:
    return _now(now).astimezone(timezone.utc).strftime("%Y-%m-%d")


def manual_syncs_used(user: dict, now: datetime | None = None) -> int:
    m = user.get("manual_syncs") or {}
    return int(m.get("count", 0)) if m.get("day") == _today(now) else 0


def manual_syncs_left(user: dict, now: datetime | None = None) -> int | None:
    """Sync-now presses left today; None = no limit."""
    cap = limits(plan_of(user))["manual_syncs_per_day"]
    return None if cap is None else max(0, cap - manual_syncs_used(user, now))


def count_manual_sync(user: dict, now: datetime | None = None) -> bool:
    """Use one of today's Sync-now presses. False if none are left (another
    request may have used the last one since `user` was read)."""
    cap = limits(plan_of(user))["manual_syncs_per_day"]
    if cap is None:
        return True
    users = database.get_db()["users"]
    today = _today(now)
    # A new day starts the count again; otherwise add one while under the cap.
    fresh = users.update_one({"_id": user["_id"], "manual_syncs.day": {"$ne": today}},
                             {"$set": {"manual_syncs": {"day": today, "count": 1}}})
    if fresh.modified_count:
        return cap >= 1
    more = users.update_one({"_id": user["_id"], "manual_syncs.day": today, "manual_syncs.count": {"$lt": cap}},
                            {"$inc": {"manual_syncs.count": 1}})
    return bool(more.modified_count)


def refund_manual_sync(user: dict, now: datetime | None = None) -> None:
    """Give back a press whose sync didn't start (one was already running)."""
    if limits(plan_of(user))["manual_syncs_per_day"] is None:
        return
    database.get_db()["users"].update_one(
        {"_id": user["_id"], "manual_syncs.day": _today(now), "manual_syncs.count": {"$gt": 0}},
        {"$inc": {"manual_syncs.count": -1}})


def sync_now_blocked(user: dict, now: datetime | None = None) -> dict | None:
    """Why "Sync now" can't run for this user ({code, message}); None = it can."""
    plan = plan_of(user)
    if plan == FREE:
        when = next_slot(FREE, now).strftime("%b %d, 00:00 UTC").replace(" 0", " ")
        return {"code": "sync_not_in_plan",
                "message": f"Free accounts sync automatically every other day; the next sync is {when}. "
                           "Upgrade to Pro to sync on demand."}
    if manual_syncs_left(user, now) == 0:
        cap = limits(plan)["manual_syncs_per_day"]
        return {"code": "sync_limit",
                "message": f"You've used today's {cap} on-demand syncs. They reset at 00:00 UTC, "
                           "and scheduled syncs keep running. Pro Max has no limit."}
    return None
