"""Who starred each repository, and who took their star back.

GitHub lists only the people who star a repository now; it never says who left. So
every full sync compares the list with the one kept from the sync before, the same
way unfollowers are found. Anyone missing has unstarred it since that sync.

Reading a whole list costs one request per 100 stars, so it is read only when needed.
Each sync first asks for a repository's total and its newest stars. If the total grew
by exactly the number of new stars, nobody left. Otherwise, and at least once a week,
the whole list is read. Up to 50 stars, that first answer is the whole list already.

A list can shift while its pages are being read, which would make someone look gone.
So people are only counted as gone when a second reading misses them too.

Stored per repository in `stargazer_lists` (compressed: id, time, login), and one
document per lost star in `star_events`. Private repositories are left out: GitHub
drops their stars when they go private, and nobody chose that.
"""

import json
import logging
import zlib
from collections import Counter
from datetime import datetime, timedelta, timezone

from bson.binary import Binary

from ..tenant import current, tenant_db as get_db
from . import sync_state
from .follower_service import mark_relation
from .github_service import fetch_newest_stars, fetch_stargazers, fetch_user_by_id

log = logging.getLogger(__name__)

# Above this, reading the list is too costly to repeat (1 request per 100 stars).
MAX_STARS = 20_000
FULL_CHECK_EVERY = timedelta(days=7)
RECENT = 30
# Lost stars whose account is looked up per sync, to tell "unstarred" from "deleted".
_MAX_LOOKUPS = 50

Stars = dict[int, tuple[int, str]]  # github id -> (starred at, unix time; login)


def _pack(stars: Stars) -> Binary:
    rows = [[gid, at, login] for gid, (at, login) in stars.items()]
    return Binary(zlib.compress(json.dumps(rows, separators=(",", ":")).encode(), 9))


def _unpack(data: bytes) -> Stars:
    return {gid: (at, login) for gid, at, login in json.loads(zlib.decompress(data))}


def _time(unix: int) -> datetime:
    return datetime.fromtimestamp(unix, timezone.utc)


def _aware(dt: datetime | None) -> datetime | None:
    return dt.replace(tzinfo=timezone.utc) if dt and dt.tzinfo is None else dt


def compare(old: Stars, total_before: int, newest: Stars, total: int, more: bool) -> Stars | None:
    """The up-to-date list, worked out from the newest stars alone, or None when the
    whole list has to be read. `more`: there are older stars than those in `newest`."""
    last_known = max((at for at, _ in old.values()), default=0)
    if more and all(at > last_known for at, _ in newest.values()):
        return None  # more new stars than one request shows
    new = {gid for gid, (at, _) in newest.items() if gid not in old and at >= last_known}
    if total != total_before + len(new):
        return None
    # Someone who took their star back and starred again has a new date.
    return {**old, **{gid: s for gid, s in newest.items() if gid in new or gid in old}}


def _lost_events(repo: str, old: Stars, lost: list[int], now: datetime, since: datetime | None,
                 lookups: int) -> tuple[list[dict], int]:
    events = []
    for gid in lost:
        at, login = old[gid]
        gone = None  # not checked
        if lookups > 0:
            lookups -= 1
            try:
                user = fetch_user_by_id(gid)
                gone = user is None
                login = (user or {}).get("login") or login
            except Exception:
                log.warning("Could not look up an account that left %s.", repo, exc_info=True)
        events.append({"repo": repo, "github_id": gid, "login": login, "starred_at": _time(at),
                       "event_at": now, "since_at": since, "account_gone": gone, "returned_at": None})
    return events, lookups


def sync_stargazers() -> dict:
    """Compare every public repository's stargazers with the last sync's."""
    if current().public_only:
        return {}
    db = get_db()
    lists, events = db["stargazer_lists"], db["star_events"]
    now = datetime.now(timezone.utc)

    repos = {r["name"]: r for r in db["repo_snapshots"].find(
        {"is_private": {"$ne": True}}, {"_id": 0, "name": 1, "full_name": 1, "stars": 1})}
    lists.delete_many({"repo": {"$nin": list(repos)}})
    known = {d["repo"]: d for d in lists.find({}, {"_id": 0, "owner_id": 0})}
    wanted = {n: r["full_name"] for n, r in repos.items()
              if r.get("full_name") and (r.get("stars") or n in known)}
    newest = fetch_newest_stars(list(wanted.values()))

    lost_total, lookups = 0, _MAX_LOOKUPS
    current_lists: dict[str, Stars] = {}
    for name, full in wanted.items():
        fresh = newest.get(full)
        if fresh is None:
            continue  # GitHub couldn't say this time: compare again next sync
        total, stars, more = fresh
        prev = known.get(name)
        if total > MAX_STARS:
            lists.update_one({"repo": name}, {"$set": {"total": total, "too_many": True, "checked_at": now},
                                              "$unset": {"data": "", "recent": ""}}, upsert=True)
            continue
        old = _unpack(prev["data"]) if prev and prev.get("data") else None
        full_at = _aware((prev or {}).get("full_at"))
        try:
            merged = None
            if not more:
                merged, full_at = stars, now
            elif old is not None and full_at and now - full_at < FULL_CHECK_EVERY:
                merged = compare(old, prev["total"], stars, total, more)
            paged = merged is None
            if paged:
                merged, full_at = fetch_stargazers(full), now
            if total and not merged:
                raise RuntimeError(f"GitHub listed no stargazers but counts {total}")
            lost = [gid for gid in (old or {}) if gid not in merged]
            if lost:
                if paged:
                    again = fetch_stargazers(full)
                    merged = {**merged, **again}
                    lost = [gid for gid in lost if gid not in again]
        except Exception:
            log.warning("Could not read the stargazers of %s; kept the last list.", name, exc_info=True)
            continue

        if lost:
            docs, lookups = _lost_events(name, old, lost, now, _aware(prev.get("checked_at")), lookups)
            events.insert_many(docs)
            lost_total += len(lost)
        recent = sorted(((at, gid, login) for gid, (at, login) in merged.items()), reverse=True)[:RECENT]
        lists.update_one({"repo": name}, {
            "$set": {"total": total, "data": _pack(merged), "full_at": full_at, "checked_at": now,
                     "recent": [{"github_id": g, "login": n, "starred_at": _time(at)} for at, g, n in recent]},
            "$setOnInsert": {"tracked_since": now},
            "$unset": {"too_many": ""},
        }, upsert=True)
        current_lists[name] = merged

    _mark_returned(events, current_lists, now)
    _summarize(db, lists, current_lists)
    return {"stars_lost": lost_total}


