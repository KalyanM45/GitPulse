"""When each GitHub account syncs on its own.

Every plan repeats on a fixed cycle, counted from 00:00 IST (India Standard Time,
UTC+5:30, no daylight saving):

    Pro Max   every 12 hours   144 five-minute places in the cycle
    Pro       every 24 hours   288
    Free      every 48 hours   576

Each GitHub account gets a fixed place (an offset into its plan's cycle) when it
first appears: the least-used place, earliest first, so the first account syncs
at 00:00 IST, the next at 00:05, and so on. Once every place is taken, new
accounts share the emptiest ones, and places freed by people who leave are used
again. The place is a start time, not a time limit: a sync may run as long as it
needs (up to the worker's 15 minutes), and several run side by side.

The dispatcher (`dispatch`, every 5 minutes) starts the syncs that are due:
Pro Max first, then Pro, then Free, and never more than MAX_RUNNING at once, so
the database and GitHub aren't flooded. Anything that doesn't fit stays due and
starts on the next run, still in plan order.

Correctness:
  - Each account's next sync time (`next_at`) is stored, with an index, so a run
    reads only what's due rather than every account.
  - A due sync is claimed by moving `next_at` on with a conditional update: only
    the run that still sees the old value wins, so two overlapping runs can't
    start the same account. The sync job itself has its own lock (sync_runner).
  - The next time is the next place in the cycle after now, never "finish time
    plus the interval", so times don't drift and a missed run isn't replayed.
  - A scheduled sync that fails (not a revoked token) is tried once more after
    RETRY_AFTER, instead of waiting a whole cycle.
  - Plans and members are reconciled hourly: an upgrade moves the account to the
    new plan's cycle, and accounts nobody uses any more are dropped. An account
    that never synced, or whose data is older than its plan allows, is due at
    once rather than at its place.

Times are stored as moments (MongoDB keeps UTC instants); IST only decides where
the cycles start and how the schedule is described.
"""

import logging
import os
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from . import database, metrics
from .billing import plans

log = logging.getLogger(__name__)

IST = ZoneInfo("Asia/Kolkata")
SLOT = timedelta(minutes=5)
# 00:00 IST on a fixed day: every cycle is counted from here. 48-hour cycles stay
# 48 hours across month ends (no calendar-date rules).
ANCHOR = datetime(2026, 1, 1, tzinfo=IST)
# Each plan's cycle is its sync interval, set in billing/plans.py.
PERIOD = {p: timedelta(hours=plans.LIMITS[p]["sync_every_hours"]) for p in plans.PLANS}
_RANK = {plans.PRO_MAX: 0, plans.PRO: 1, plans.FREE: 2}

# Syncs allowed to run at once (scheduled and on-demand together).
MAX_RUNNING = int(os.getenv("SYNC_MAX_RUNNING", "10"))
RETRY_AFTER = timedelta(minutes=30)
# A sync that finished this shortly before its place counts for it (someone
# pressed Sync now at 11:50; the 12:00 sync needn't repeat it).
FRESH = timedelta(minutes=30)


def _col():
    return database.get_db()["sync_schedule"]


def _aware(dt: datetime | None) -> datetime | None:
    if dt is not None and dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def _now(now: datetime | None) -> datetime:
    return (_aware(now) or datetime.now(timezone.utc)).astimezone(timezone.utc)


def period(plan: str) -> timedelta:
    return PERIOD.get(plan, PERIOD[plans.FREE])


def places(plan: str) -> int:
    return int(period(plan) / SLOT)


def occurrence_after(plan: str, offset: int, t: datetime) -> datetime:
    """The first time strictly after t that this place in the plan's cycle comes round."""
    p = period(plan)
    first = ANCHOR + offset * SLOT
    t = _now(t)
    if t < first:
        return first.astimezone(timezone.utc)
    cycles = (t - first) // p + 1
    return (first + cycles * p).astimezone(timezone.utc)


