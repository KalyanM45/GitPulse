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
