"""Star history from before GitPulse started watching.

Stars are snapshotted on every sync, so without help a new user's star chart starts
flat on the day they connected. GitHub keeps when each current stargazer starred a
repository; from that, one cumulative point per day is written into star_snapshots
for the days before the first real snapshot, marked `backfilled`. The trend charts
and the repository drawer then read one continuous history.

Done once per repository. Repositories with more than MAX_STARS stars are skipped
(one request per 100 stars). People who starred and later un-starred aren't in
GitHub's list, so old totals can read slightly low.
"""

import logging
from collections import Counter
from datetime import datetime, time, timedelta, timezone

from ..tenant import tenant_db as get_db
from .github_service import fetch_stargazer_dates

log = logging.getLogger(__name__)

MAX_STARS = 4000


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def backfill_points(dates: list[str], before: datetime) -> list[dict]:
    """Cumulative stars per day for the days before `before`'s date, starting with
    a zero the day before the first star."""
    first_day = _aware(before).date()
    days = sorted(
        d for d in (datetime.fromisoformat(x.replace("Z", "+00:00")).date() for x in dates)
        if d < first_day
    )
    if not days:
        return []
    per_day = Counter(days)
    points, total = [], 0
    start = days[0] - timedelta(days=1)
    points.append((start, 0))
    for day in sorted(per_day):
        total += per_day[day]
        points.append((day, total))
    return [
        {"stars": n, "captured_at": datetime.combine(d, time(23, 59, 59), timezone.utc), "backfilled": True}
        for d, n in points
    ]


def backfill_star_history() -> dict:
    db = get_db()
    snaps = db["star_snapshots"]
    filled = skipped = 0
    for r in db["repo_snapshots"].find({"stars": {"$gt": 0}}, {"_id": 0, "name": 1, "full_name": 1, "stars": 1}):
        name = r["name"]
        if snaps.find_one({"repo": name, "backfilled": True}, {"_id": 1}):
            continue  # already done
        first = snaps.find_one({"repo": name, "backfilled": {"$ne": True}}, {"stars": 1, "captured_at": 1},
                               sort=[("captured_at", 1)])
        if not first or not first.get("stars"):
            continue  # watched since before its first star: the snapshots have it all
        if r["stars"] > MAX_STARS or not r.get("full_name"):
            skipped += 1
            continue
        try:
            dates = fetch_stargazer_dates(r["full_name"], max_pages=MAX_STARS // 100)
        except Exception:
            log.warning("Could not read stargazers of %s.", name, exc_info=True)
            continue
        if dates is None:
            skipped += 1
            continue
        points = backfill_points(dates, first["captured_at"])
        if not points:
            # Nobody who still stars it did so before tracking began. Leave a
            # marker so the repository isn't fetched again.
            points = [{"stars": first["stars"], "captured_at": _aware(first["captured_at"]) - timedelta(days=1),
                       "backfilled": True}]
        snaps.insert_many([{**p, "repo": name} for p in points])
        filled += 1
    return {"star_history_filled": filled, "star_history_skipped": skipped}


def compact_star_history(db, apply: bool = False) -> dict:
    """One-time cleanup for history written before stars were stored per change:
    syncs used to add a row per repository every time, mostly repeating the count.

    For every account: first note each day a sync ran (sync_days, which insights
    read instead), then keep one row per stretch of an unchanged count, with
    `seen_until` set to the last time it was seen, and delete the repeats.
    Backfilled history is left alone. Safe to run again. With apply=False it only
    counts what it would do. Works on the raw database, across accounts."""
    snaps = db["star_snapshots"]
    q = {"backfilled": {"$ne": True}, "owner_id": {"$exists": True}}
    days: set[tuple] = set()
    runs: dict[tuple, list] = {}
    for d in snaps.find(q, {"owner_id": 1, "repo": 1, "stars": 1, "captured_at": 1, "seen_until": 1}).sort(
            [("owner_id", 1), ("repo", 1), ("captured_at", 1), ("_id", 1)]):
        for at in (d.get("captured_at"), d.get("seen_until")):
            if at is not None:
                days.add((d["owner_id"], at.date().isoformat()))
        runs.setdefault((d["owner_id"], d["repo"]), []).append(d)

    extend: list[tuple] = []  # (kept row's _id, seen_until)
    drop: list = []
    for docs in runs.values():
        head = None
        for d in docs:
            if head is not None and d["stars"] == head["stars"]:
                drop.append(d["_id"])
                last = d.get("seen_until") or d["captured_at"]
                head["_until"] = max(head["_until"], last)
                continue
            if head is not None and head["_until"] != head["_orig"]:
                extend.append((head["_id"], head["_until"]))
            head = {**d, "_orig": d.get("seen_until") or d["captured_at"]}
            head["_until"] = head["_orig"]
        if head is not None and head["_until"] != head["_orig"]:
            extend.append((head["_id"], head["_until"]))

    result = {"rows": sum(len(v) for v in runs.values()), "delete": len(drop), "extend": len(extend),
              "sync_days": len(days)}
    if not apply:
        return result
    # Days first: once the repeats are gone, sync_days is the only record of them.
    for owner, day in days:
        db["sync_days"].update_one({"owner_id": owner, "day": day}, {"$set": {"day": day}}, upsert=True)
    for _id, until in extend:
        snaps.update_one({"_id": _id}, {"$set": {"seen_until": until}})
    for i in range(0, len(drop), 1000):
        snaps.delete_many({"_id": {"$in": drop[i:i + 1000]}})
    return result
