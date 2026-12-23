"""Ranks: where the account stands on GitHub, refreshed by the sync once a day.

GitHub has no rank API. Places come from two sources:

- The shared list of developers (developers_service), the same for everyone: a
  person's place is how many developers in it are ahead of them, plus one. It gives
  the places by followers in a country and state and
  by followers gained, and the leaderboards, which are simply the top of the list. Country and state
  come from the location people write on their profile (places.py), so someone
  who writes none counts only in the world.
- GitHub search counts, for what the list can't answer: the world place by
  followers (accounts with more followers, plus one), a repository's place by
  stars and by forks, and, for someone below the list's follower minimum, the accounts between
  them and it whose location mentions the place.

Searches a day per account: total accounts, followers in the world, and stars,
stars in its language and forks for every public repository with 10+ stars (up to
50; equal figures share the count). Search allows 30 a minute; github_service
spaces them out, so 35 repositories take about 3.5 minutes.

Stored per account: the latest figures (`ranks`, one document: kind "latest") and one row a day
(`rank_history`) so the page can show how the places move.
"""

import logging
from datetime import datetime, timedelta, timezone
from typing import Callable

from ..tenant import current, tenant_db as get_db
from . import developers_service as devs
from . import github_service as gh
from . import insights_service as ins
from . import profile_service
from .places import Place, place
from .pulse_extras_service import newest_user_id

log = logging.getLogger(__name__)

REFRESH = timedelta(hours=20)  # once a day, whatever the sync schedule
MIN_REPO_STARS = 10  # below this a repository's rank says little
MIN_REPO_FORKS = 10  # and below this its rank by forks
MAX_REPOS = 50  # up to three searches each: keeps the daily step to a few minutes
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
    doc = db["ranks"].find_one({"kind": "latest"}, {"fetched_at": 1, "repos": 1, "open": 1, "failed": 1}) or {}
    at = _utc(doc.get("fetched_at"))
    # A ranking opened for the first time after these were stored.
    if at and set(devs.ready()) - set(doc.get("open") or []):
        return True
    if doc.get("failed"):  # a part GitHub didn't answer for: again at the next sync
        return True
    # Ranks stored when only the top three repositories were ranked: fill in the rest now.
    if len(doc.get("repos") or []) < min(db["repo_snapshots"].count_documents(_eligible()), MAX_REPOS):
        return True
    return not (isinstance(at, datetime) and (now or datetime.now(timezone.utc)) - at < REFRESH)


def _followers(profile: dict) -> dict | None:
    f = int(profile.get("followers") or 0)
    users = gh.search_count("users", "type:user")
    world = gh.search_count("users", f"type:user followers:>{f}") + 1
    out = {"count": f, "world": world, "users": users, "country": None, "region": None}
    p = place(profile.get("location"))
    if not p.country or not devs.ready():
        return out
    for key, name, st in (("country", p.country_name, None), ("region", p.state_name, p.state)):
        if name:
            rank = devs.place_in_board(f, profile.get("id"), p.country, st) if f < devs.MIN_FOLLOWERS else None
            if rank:  # the same place as in the leaderboard
                out[key] = {"name": name, "rank": rank}
                continue
            rank = devs.ahead("followers", max(f, devs.MIN_FOLLOWERS - 1), profile.get("id"), p.country, st) + 1
            if f < devs.MIN_FOLLOWERS - 1:
                rank += gh.search_count(
                    "users", f'type:user followers:{f + 1}..{devs.MIN_FOLLOWERS - 1} location:"{name}"')
            out[key] = {"name": name, "rank": rank}
    return out


def _in_list(profile: dict, metric: str, value: int) -> dict:
    """Places in the shared list, the person themselves left out."""
    p, me = place(profile.get("location")), profile.get("id")
    out = {"count": value, "world": devs.ahead(metric, value, me) + 1, "of": devs.total(metric),
           "country": None, "region": None}
    if p.country:
        out["country"] = {"name": p.country_name, "rank": devs.ahead(metric, value, me, p.country) + 1}
        if p.state:
            out["region"] = {"name": p.state_name, "rank": devs.ahead(metric, value, me, p.country, p.state) + 1}
    return out


def _figures(profile: dict) -> dict:
    """The place by followers gained; None before growth is known, and for
    someone who isn't in the list or didn't grow."""
    gained = devs.one(profile.get("id")).get("gained") if "gained" in devs.ready() else None
    return {"gained": _in_list(profile, "gained", gained) if gained and gained > 0 else None}