def _mark_returned(events, current_lists: dict[str, Stars], now: datetime) -> None:
    for name, stars in current_lists.items():
        back = [e["github_id"] for e in events.find({"repo": name, "returned_at": None}, {"github_id": 1})
                if e["github_id"] in stars]
        if back:
            events.update_many({"repo": name, "github_id": {"$in": back}, "returned_at": None},
                               {"$set": {"returned_at": now}})


def _summarize(db, lists, current_lists: dict[str, Stars]) -> None:
    """How the people who star each repository relate to the account: how many
    follow it, and how many star another of its repositories."""
    followers = {f["github_id"] for f in db["follower_snapshots"].find({}, {"github_id": 1}) if f.get("github_id")}
    repos_starred = Counter(gid for stars in current_lists.values() for gid in stars)
    for name, stars in current_lists.items():
        days = Counter(_time(at).date().isoformat() for at, _ in stars.values())
        best = max(days.items(), key=lambda d: (d[1], d[0]), default=None)
        lists.update_one({"repo": name}, {"$set": {
            "followers": sum(gid in followers for gid in stars),
            "star_others": sum(repos_starred[gid] > 1 for gid in stars),
            "best_day": {"date": best[0], "stars": best[1]} if best else None,
        }})


# ── Reads ────────────────────────────────────────────────────────────────────

def _iso(doc: dict, *keys: str) -> dict:
    for k in keys:
        if isinstance(doc.get(k), datetime):
            doc[k] = _aware(doc[k]).isoformat()
    return doc


def _with_links(rows: list[dict]) -> list[dict]:
    for r in rows:
        r["avatar_url"] = f"https://avatars.githubusercontent.com/u/{r['github_id']}?v=4"
        r["html_url"] = f"https://github.com/{r['login']}"
    mark_relation(rows, "follower_snapshots", "follows_you")
    return rows


def _names_hidden() -> bool:
    """The public demo and shared pages show figures, never who came or left."""
    return current().public_repos is not None


def get_unstarred(page: int = 1, per_page: int = 10, repo: str | None = None) -> dict:
    """People who took their star back and haven't starred again, newest first."""
    out = {"total": 0, "page": page, "per_page": per_page, "data": [], "tracked_since": None,
           "kept_since": None, "stars": 0}
    if _names_hidden():
        return out
    db = get_db()
    # Repositories since deleted, renamed or made private aren't shown.
    lists = list(db["stargazer_lists"].find(
        {"repo": repo} if repo else {}, {"repo": 1, "tracked_since": 1, "total": 1, "too_many": 1}))
    tracked = {d["repo"]: d.get("tracked_since") for d in lists}
    watched = [d for d in lists if d.get("tracked_since") and not d.get("too_many")]
    flt = {"repo": {"$in": list(tracked)}, "returned_at": None}
    rows = list(db["star_events"].find(flt, {"_id": 0, "owner_id": 0, "returned_at": 0})
                .sort([("event_at", -1), ("starred_at", -1), ("github_id", 1)])
                .skip((page - 1) * per_page).limit(per_page))
    since = min((t for t in tracked.values() if t), default=None)
    # The last time anyone left, even if they have starred again since.
    last = db["star_events"].find_one({"repo": {"$in": list(tracked)}}, {"event_at": 1}, sort=[("event_at", -1)])
    kept = last["event_at"] if last else since
    return {**out, "total": db["star_events"].count_documents(flt),
            "data": _with_links([_iso(r, "event_at", "since_at", "starred_at") for r in rows]),
            "tracked_since": _aware(since).isoformat() if since else None,
            "kept_since": _aware(kept).isoformat() if kept else None,
            "stars": sum(d.get("total") or 0 for d in watched)}


def get_stargazers(repo: str) -> dict:
    """The people side of a repository's stars. `tracking` is "waiting" until the
    first sync has read the list, and "too_many" when it is too long to compare."""
    db = get_db()
    doc = db["stargazer_lists"].find_one({"repo": repo}, {"_id": 0, "owner_id": 0, "data": 0}) or {}
    now = datetime.now(timezone.utc)
    lost_30d = db["star_events"].count_documents(
        {"repo": repo, "returned_at": None, "event_at": {"$gte": now - timedelta(days=30)}})
    tracking = "too_many" if doc.get("too_many") else "on" if doc.get("tracked_since") else "waiting"
    recent = [] if _names_hidden() else _with_links([_iso(dict(r), "starred_at") for r in doc.get("recent") or []])
    out = {
        "tracking": tracking, "names_hidden": _names_hidden(),
        "tracked_since": doc.get("tracked_since"), "checked_at": doc.get("checked_at"),
        "total": doc.get("total") or 0, "lost_30d": lost_30d,
        "followers": doc.get("followers"), "star_others": doc.get("star_others"),
        "best_day": doc.get("best_day"), "recent": recent,
    }
    return _iso(out, "tracked_since", "checked_at")
