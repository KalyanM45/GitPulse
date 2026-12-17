"""Year in Pulse extras: the figures only GitHub search can give.

The recap itself (pulse_service) never calls GitHub. What it cannot work out from
stored data is gathered here once a day during a sync and kept per year:

- account: the account's id and the newest id on GitHub, for "you were user #N".
- ranks: places by followers (world, country, region) and the top repository's
  place by stars. GitHub search counts these, so they are close, not exact.
- hours: commits per hour of the day, in the author's own time zone, from commit
  search. A finished month is stored and never searched again.
- busiest_repo: the public repository with the most commits in the year.

Search allows 30 requests a minute, so github_service spaces the requests out.
"""

import logging
from datetime import date, datetime, timedelta, timezone

from .. import database
from ..tenant import current
from ..tenant import tenant_db as get_db
from . import github_service as gh
from . import insights_service as ins
from . import profile_service

log = logging.getLogger(__name__)

REFRESH = timedelta(hours=20)
NEWEST_TTL = timedelta(days=7)
PAGES_PER_MONTH = 2  # 200 commits a month is plenty to see the hours someone keeps
# Commit search also has a stricter, unannounced limit on bursts, so a sync looks
# at a few months at most and the rest follow in the next syncs.
MONTHS_PER_SYNC = 6
MIN_REPO_STARS = 10  # below this a repository rank says little
TOP_SHARE = 0.1      # country and region ranks are only worked out for the top tenth


def _utc(dt):
    if isinstance(dt, datetime) and dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def _fresh(at, ttl: timedelta) -> bool:
    at = _utc(at)
    return isinstance(at, datetime) and datetime.now(timezone.utc) - at < ttl


# ── The newest account on GitHub (shared by everyone) ─────────────────────

def newest_user_id() -> int | None:
    meta = database.get_db()["github_meta"]
    row = meta.find_one({"_id": "newest_user"}) or {}
    if row.get("id") and _fresh(row.get("at"), NEWEST_TTL):
        return row["id"]
    try:
        newest = gh.fetch_newest_user_id(row.get("id") or 0)
    except Exception:
        log.warning("Could not find the newest GitHub account id.", exc_info=True)
        return row.get("id")
    meta.update_one({"_id": "newest_user"}, {"$set": {"id": newest, "at": datetime.now(timezone.utc)}}, upsert=True)
    return newest


# ── Ranks ──────────────────────────────────────────────────────────────────

def _places(location: str) -> tuple[str | None, str | None]:
    """Country and region from a free-text location: "Pune, Maharashtra, India"
    gives ("India", "Pune"). One part is taken as the country."""
    parts = [p.strip().replace('"', "")[:60] for p in (location or "").split(",")]
    parts = [p for p in parts if p]
    if not parts:
        return None, None
    country = parts[-1]
    region = parts[0] if len(parts) > 1 and parts[0].lower() != country.lower() else None
    return country, region


def _follower_ranks(profile: dict) -> dict | None:
    f = int(profile.get("followers") or 0)
    if f < 1:
        return None
    users = gh.search_count("users", "type:user")
    world = gh.search_count("users", f"type:user followers:>{f}") + 1
    out = {"count": f, "world": world, "users": users, "country": None, "region": None}
    if users and world / users <= TOP_SHARE:
        country, region = _places(profile.get("location") or "")
        for key, name in (("country", country), ("region", region)):
            if name:
                rank = gh.search_count("users", f'type:user followers:>{f} location:"{name}"') + 1
                out[key] = {"name": name, "rank": rank}
    return out


def _repo_rank(db) -> dict | None:
    top = db["repo_snapshots"].find_one(
        {"is_fork": {"$ne": True}, "is_private": {"$ne": True}, "stars": {"$gte": MIN_REPO_STARS}},
        {"_id": 0, "name": 1, "stars": 1, "language": 1}, sort=[("stars", -1)])
    if not top:
        return None
    stars = int(top["stars"])
    out = {"name": top["name"], "stars": stars,
           "world": gh.search_count("repositories", f"stars:>{stars}") + 1, "language": None}
    if top.get("language"):
        lang = top["language"].replace('"', "")
        out["language"] = {"name": top["language"],
                           "rank": gh.search_count("repositories", f'language:"{lang}" stars:>{stars}') + 1}
    return out


# ── Commit hours ───────────────────────────────────────────────────────────

def _hour_of(at: str) -> int | None:
    """The hour on the author's own clock: search keeps their time-zone offset."""
    try:
        return datetime.fromisoformat(at.replace("Z", "+00:00")).hour
    except (ValueError, AttributeError):
        return None


def _month_end(year: int, m: int) -> date:
    return (date(year + (m == 12), m % 12 + 1, 1)) - timedelta(days=1)


