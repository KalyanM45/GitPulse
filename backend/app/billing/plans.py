"""Free vs Pro.

            scheduled full sync      hourly follower sync   "Sync now"
    Free    every 24h (default)      no                     once per 24h
    Pro     every 6h  (default)      yes                    any time

Admins are always Pro, and so is anyone an admin has given Pro to (pro_granted,
set on the Access page). With billing switched off (BILLING_ENABLED=false)
everyone is: the app then behaves exactly as it did before plans existed.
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


def is_pro(user: dict) -> bool:
    if not config.BILLING_ENABLED:
        return True
    if access.is_admin(user.get("email", "")):
        return True
    if user.get("pro_granted"):
        return True
    return billing_grants_pro(user.get("billing"))


def plan_of(user: dict) -> str:
    return "pro" if is_pro(user) else "free"


def sync_interval(user: dict) -> timedelta:
    hours = config.PRO_SYNC_INTERVAL_HOURS if is_pro(user) else config.FREE_SYNC_INTERVAL_HOURS
    return timedelta(hours=hours)


def last_synced_at(user_id) -> datetime | None:
    doc = database.get_db()["meta"].find_one({"_id": f"sync:{user_id}"}, {"last_sync_at": 1})
    return _aware((doc or {}).get("last_sync_at"))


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