def describe(plan: str, offset: int) -> str:
    """The place as people read it, in IST: "06:05 IST" or "day 2, 06:05 IST"."""
    at = ANCHOR + offset * SLOT
    clock = at.strftime("%H:%M IST")
    if plan == plans.PRO_MAX:
        hours = ", ".join((at + i * period(plan)).strftime("%H:%M") for i in range(timedelta(days=1) // period(plan)))
        return f"{hours} IST"
    if plan == plans.FREE:
        return f"every other day at {clock}"
    return f"daily at {clock}"


def _pick_offset(plan: str) -> int:
    """The least-used place in this plan's cycle, earliest first."""
    used = {d["_id"]: d["n"] for d in _col().aggregate([
        {"$match": {"plan": plan}},
        {"$group": {"_id": "$offset", "n": {"$sum": 1}}},
    ])}
    return min(range(places(plan)), key=lambda i: (used.get(i, 0), i))


def account_plan(users: list[dict]) -> str:
    """An account syncs as often as the best plan among the people using it."""
    return plans.best(*(plans.plan_of(u) for u in users))


def ensure(data_id, plan: str, now: datetime | None = None) -> dict:
    """This account's schedule, created or moved to `plan`'s cycle if needed."""
    now = _now(now)
    doc = _col().find_one({"_id": data_id})
    if doc and doc.get("plan") == plan:
        return doc
    offset = _pick_offset(plan)
    # Never synced, or older than this plan allows (new account, an upgrade, or
    # data from before the schedule existed): due now. Otherwise its next place.
    last = plans.last_synced_at(data_id)
    stale = last is None or last < now - period(plan)
    nxt = now if stale else occurrence_after(plan, offset, now)
    fields = {"plan": plan, "offset": offset, "next_at": nxt, "updated_at": now}
    _col().update_one({"_id": data_id}, {"$set": fields, "$unset": {"retry_at": ""}}, upsert=True)
    if doc:
        log.info("Moved account %s from %s to %s (offset %d).", data_id, doc.get("plan"), plan, offset)
    return {"_id": data_id, **fields}


def for_user(user: dict, now: datetime | None = None) -> dict:
    """The schedule of this user's GitHub account (its best plan among its users)."""
    from .github_account import account_id, users_of_account

    data_id = account_id(user)
    users = users_of_account(data_id) or [user]
    return ensure(data_id, account_plan(users), now)


def public(doc: dict) -> dict:
    plan = doc["plan"]
    return {
        "plan": plan,
        "every_hours": int(period(plan).total_seconds() // 3600),
        "next_at": _aware(doc["next_at"]).isoformat(),
        "retry_at": _aware(doc["retry_at"]).isoformat() if doc.get("retry_at") else None,
        "place": describe(plan, doc["offset"]),
    }


def mark_retry(data_id, now: datetime | None = None) -> None:
    """A scheduled sync failed: try once more after RETRY_AFTER (unless the next
    regular sync comes first)."""
    at = _now(now) + RETRY_AFTER
    _col().update_one({"_id": data_id, "next_at": {"$gt": at}}, {"$set": {"retry_at": at}})


def reconcile(now: datetime | None = None) -> dict:
    """Give every synced account a schedule on its current plan, and drop the
    schedules of accounts nobody syncs any more."""
    from .github_account import iter_accounts

    now = _now(now)
    seen, moved = [], 0
    for users, tenants in iter_accounts():
        data_id = tenants[0].user_id
        seen.append(data_id)
        before = _col().find_one({"_id": data_id}, {"plan": 1})
        plan = account_plan(users)
        ensure(data_id, plan, now)
        moved += bool(before and before.get("plan") != plan)
    dropped = _col().delete_many({"_id": {"$nin": seen}}).deleted_count
    return {"accounts": len(seen), "moved": moved, "dropped": dropped}


def _next_for_claim(doc: dict, now: datetime) -> dict:
    """What to set when claiming this due entry."""
    nxt = _aware(doc["next_at"])
    if nxt <= now:
        return {"next_at": occurrence_after(doc["plan"], doc["offset"], now)}
    return {"next_at": nxt}  # a retry: the regular time stays


def dispatch(now: datetime | None = None) -> dict:
    """Start the due syncs, highest plan first, within MAX_RUNNING."""
    from .github_account import tenants_for_account
    from .services import sync_runner

    now = _now(now)
    sync_runner.reap_stalled_jobs()
    # Hourly, or whenever there's nothing scheduled yet (a fresh database).
    if now.minute < 5 or not _col().find_one({}, {"_id": 1}):
        log.info("Schedule reconciled: %s", reconcile(now))

    due = list(_col().find({"$or": [{"next_at": {"$lte": now}}, {"retry_at": {"$lte": now}}]}))
    due.sort(key=lambda d: (_RANK.get(d["plan"], 9), _aware(d["next_at"])))

    room = MAX_RUNNING - database.get_db()["sync_jobs"].count_documents({"status": "running"})
    counts = {"started": 0, "fresh": 0, "running": 0, "no_token": 0, "waiting": 0, "lost": 0}
    for doc in due:
        if room <= 0:
            counts["waiting"] += 1
            continue
        retrying = _aware(doc["next_at"]) > now
        # The claim: only this run moves next_at from the value it read.
        claimed = _col().update_one(
            {"_id": doc["_id"], "next_at": doc["next_at"], "retry_at": doc.get("retry_at")},
            {"$set": _next_for_claim(doc, now), "$unset": {"retry_at": ""}},
        ).modified_count
        if not claimed:
            counts["lost"] += 1  # another run took it
            continue
        last = plans.last_synced_at(doc["_id"])
        if not retrying and last and last >= _aware(doc["next_at"]) - FRESH:
            counts["fresh"] += 1
            continue
        tenants = tenants_for_account(doc["_id"])
        if not tenants:
            counts["no_token"] += 1  # everyone must reconnect; tried again next cycle
            continue
        if sync_runner.start_job(tenants[0], trigger="retry" if retrying else "scheduled"):
            counts["started"] += 1
            room -= 1
        else:
            counts["running"] += 1  # already syncing (someone pressed Sync)
    if counts["waiting"]:
        metrics.emit(SyncWaiting=counts["waiting"])
    log.info("Dispatch: %s", counts)
    return counts
