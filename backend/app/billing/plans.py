"""Free vs Pro.

            scheduled full sync      hourly follower sync   "Sync now"
    Free    every 48h (default)      no                     once per 48h
    Pro     every 3h  (default)      yes                    any time

The scheduler runs every 3 hours and starts a full sync for each account that is
due one, judged by its last *full* sync (follower-only syncs don't count).

Admins are always Pro, and so is anyone an admin has given Pro to (pro_granted,
set on the Access page). With billing switched off (BILLING_ENABLED=false)
everyone is: the app then behaves exactly as it did before plans existed.

Pro belongs to one person *and* one GitHub account: the GitHub account they had
connected when they got Pro (or the first one they connect after). It doesn't
follow them to another GitHub account, and it doesn't pass to other people who
connect the same GitHub account (they share its data, not the plan).
"""

from datetime import datetime, timedelta, timezone

from .. import access, config, database
from ..github_account import account_id

# Statuses (normalized, see service.py) under which a subscription grants Pro.
# past_due keeps Pro while the gateway retries a failed renewal.
PRO_STATUSES = {"active", "past_due"}

# Scheduled syncs fire on a fixed timetable, so "every 24h" must still match a
# sync that finished a little under 24h ago, or it would wait for the next slot.
_SLACK = timedelta(hours=1)


def _aware(dt: datetime | None) -> datetime | None:
    if dt is not None and dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def billing_grants_pro(billing: dict | None, now: datetime | None = None) -> bool:
    b = billing or {}
    if b.get("status") in PRO_STATUSES:
        return True
    # Cancelled, but the period already paid for hasn't ended.
    end = _aware(b.get("current_period_end"))
    return b.get("status") == "canceled" and end is not None and end > (now or datetime.now(timezone.utc))


def has_pro_entitlement(user: dict) -> bool:
    """Given or paid for, whichever GitHub account is connected."""
    return bool(user.get("pro_granted")) or billing_grants_pro(user.get("billing"))


def pro_on_other_github(user: dict) -> bool:
    """Entitled to Pro, but it's tied to a GitHub account other than the one
    connected now, so it doesn't apply."""
    bound = user.get("pro_github_id")
    current = (user.get("github") or {}).get("id")
    return bool(bound and current and bound != current and has_pro_entitlement(user))


def is_pro(user: dict) -> bool:
    if not config.BILLING_ENABLED:
        return True
    if access.is_admin(user.get("email", "")):
        return True
    return has_pro_entitlement(user) and not pro_on_other_github(user)


def bind_pro_github(user_id) -> None:
    """Tie this user's Pro to the GitHub account connected now, if it isn't tied
    to one yet (and they have Pro, and a GitHub account connected)."""
    users = database.get_db()["users"]
    user = users.find_one({"_id": user_id}, {"pro_granted": 1, "billing": 1, "github": 1, "pro_github_id": 1})
    gh = (user or {}).get("github") or {}
    if user and gh.get("id") and not user.get("pro_github_id") and has_pro_entitlement(user):
        users.update_one({"_id": user_id, "pro_github_id": {"$exists": False}},
                         {"$set": {"pro_github_id": gh["id"], "pro_github_login": gh.get("login")}})


def plan_of(user: dict) -> str:
    return "pro" if is_pro(user) else "free"


def sync_interval(user: dict) -> timedelta:
    hours = config.PRO_SYNC_INTERVAL_HOURS if is_pro(user) else config.FREE_SYNC_INTERVAL_HOURS
    return timedelta(hours=hours)


def last_synced_at(user_id) -> datetime | None:
    """When this account's data last had a complete (full) sync."""
    doc = database.get_db()["meta"].find_one({"_id": f"sync:{user_id}"}, {"last_full_sync_at": 1})
    return _aware((doc or {}).get("last_full_sync_at"))


def is_due(user: dict, now: datetime | None = None) -> bool:
    """Is a scheduled full sync due for this user?"""
    last = last_synced_at(account_id(user))
    if last is None:
        return True
    return (now or datetime.now(timezone.utc)) - last >= sync_interval(user) - _SLACK


def manual_sync_wait(user: dict, now: datetime | None = None) -> timedelta | None:
    """How long a Free user must wait before "Sync now" works again; None = now."""
    if is_pro(user):
        return None
    last = last_synced_at(account_id(user))
    if last is None:
        return None
    wait = sync_interval(user) - ((now or datetime.now(timezone.utc)) - last)
    return wait if wait > timedelta(0) else None