def _boards(p: Place) -> dict | None:
    """The shared leaderboards for this person's places: {metric: {world, country, region}}."""
    if not devs.ready():
        return None
    scopes = {"world": (None, None)}
    if p.country:
        scopes["country"] = (p.country, None)
    if p.state:
        scopes["region"] = (p.country, p.state)
    login = current().github_login.lower()
    return {m: {key: [{**r, "you": True} if r["login"].lower() == login else r for r in devs.board(m, *scope)]
                for key, scope in scopes.items()} for m in devs.ready()}


def _repos(on_repo: Callable[[int, int, str], None] | None = None) -> list[dict]:
    tops = list(get_db()["repo_snapshots"].find(
        _eligible(), {"_id": 0, "name": 1, "stars": 1, "forks": 1, "language": 1}).sort("stars", -1).limit(MAX_REPOS))
    counts: dict[str, int] = {}

    def count(q: str) -> int:  # equal figures share a search
        if q not in counts:
            counts[q] = gh.search_count("repositories", q)
        return counts[q]

    out = []
    for i, top in enumerate(tops):
        if on_repo:
            on_repo(i, len(tops), top["name"])
        stars = int(top["stars"])
        forks = int(top.get("forks") or 0)
        row = {"name": top["name"], "stars": stars, "world": count(f"stars:>{stars}") + 1, "language": None,
               "forks": forks, "by_forks": count(f"forks:>{forks}") + 1 if forks >= MIN_REPO_FORKS else None}
        if top.get("language"):
            lang = top["language"].replace('"', "")
            row["language"] = {"name": top["language"], "rank": count(f'language:"{lang}" stars:>{stars}') + 1}
        out.append(row)
    return out


def _fill_boards() -> None:
    """The leaderboards of this person's country and state, when too few people there
    are in the shared list. Usually nothing to do."""
    p = place(profile_service.get_profile().get("location"))
    for st in (None, p.state) if p.state else (None,):
        if p.country:
            try:
                devs.fill(p.country, st)
            except Exception as e:
                if getattr(getattr(e, "response", None), "status_code", None) == 401:
                    raise
                log.warning("Ranks: the leaderboard of %s %s wasn't filled.", p.country, st, exc_info=True)


def sync_ranks(force: bool = False, on_repo: Callable[[int, int, str], None] | None = None) -> dict:
    """The sync's Ranks step: skipped when done in the last 20 hours. Each part
    stands alone: one that fails keeps what was stored before."""
    _fill_boards()
    if not force and not due():
        return {}
    db = get_db()
    old = db["ranks"].find_one({"kind": "latest"}) or {}
    profile = profile_service.get_profile()
    parts = {
        "followers": lambda: _followers(profile),
        "repos": lambda: _repos(on_repo),
        "figures": lambda: _figures(profile),
        "account": lambda: ({"id": profile["id"], "created_at": profile["created_at"], "newest_id": newest_user_id()}
                            if profile.get("id") and profile.get("created_at") else None),
    }
    out: dict = {}
    failed = []
    for key, part in parts.items():
        try:
            out[key] = part()
        except Exception as e:
            if getattr(getattr(e, "response", None), "status_code", None) == 401:
                raise
            log.warning("Ranks: %s failed.", key, exc_info=True)
            out[key] = old.get(key)
            failed.append(key)
    now = datetime.now(timezone.utc)
    out["fetched_at"] = now
    out["open"] = devs.ready()
    out["failed"] = failed
    out["place"] = place(profile.get("location"))._asdict()
    db["ranks"].update_one({"kind": "latest"}, {"$set": out, "$unset": {"boards": ""}}, upsert=True)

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
    figures, shared = doc.get("figures") or {}, devs.state()
    return {
        "fetched_at": _iso(doc.get("fetched_at")),
        "followers": doc.get("followers"),
        "repos": doc.get("repos") or [],
        "gained": figures.get("gained"),
        "boards": _boards(Place(**doc["place"])) if doc.get("place") else None,
        # False while the shared list is being gathered for the first time.
        "list_ready": bool(doc.get("open")),
        "min_followers": devs.MIN_FOLLOWERS,
        "growth_days": shared.get("growth_days"),
        "list_at": _iso(shared.get("finished_at")),
        "account": doc.get("account"),
        "history": history,
        "min_repo_stars": MIN_REPO_STARS,
    }
