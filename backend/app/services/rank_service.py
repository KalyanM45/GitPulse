"""Ranks: where the account stands on GitHub, refreshed by the sync once a day.

GitHub has no rank API, but search counts: the accounts with more followers than
yours, plus one, is your place. The same works for a repository's stars, overall
and in its language, and for a place (country, city) from the profile's location.
Search counts are close, not exact (GitHub caps and caches them).

Searches a day per account: total accounts, followers world / country / region,
and world + language for every public repository with 10+ stars (up to 50;
repositories with the same stars share the count). Search allows 30 a minute;
github_service spaces them out, so 35 repositories take about 2.5 minutes.

Stored per account: the latest figures (`ranks`, one document: kind "latest") and one row a day
(`rank_history`) so the page can show how the places move.
"""

import logging
from datetime import datetime, timedelta, timezone

from ..tenant import tenant_db as get_db
from . import github_service as gh
from . import insights_service as ins
from . import profile_service
from .pulse_extras_service import _places, newest_user_id

log = logging.getLogger(__name__)

REFRESH = timedelta(hours=20)  # once a day, whatever the sync schedule
MIN_REPO_STARS = 10  # below this a repository's rank says little
MAX_REPOS = 50  # two searches each: keeps the daily step to a few minutes
HISTORY_DAYS = 365


def _utc(dt):
    if isinstance(dt, datetime) and dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def _iso(dt):
    dt = _utc(dt)
    return dt.isoformat() if isinstance(dt, datetime) else None


def _eligible() -> dict:
    return {"is_fork": {"$ne": True}, "is_private": {"$ne": True}, "stars": {"$gte": MIN_REPO_STARS}}


def due(now: datetime | None = None) -> bool:
    db = get_db()
    doc = db["ranks"].find_one({"kind": "latest"}, {"fetched_at": 1, "repos": 1}) or {}
    at = _utc(doc.get("fetched_at"))
    # Ranks stored when only the top three repositories were ranked: fill in the rest now.
    if len(doc.get("repos") or []) < min(db["repo_snapshots"].count_documents(_eligible()), MAX_REPOS):
        return True
    return not (isinstance(at, datetime) and (now or datetime.now(timezone.utc)) - at < REFRESH)


def _followers(profile: dict) -> dict | None:
    f = int(profile.get("followers") or 0)
    users = gh.search_count("users", "type:user")
    world = gh.search_count("users", f"type:user followers:>{f}") + 1
    out = {"count": f, "world": world, "users": users, "country": None, "region": None}
    country, region = _places(profile.get("location") or "")
    for key, name in (("country", country), ("region", region)):
        if name:
            q = f'location:"{name}"'
            out[key] = {
                "name": name,
                "rank": gh.search_count("users", f"type:user followers:>{f} {q}") + 1,
                "users": gh.search_count("users", f"type:user {q}"),
            }
    return out


def _repos() -> list[dict]:
    tops = get_db()["repo_snapshots"].find(
        _eligible(), {"_id": 0, "name": 1, "stars": 1, "language": 1}).sort("stars", -1).limit(MAX_REPOS)
    counts: dict[str, int] = {}

    def count(q: str) -> int:  # repositories with the same stars share a search
        if q not in counts:
            counts[q] = gh.search_count("repositories", q)
        return counts[q]

    out = []
    for top in tops:
        stars = int(top["stars"])
        row = {"name": top["name"], "stars": stars, "world": count(f"stars:>{stars}") + 1, "language": None}
        if top.get("language"):
            lang = top["language"].replace('"', "")
            row["language"] = {"name": top["language"], "rank": count(f'language:"{lang}" stars:>{stars}') + 1}
        out.append(row)
    return out


def sync_ranks(force: bool = False) -> dict:
    """The sync's Ranks step: skipped when done in the last 20 hours. Each part
    stands alone: one that fails keeps what was stored before."""
    if not force and not due():
        return {}
    db = get_db()
    old = db["ranks"].find_one({"kind": "latest"}) or {}
    profile = profile_service.get_profile()
    parts = {
        "followers": lambda: _followers(profile),
        "repos": _repos,
        "account": lambda: ({"id": profile["id"], "created_at": profile["created_at"], "newest_id": newest_user_id()}
                            if profile.get("id") and profile.get("created_at") else None),
    }
    out: dict = {}
    for key, part in parts.items():
        try:
            out[key] = part()
        except Exception as e:
            if getattr(getattr(e, "response", None), "status_code", None) == 401:
                raise
            log.warning("Ranks: %s failed.", key, exc_info=True)
            out[key] = old.get(key)
    now = datetime.now(timezone.utc)
    out["fetched_at"] = now
    db["ranks"].update_one({"kind": "latest"}, {"$set": out}, upsert=True)

    f = out.get("followers") or {}
    day = ins._today().isoformat()
    db["rank_history"].update_one({"day": day}, {"$set": {
        "day": day,
        "followers": f.get("count"),
        "world": f.get("world"),
        "users": f.get("users"),
        "country": (f.get("country") or {}).get("rank"),
        "region": (f.get("region") or {}).get("rank"),
        "repos": {r["name"]: r["world"] for r in out.get("repos") or []},
    }}, upsert=True)
    return {"ranks_updated": True}


def get_ranks() -> dict:
    """The page's figures: the latest places and a year of daily history."""
    db = get_db()
    doc = db["ranks"].find_one({"kind": "latest"}) or {}
    since = (ins._today() - timedelta(days=HISTORY_DAYS)).isoformat()
    history = list(db["rank_history"].find({"day": {"$gte": since}}, {"_id": 0, "owner_id": 0}).sort("day", 1))
    return {
        "fetched_at": _iso(doc.get("fetched_at")),
        "followers": doc.get("followers"),
        "repos": doc.get("repos") or [],
        "account": doc.get("account"),
        "history": history,
        "min_repo_stars": MIN_REPO_STARS,
    }
