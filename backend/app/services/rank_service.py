"""Ranks: where the account stands on GitHub, refreshed by the sync once a day.

GitHub has no rank API, but search counts: the accounts with more followers than
yours, plus one, is your place. The same works for a repository's stars, overall
and in its language, and for a place (country, city) from the profile's location.
Search counts are close, not exact (GitHub caps and caches them).

Searches a day per account: total accounts, followers world / country / region,
and world + language for every public repository with 10+ stars (up to 50;
repositories with the same stars share the count). Search allows 30 a minute;
github_service spaces them out, so 35 repositories take about 2.5 minutes.

Leaderboards (world, country, city): the top 10 accounts by followers and the
five just above and below the account. Search's own follower sort is unreliable,
so accounts are fetched by follower range (GraphQL search returns their counts)
and ordered here. Ranks are exact against the account's own rank: everyone in a
range is fetched, so a neighbour's place follows from how many in the range have
at least as many followers. About five searches a board.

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
BOARD_TOP = 10
BOARD_NEAR = 5
SEARCH_MAX = 100  # GraphQL search returns at most 100 accounts a query
SLOPE = 1.6  # accounts above f followers fall off roughly as f^-1.6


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
    doc = db["ranks"].find_one({"kind": "latest"}, {"fetched_at": 1, "repos": 1, "boards": 1, "followers": 1}) or {}
    at = _utc(doc.get("fetched_at"))
    if doc.get("followers") and "boards" not in doc:  # stored before the leaderboards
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


def _ranked(users: list[dict], rank_of) -> list[dict]:
    return [{**u, "rank": rank_of(u)} for u in users]


def _board(scope: str, me: dict, rank: int) -> dict:
    """Top 10 and the accounts around `me` for one scope ("" for the world,
    or a location qualifier). `rank` is me's place there."""
    f = me["followers"]
    base = f"type:user {scope}".strip()

    def fetch(q: str) -> tuple[int, list[dict]]:
        n, users = gh.search_users(f"{base} {q}")
        return n, [u for u in users if u["login"].lower() != me["login"].lower()]

    # The accounts just above (followers f+1..f+w) and just below (f-w..f): every
    # account in the range is needed for exact places, so the width is narrowed
    # until the range holds BOARD_NEAR..SEARCH_MAX of them. First guess from the
    # local density: rank-1 accounts above f, thinning as f^-SLOPE.
    guess = max(2, round(20 * f / (SLOPE * max(rank - 1, 1))))
    above, n_above, single = [], 0, False
    if rank > 1:
        above, n_above, single = _window(fetch, f, guess, up=True, everyone=rank - 1 <= SEARCH_MAX)
    below = _window(fetch, f, guess, up=False)[0]
    # Places follow from the own rank: above me, minus those in the range with at
    # most as many followers (all of them when the range is one count wide, even
    # past the 100 that come back); below me, plus those between (me included).
    above = _ranked(above, lambda u: rank - (n_above if single else
                                              sum(v["followers"] <= u["followers"] for v in above)))
    below = _ranked(below, lambda u: rank + (u["followers"] < f)
                    + sum(u["followers"] < v["followers"] <= f for v in below))
    above.sort(key=lambda u: (u["rank"], u["login"].lower()))
    below.sort(key=lambda u: (u["rank"], u["login"].lower()))

    you = {**me, "rank": rank, "you": True}
    close = rank <= BOARD_TOP + BOARD_NEAR  # near the top: one list from #1
    near = [u for u in above if u["rank"] < rank][(0 if close else -BOARD_NEAR):] + [you] + below[:BOARD_NEAR]
    if close:
        return {"top": [], "near": near}

    # Top 10: a threshold with 10-100 accounts above it. Accounts above t thin out
    # as t^-SLOPE, so aim for ~40 from the last count.
    t = round(f * ((rank - 1) / 40) ** (1 / SLOPE))
    top_all: list[dict] = []
    for _ in range(4):
        n, top_all = fetch(f"followers:>{t}")
        if BOARD_TOP <= n <= SEARCH_MAX:
            break
        t = max(f, round(t * (n / 40) ** (1 / SLOPE)) if n else round(t / 3))
    top_all.sort(key=lambda u: -u["followers"])
    top = _ranked(top_all[:BOARD_TOP], lambda u: 1 + sum(v["followers"] > u["followers"] for v in top_all))
    return {"top": top, "near": near}


def _window(fetch, f: int, width: int, up: bool, everyone: bool = False) -> tuple[list[dict], int, bool]:
    """Accounts with followers in f+1..f+width (up) or f-width..f (down), the
    width halved or grown until the range holds a full set (at most SEARCH_MAX)
    with at least BOARD_NEAR in it, or the bottom (0 followers) is reached.
    Returns them, the range's full count and whether it covers one follower
    count only (then it may hold more accounts than came back)."""
    if everyone:  # few enough above: take them all
        n, users = fetch(f"followers:>{f}")
        return users, n, False
    if not up:
        width = min(width, f)  # past 0 followers the range can't grow
    narrow, wide = (0 if up else -1), None  # widths known too narrow / too wide
    users: list[dict] = []
    n, lo, hi = 0, f, f
    for _ in range(12):
        lo, hi = (f + 1, f + width) if up else (max(0, f - width), f)
        n, users = fetch(f"followers:{lo}..{hi}")
        if n > SEARCH_MAX:
            wide = width
        elif n < BOARD_NEAR + (0 if up else 1) and (up or lo > 0):
            narrow = width
        else:
            break
        width = (narrow + wide) // 2 if wide is not None else width * 4
        if wide is not None and width <= narrow:
            break
    return users, n, lo == hi


def _boards(profile: dict, followers: dict | None) -> dict | None:
    if not followers or not profile.get("login"):
        return None
    me = {"login": profile["login"], "name": profile.get("name") or None,
          "avatar_url": profile.get("avatar_url"), "followers": followers["count"]}
    scopes = [("world", "", followers["world"])] + [
        (key, f'location:"{p["name"]}"', p["rank"]) for key in ("country", "region") if (p := followers.get(key))]
    out = {}
    for key, scope, rank in scopes:  # each place stands alone
        try:
            out[key] = _board(scope, me, rank)
        except Exception as e:
            if getattr(getattr(e, "response", None), "status_code", None) == 401:
                raise
            log.warning("Ranks: the %s board failed.", key, exc_info=True)
            out[key] = None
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
        "boards": lambda: _boards(profile, out.get("followers")),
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
        "boards": doc.get("boards"),
        "account": doc.get("account"),
        "history": history,
        "min_repo_stars": MIN_REPO_STARS,
    }