def _hours(login: str, year: int, months: dict, today: date) -> dict:
    """Fill in commits per hour for months not stored as finished, a few per sync.
    A refused search stops here and keeps the months already fetched."""
    searched = 0
    for m in range(1, 13):
        start = date(year, m, 1)
        if start > today:
            break
        key = f"{m:02d}"
        if (months.get(key) or {}).get("complete"):
            continue
        if searched >= MONTHS_PER_SYNC:
            break
        end = min(_month_end(year, m), today)
        searched += 1
        try:
            commits, more = gh.search_commits(login, start.isoformat(), end.isoformat(), max_pages=PAGES_PER_MONTH)
        except Exception as e:
            if _unauthorized(e):
                raise
            log.warning("Commit search stopped at %s-%02d.", year, m, exc_info=True)
            break
        hours = [0] * 24
        for c in commits:
            h = _hour_of(c["at"])
            if h is not None:
                hours[h] += 1
        months[key] = {"hours": hours, "sampled": more, "complete": _month_end(year, m) < today}
    return months


# ── Sync ───────────────────────────────────────────────────────────────────

def _busiest_repo(login: str, year: int) -> dict | None:
    rows = [r for r in gh.fetch_year_commit_repos(login, year) if not r["private"] and r["commits"] > 0]
    if not rows:
        return None
    r = rows[0]
    name = r["name"] if r["owner"].lower() == login.lower() else f"{r['owner']}/{r['name']}"
    return {"name": name, "commits": r["commits"]}


def _refresh(db, year: int, doc: dict, today: date) -> dict:
    login = current().github_login
    try:
        profile = profile_service.get_profile()
    except Exception:
        log.warning("Year in Pulse extras: no profile.", exc_info=True)
        profile = {}
    out: dict = {"year": year}
    steps = {
        "account": lambda: ({"id": profile["id"], "created_at": profile["created_at"], "newest_id": newest_user_id()}
                            if profile.get("id") and profile.get("created_at") else None),
        "followers": lambda: _follower_ranks(profile),
        "repo": lambda: _repo_rank(db),
        "months": lambda: _hours(login, year, dict(doc.get("months") or {}), today),
        "busiest_repo": lambda: _busiest_repo(login, year),
    }
    # Each part stands alone: one that fails keeps what was stored before.
    for key, step in steps.items():
        try:
            out[key] = step()
        except Exception as e:
            if _unauthorized(e):
                raise
            log.warning("Year in Pulse extras: %s failed.", key, exc_info=True)
            if key in doc:
                out[key] = doc[key]
    out["fetched_at"] = datetime.now(timezone.utc)
    db["pulse_extras"].update_one({"year": year}, {"$set": out}, upsert=True)
    return out


def _unauthorized(e: Exception) -> bool:
    resp = getattr(e, "response", None)
    return getattr(resp, "status_code", None) == 401


def sync_pulse_extras() -> dict:
    """Refresh this year's extras at most once a day, and gather last year's once."""
    db = get_db()
    today = ins._today()
    done = []
    for year in (today.year, today.year - 1):
        doc = db["pulse_extras"].find_one({"year": year}) or {}
        months = doc.get("months") or {}
        if year < today.year and doc and len(months) == 12 and all(m.get("complete") for m in months.values()):
            continue  # a finished year, gathered in full
        if year == today.year and _fresh(doc.get("fetched_at"), REFRESH):
            continue
        if not db["contributions"].find_one({"year": year}, {"_id": 1}):
            continue  # no activity stored for that year
        _refresh(db, year, doc, today)
        done.append(year)
    return {"pulse_extras": done} if done else {}


# ── Reading, for the recap ─────────────────────────────────────────────────

def get_extras(year: int) -> dict:
    """The stored extras of a year in the recap's shape; empty when there are none."""
    doc = get_db()["pulse_extras"].find_one({"year": year}) or {}
    if not doc:
        return {}
    # Hours only once every month so far is in: part of a year would mislead.
    months = doc.get("months") or {}
    last = 12 if year < ins._today().year else ins._today().month
    hours = [0] * 24
    for m in (months.values() if all(f"{m:02d}" in months for m in range(1, last + 1)) else []):
        for h, v in enumerate((m or {}).get("hours") or []):
            if h < 24:
                hours[h] += v or 0
    repo = doc.get("repo")
    return {
        "account": doc.get("account"),
        "ranks": ({"followers": doc.get("followers"),
                   "repo": {k: repo[k] for k in ("name", "world", "language")} if repo else None}
                  if doc.get("followers") or repo else None),
        "hours": hours if any(hours) else None,
        "busiest_repo": doc.get("busiest_repo"),
    }
