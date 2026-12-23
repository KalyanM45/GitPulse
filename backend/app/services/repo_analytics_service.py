"""Everything the repository page shows for one repository, over a chosen range.

Read-only, from what syncs already store (no GitHub calls). It follows the same
rules as the dashboard trends (insights_service), whose helpers it reuses:

- a day no sync came near is "not recorded" (None), never 0 views;
- days before the repository was created are not counted;
- a comparison with the previous period is left out when either period is too
  incompletely recorded to compare.
"""

from collections import defaultdict
from datetime import timedelta

from ..tenant import tenant_db as get_db
from . import insights_service as ins
from .repo_service import get_star_history


def _weekday_views(days: list[dict]) -> dict:
    """Average views per weekday over the recorded days (index 0 = Sunday), and the
    busiest weekday, when there were any views at all. Today is left out: GitHub
    hasn't counted all of it yet, so it would drag its weekday down."""
    today = ins._today().isoformat()
    sums, counts = [0] * 7, [0] * 7
    for d in days:
        if d["views"] is None or d["date"] == today:
            continue
        i = (ins._as_date(d["date"]).weekday() + 1) % 7  # Monday=0 -> Sunday=0
        sums[i] += d["views"]
        counts[i] += 1
    avg = [round(s / c, 1) if c else 0 for s, c in zip(sums, counts)]
    busiest = max(range(7), key=lambda i: avg[i]) if any(avg) else None
    return {"avg": avg, "busiest": busiest}


def _standing(db, name: str, first: str, last: str) -> dict:
    """Where this repository's views in the range rank among the account's."""
    totals: dict[str, int] = defaultdict(int)
    for r in db["traffic_daily"].aggregate([
        {"$match": {"date": {"$gte": first, "$lte": last}}},
        {"$group": {"_id": "$repo", "views": {"$sum": "$views"}}},
    ]):
        totals[r["_id"]] = r.get("views") or 0
    mine = totals.get(name, 0)
    viewed = [v for v in totals.values() if v > 0]
    everyone = sum(viewed)
    return {
        "rank": (1 + sum(v > mine for v in viewed)) if mine else None,
        "repos_viewed": len(viewed),
        "share": round(mine / everyone, 4) if everyone else None,
    }


def _iso(v):
    return v.isoformat() if hasattr(v, "isoformat") else v


def get_repo_analytics(name: str, days: int = 0) -> dict | None:
    db = get_db()
    repo = db["repo_snapshots"].find_one({"name": name}, {"_id": 0, "owner_id": 0})
    if not repo:
        return None

    today = ins._today()
    sync_days = ins._sync_days(db)
    created = ins._as_date(repo.get("created_at"))

    if days:
        start = today - timedelta(days=days - 1)
        prev = ins._span(start - timedelta(days=days), start - timedelta(days=1))
    else:
        # Everything recorded: from the first sync or the oldest stored traffic.
        earliest = (db["traffic_daily"].find_one({}, {"date": 1}, sort=[("date", 1)]) or {}).get("date")
        firsts = [d for d in (sync_days[0] if sync_days else None, ins._as_date(earliest)) if d]
        start = min(firsts or [today])
        if created and created > start:
            start = min(created, today)
        prev = []
    span = ins._span(start, today)
    bucket = ins._bucket_days(len(span))

    traffic, _ = ins._traffic(db, span, prev, sync_days, repo=name, floor=created)
    traffic["buckets"] = ins._traffic_buckets(traffic["days"], bucket)
    recorded = [d for d in traffic["days"] if d["views"] is not None]
    traffic["views_uniques"] = sum(d["views_uniques"] or 0 for d in recorded)
    traffic["clones_uniques"] = sum(d["clones_uniques"] or 0 for d in recorded)

    star_series, gained = ins._stars(db, span, {name: repo})

    waiting = list(db["attention_items"].find({"repo": name}, {"_id": 0, "owner_id": 0})
                   .sort("waiting_since", 1).limit(100))
    for it in waiting:
        for k in ("created_at", "waiting_since"):
            it[k] = _iso(it.get(k))
    for k in ("synced_at", "health_synced_at"):
        if k in repo:
            repo[k] = _iso(repo[k])

    return {
        "range": {"days": days, "start": start.isoformat(), "end": today.isoformat(), "bucket_days": bucket},
        "repo": repo,
        "traffic": traffic,
        "stars": {
            "series": star_series,
            "gained": gained.get(name, 0),
            "total": repo.get("stars") or 0,
        },
        # The whole star history (backfilled from stargazer dates where possible),
        # not only the range: how a repository got here is the point of the chart.
        "star_history": get_star_history(name),
        "weekday_views": _weekday_views(traffic["days"]),
        "standing": _standing(db, name, span[0].isoformat(), span[-1].isoformat()),
        "waiting": waiting,
        "last_sync": sync_days[-1].isoformat() if sync_days else None,
    }
