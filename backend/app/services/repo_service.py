import contextvars
import logging
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Callable, Iterator

import requests

from ..tenant import current
from ..tenant import tenant_db as get_db
from .github_service import (
    fetch_all_repos,
    fetch_repo_branch_count,
    fetch_repo_commit_count,
    fetch_repo_languages,
    fetch_repo_traffic_views,
    fetch_repo_traffic_clones,
    fetch_repo_commit_activity,
    fetch_repo_subscribers,
    fetch_repo_referrers,
    fetch_repo_popular_paths,
)
from .repo_identity import follow_renames

log = logging.getLogger(__name__)


def _traffic_col():
    return get_db()["traffic_daily"]


def _store_daily_traffic(repo: str, views_days: list, clones_days: list) -> None:
    """
    GitHub only ever returns the last 14 days. Persisting each day individually —
    keyed (repo, date) — means the history keeps growing past that window: days
    that scroll out of GitHub's response stay in our database forever.

    Upsert (not insert) so overlapping syncs correct a day rather than duplicate it;
    a partial day re-synced later simply lands on its final value.
    """
    ops = {}

    for d in views_days or []:
        day = d["timestamp"][:10]
        ops.setdefault(day, {})["views"] = d.get("count", 0)
        ops[day]["views_uniques"] = d.get("uniques", 0)

    for d in clones_days or []:
        day = d["timestamp"][:10]
        ops.setdefault(day, {})["clones"] = d.get("count", 0)
        ops[day]["clones_uniques"] = d.get("uniques", 0)

    col = _traffic_col()
    for day, vals in ops.items():
        col.update_one(
            {"repo": repo, "date": day},
            {
                "$set": {
                    "repo": repo,
                    "date": day,
                    "views": vals.get("views", 0),
                    "views_uniques": vals.get("views_uniques", 0),
                    "clones": vals.get("clones", 0),
                    "clones_uniques": vals.get("clones_uniques", 0),
                }
            },
            upsert=True,
        )


def record_sync_day(at: datetime, public_only: bool = False) -> None:
    """Note that repository data was synced on this (UTC) day. Insights use these
    days to tell a day with no traffic from a day nobody looked. A public-only
    sync (a tracked profile) read no traffic: its day is marked so, and doesn't
    count as a day traffic was recorded (a full sync the same day clears it)."""
    day = at.date().isoformat()
    update = {"$setOnInsert": {"public_only": True}} if public_only else {"$unset": {"public_only": ""}}
    get_db()["sync_days"].update_one({"day": day}, update, upsert=True)


def record_stars(repo: str, stars: int, at: datetime, public_only: bool = False) -> None:
    """Star history, one document per stretch of an unchanged count: `captured_at`
    is when the count was first seen, `seen_until` the last sync that still saw it.
    A sync that finds the same count moves `seen_until` instead of adding a row, so
    the history grows with star changes, not with syncs."""
    snaps = get_db()["star_snapshots"]
    last = snaps.find_one({"repo": repo, "backfilled": {"$ne": True}}, {"stars": 1},
                          sort=[("captured_at", -1)])
    if last and last.get("stars") == stars:
        snaps.update_one({"_id": last["_id"]}, {"$set": {"seen_until": at}})
    else:
        # public_only: from a tracked profile's sync, which isn't a traffic day.
        snaps.insert_one({"repo": repo, "stars": stars, "captured_at": at,
                          **({"public_only": True} if public_only else {})})


def _lifetime_traffic(repo: str) -> dict:
    """Everything we have ever recorded for this repo — not just GitHub's 14 days."""
    agg = list(
        _traffic_col().aggregate(
            [
                {"$match": {"repo": repo}},
                {
                    "$group": {
                        "_id": None,
                        "views": {"$sum": "$views"},
                        "views_uniques": {"$sum": "$views_uniques"},
                        "clones": {"$sum": "$clones"},
                        "clones_uniques": {"$sum": "$clones_uniques"},
                        "days": {"$sum": 1},
                    }
                },
            ]
        )
    )
    if not agg:
        return {"views": 0, "views_uniques": 0, "clones": 0, "clones_uniques": 0, "days": 0}
    return {k: v for k, v in agg[0].items() if k != "_id"}


def get_traffic_series(repo: str) -> list[dict]:
    """Day-wise traffic for one repo, oldest first — the accumulated history."""
    return list(
        _traffic_col()
        .find({"repo": repo}, {"_id": 0, "owner_id": 0})
        .sort("date", 1)
    )


# Repositories whose GitHub calls run at the same time. Each makes about eight
# calls, so this is ~8 requests in flight: fast, and well inside what GitHub
# allows (it asks clients to stay far below 100 concurrent requests).
_PARALLEL_REPOS = 8

# Fields written by repo_health_service (issues, pull requests, releases).
_HEALTH_KEYS = (
    "open_issues_only", "open_prs", "bot_prs_open", "waiting_count",
    "median_issue_close_hours", "median_pr_merge_hours", "releases_count",
    "release_downloads", "latest_release", "health_synced_at",
    "active_forks_count", "active_forks",
)
_FAILED = object()  # a call that raised (but not a traffic error: those are kept)


def commit_weeks_from(activity: list[dict]) -> list[dict]:
    """GitHub's weekly commit activity (week = Sunday as a Unix time, days = Sunday
    to Saturday) as [{"week": "YYYY-MM-DD", "total": n, "days": [7 counts]}]."""
    out = []
    for w in activity or []:
        try:
            week = datetime.fromtimestamp(int(w["week"]), timezone.utc).date().isoformat()
        except (KeyError, TypeError, ValueError):
            continue
        days = [int(x or 0) for x in (w.get("days") or [])][:7]
        out.append({"week": week, "total": int(w.get("total") or 0), "days": days + [0] * (7 - len(days))})
    return out


def _fetch_repo(full_name: str) -> dict:
    """All the GitHub calls for one repository. Each failure is recorded rather
    than raised, so one bad call doesn't lose the rest. Traffic errors are kept
    as the exception (a 403 means the token lacks access, counted by the caller)."""
    def call(fn, keep_error=False):
        try:
            return fn(full_name)
        except Exception as e:
            return e if keep_error else _FAILED

    if current().public_only:
        # Traffic is only shared with people who can push: not asked for at all.
        skipped = {"views": None, "clones": None, "referrers": None, "paths": None}
        return {
            "languages": call(fetch_repo_languages),
            "activity": call(fetch_repo_commit_activity),
            "commits": call(fetch_repo_commit_count),
            "branches": call(fetch_repo_branch_count),
            "watchers": call(fetch_repo_subscribers),
            **skipped,
        }

    return {
        "languages": call(fetch_repo_languages),
        "views": call(fetch_repo_traffic_views, keep_error=True),
        "clones": call(fetch_repo_traffic_clones, keep_error=True),
        "activity": call(fetch_repo_commit_activity),
        "commits": call(fetch_repo_commit_count),
        "branches": call(fetch_repo_branch_count),
        "watchers": call(fetch_repo_subscribers),
        "referrers": call(fetch_repo_referrers),
        "paths": call(fetch_repo_popular_paths),
    }


def _fetch_all_parallel(repos: list[dict]) -> Iterator[tuple[dict, dict]]:
    """Fetch every repository's GitHub data, several at a time; yield (repo, data)
    in the original order. Each thread runs in a copy of this context, so it uses
    this sync's GitHub token and reports progress (both live in context
    variables, which new threads don't otherwise see)."""
    with ThreadPoolExecutor(max_workers=_PARALLEL_REPOS, thread_name_prefix="repo") as pool:
        futures = [pool.submit(contextvars.copy_context().run, _fetch_repo, r["full_name"]) for r in repos]
        for r, fut in zip(repos, futures):
            yield r, fut.result()


def sync_repos(on_repo: Callable[[int, int, str], None] | None = None) -> dict:
    """Snapshot every repository the user owns. on_repo(done, total, name) is called
    as each repository finishes, for the sync's progress bar."""
    db = get_db()
    col = db["repo_snapshots"]
    synced_at = datetime.now(timezone.utc)

    # Traffic needs push access on the token. A token without the `repo` /
    # `public_repo` scope gets a 403 on every repo. Writing that as 0 would make
    # the dashboard look like nobody ever visited, so the failures are counted and
    # reported instead, which makes the cause visible.
    traffic_denied = 0
    traffic_ok = 0
    commits_pending = 0

    public_only = current().public_only
    repos = fetch_all_repos()
    follow_renames(repos)
    total = len(repos)
    if on_repo:
        on_repo(0, total, repos[0]["name"] if repos else "")

    # The GitHub calls of several repositories run side by side (a sync is nearly
    # all waiting on GitHub); everything else happens here, in order, as each
    # repository's calls come back.
    for done, (r, f) in enumerate(_fetch_all_parallel(repos), start=1):
        full_name = r["full_name"]
        languages = f["languages"] if f["languages"] is not _FAILED else {}

        vd, cd = f["views"], f["clones"]
        if isinstance(vd, dict) and isinstance(cd, dict):
            views_total, views_unique = vd.get("count", 0), vd.get("uniques", 0)
            clones_total, clones_unique = cd.get("count", 0), cd.get("uniques", 0)
            # Persist the day-wise breakdown, not just the 14-day rollup.
            _store_daily_traffic(r["name"], vd.get("views", []), cd.get("clones", []))
            traffic_ok += 1
        else:
            err = vd if isinstance(vd, Exception) else cd
            if isinstance(err, requests.HTTPError) and err.response is not None                     and err.response.status_code in (403, 404):
                traffic_denied += 1
            views_total = views_unique = clones_total = clones_unique = 0

        # Lifetime figures come from what we've accumulated, so they keep growing
        # after a day falls out of GitHub's 14-day window.
        lifetime = _lifetime_traffic(r["name"])

        # What we already know about this repo. When a GitHub call fails or isn't
        # ready, we keep the previous value rather than clobbering it with 0 —
        # a failed fetch is not evidence that the number is zero.
        prev = col.find_one(
            {"name": r["name"]},
            {
                "_id": 0, "stars": 1, "commits_last_year": 1, "commits_total": 1,
                "branches": 1, "watchers": 1, "license": 1, "commit_weeks": 1,
                **{k: 1 for k in _HEALTH_KEYS},
            },
        ) or {}

        activity = f["activity"]
        commit_weeks = prev.get("commit_weeks")
        if activity is _FAILED:
            commits_last_year = prev.get("commits_last_year", 0)
        elif activity is None:
            # 202 after retries: stats still being computed. Keep what we had.
            commits_last_year = prev.get("commits_last_year", 0)
            commits_pending += 1
        else:
            commits_last_year = sum(w.get("total", 0) for w in activity)
            commit_weeks = commit_weeks_from(activity)

        # All-time commits. commits_last_year only covers the last 52 weeks, so a
        # repo that was finished a year ago reports 0 there despite having hundreds.
        commits_total = f["commits"] if f["commits"] is not _FAILED else prev.get("commits_total", 0)
        branches = f["branches"] if f["branches"] is not _FAILED else prev.get("branches", 0)
        watchers = f["watchers"] if f["watchers"] is not _FAILED else prev.get("watchers", 0)
        referrers = f["referrers"] if f["referrers"] not in (_FAILED, None) else []
        popular_paths = f["paths"] if f["paths"] not in (_FAILED, None) else []

        if on_repo:
            # Finished `done` of `total`; name one that is still being fetched.
            on_repo(done, total, repos[min(done, total - 1)]["name"])

        # Compute new stars since previous snapshot
        current_stars = r.get("stargazers_count", 0)
        stars_delta = current_stars - prev["stars"] if prev.get("stars") is not None else 0

        doc = {
            "name": r["name"],
            # What the repository is known by when its name changes (repo_identity).
            "repo_id": r.get("id"),
            "full_name": full_name,
            "description": r.get("description") or "",
            "html_url": r["html_url"],
            "homepage": r.get("homepage") or "",
            "is_fork": r.get("fork", False),
            "is_archived": r.get("archived", False),
            "is_private": r.get("private", False),
            "language": r.get("language") or "",
            "languages": languages,
            "topics": r.get("topics", []),
            "stars": r.get("stargazers_count", 0),
            "forks": r.get("forks_count", 0),
            "watchers": watchers,
            "open_issues": r.get("open_issues_count", 0),
            "size": r.get("size", 0),
            "created_at": r.get("created_at"),
            "updated_at": r.get("updated_at"),
            # pushed_at is the last COMMIT push. updated_at moves on any metadata
            # change (a description edit, a star), so it is not "last updated" in
            # the sense anyone means.
            "pushed_at": r.get("pushed_at"),
            "commits_last_year": commits_last_year,
            "commits_total": commits_total,
            # Commits per week (and per weekday) over the last 52 weeks, for the
            # repository page. Missing until a sync after this field was added.
            **({"commit_weeks": commit_weeks} if commit_weeks is not None else {}),
            "branches": branches,
            # Last 14 days, straight from GitHub.
            "traffic_views_total": views_total,
            "traffic_views_unique": views_unique,
            "traffic_clones_total": clones_total,
            "traffic_clones_unique": clones_unique,
            # Everything we have ever recorded, accumulated day by day.
            "views_all_time": lifetime["views"],
            "views_uniques_all_time": lifetime["views_uniques"],
            "clones_all_time": lifetime["clones"],
            "clones_uniques_all_time": lifetime["clones_uniques"],
            "traffic_days_recorded": lifetime["days"],
            "referrers": referrers,
            "popular_paths": popular_paths,
            "stars_since_last_sync": stars_delta,
            "synced_at": synced_at,
            # Filled in by repo_health_service after this step; carried over so a
            # failed health check leaves the last known figures in place.
            **{k: prev[k] for k in _HEALTH_KEYS if k in prev},
            "license": ((r.get("license") or {}).get("spdx_id") or prev.get("license") or ""),
        }
        col.replace_one({"name": r["name"]}, doc, upsert=True)

        if done == 1:
            record_sync_day(synced_at, public_only)
        record_stars(r["name"], current_stars, synced_at, public_only)

    # Remove repos no longer owned
    current_names = [r["name"] for r in repos]
    col.delete_many({"name": {"$nin": current_names}})

    if traffic_denied:
        log.warning(
            "Traffic denied for %d/%d repos (403/404). The connected GitHub account needs the "
            "`public_repo` scope (or `repo` for private repos) — GitHub requires push "
            "access for the traffic API. Views and clones will read 0 until this is fixed.",
            traffic_denied,
            len(repos),
        )

    if commits_pending:
        log.info(
            "Commit stats still being computed by GitHub for %d repo(s); kept the "
            "previous values rather than zeroing them. They'll fill in next sync.",
            commits_pending,
        )

    return {
        "synced_at": synced_at.isoformat(),
        "total_repos": len(repos),
        "traffic_ok": traffic_ok,
        "traffic_denied": traffic_denied,
        "commits_pending": commits_pending,
    }


# Whitelisted so a caller can't sort on an arbitrary field.
SORT_FIELDS = {
    "name",
    "stars",
    "pushed_at",
    "updated_at",
    "forks",
    "watchers",
    "branches",
    "commits_total",
    "commits_last_year",
    "views_all_time",
    "traffic_views_total",
}


def get_repos(
    page: int = 1,
    per_page: int = 30,
    search: str = "",
    sort: str = "pushed_at",
    order: str = "desc",
    visibility: str = "all",
) -> dict:
    col = get_db()["repo_snapshots"]
    query: dict = {}
    if search:
        query["name"] = {"$regex": re.escape(search), "$options": "i"}

    if visibility == "public":
        query["is_private"] = False
    elif visibility == "private":
        query["is_private"] = True

    if sort not in SORT_FIELDS:
        sort = "stars"
    direction = 1 if order == "asc" else -1

    total = col.count_documents(query)
    skip = (page - 1) * per_page

    cursor = col.find(query, {"_id": 0, "owner_id": 0})

    if sort == "name":
        # Collation strength 1 makes A–Z case- and accent-insensitive, so "Zebra"
        # doesn't sort before "apple" the way a raw bytewise sort would.
        cursor = cursor.collation({"locale": "en", "strength": 1})
        # No tie-break here: name is already unique, and appending ("name", 1)
        # would produce [("name", -1), ("name", 1)] — a duplicate key that
        # silently cancels the descending direction.
        spec = [("name", direction)]
    else:
        # Tie-break on name so pagination is stable when many repos share a value
        # (dozens sit at 0 stars) — otherwise rows repeat or vanish between pages.
        spec = [(sort, direction), ("name", 1)]

    docs = list(cursor.sort(spec).skip(skip).limit(per_page))

    return {"data": docs, "total": total, "page": page, "per_page": per_page}


def get_repo(name: str) -> dict | None:
    return get_db()["repo_snapshots"].find_one({"name": name}, {"_id": 0, "owner_id": 0})


_STAR_POINTS = 240


def get_star_history(repo_name: str) -> list:
    """Stars over time: one point per day (the day's last), thinned to at most
    _STAR_POINTS evenly spaced points so years of backfilled history stay light."""
    by_day: dict[str, dict] = {}
    for d in (get_db()["star_snapshots"]
              .find({"repo": repo_name}, {"_id": 0, "stars": 1, "captured_at": 1, "seen_until": 1})
              .sort("captured_at", 1)):
        # A stretch of an unchanged count is two points: first and last seen.
        for at in (d.get("captured_at"), d.get("seen_until")):
            if at is None:
                continue
            key = at.date().isoformat() if hasattr(at, "date") else str(at)
            by_day[key] = {"stars": d["stars"], "captured_at": at}
    docs = list(by_day.values())
    if len(docs) > _STAR_POINTS:
        step = len(docs) / _STAR_POINTS
        docs = [docs[int(i * step)] for i in range(_STAR_POINTS - 1)] + [docs[-1]]
    for d in docs:
        if hasattr(d.get("captured_at"), "isoformat"):
            d["captured_at"] = d["captured_at"].isoformat()
    return docs


STALE_AFTER_DAYS = 365


def repo_hygiene(rows: list[dict], now: datetime | None = None) -> dict:
    """Upkeep checks over the repositories the user owns (forks left out):
    untouched for a year, and public ones missing a description, license or topics,
    which is what people look for before trusting or finding a project."""
    now = now or datetime.now(timezone.utc)

    def ref(r):
        return {"name": r["name"], "html_url": r.get("html_url", "")}

    def pushed(r):
        v = r.get("pushed_at")
        if isinstance(v, str) and v:
            return datetime.fromisoformat(v.replace("Z", "+00:00"))
        if isinstance(v, datetime):
            return v if v.tzinfo else v.replace(tzinfo=timezone.utc)
        return None

    live = [r for r in rows if not r.get("is_archived")]
    public = [r for r in live if not r.get("is_private")]
    stale = [r for r in live if pushed(r) and (now - pushed(r)).days > STALE_AFTER_DAYS]
    stale.sort(key=lambda r: pushed(r))
    return {
        "checked": len(rows),
        "archived": len(rows) - len(live),
        "stale": [ref(r) for r in stale],
        "no_description": [ref(r) for r in live if not (r.get("description") or "").strip()],
        "no_license": [ref(r) for r in public if not r.get("license")],
        "no_topics": [ref(r) for r in public if not r.get("topics")],
        "public": len(public),
    }


def get_overview() -> dict:
    col = get_db()["repo_snapshots"]
    empty = {
        "total_repos": 0, "public_repos": 0, "private_repos": 0,
        "total_stars": 0, "total_forks": 0, "total_watchers": 0,
        "total_views": 0, "total_views_unique": 0, "total_clones": 0,
        "total_clones_unique": 0, "total_commits_year": 0, "total_commits": 0,
        "total_branches": 0, "traffic_days_recorded": 0,
        "top_languages": [], "primary_languages": [], "hygiene": repo_hygiene([]),
        "most_starred": [], "most_viewed": [], "synced_at": None,
    }

    proj = {
        "_id": 0, "name": 1, "stars": 1, "forks": 1, "language": 1,
        "html_url": 1, "description": 1, "is_private": 1, "watchers": 1,
        "commits_last_year": 1, "commits_total": 1, "branches": 1, "pushed_at": 1,
        "traffic_views_total": 1, "traffic_views_unique": 1, "views_all_time": 1,
    }

    # Everything this endpoint needs from repo_snapshots, in one pass: totals,
    # languages, top-by-stars, top-by-views and the latest synced_at. $facet forks
    # one scan into the five results instead of five round trips to the database.
    faceted = list(col.aggregate([
        {"$facet": {
            "stats": [
                {"$group": {
                    "_id": None,
                    "total_repos": {"$sum": 1},
                    # $cond over the boolean rather than two extra count queries.
                    "private_repos": {"$sum": {"$cond": ["$is_private", 1, 0]}},
                    "total_stars": {"$sum": "$stars"},
                    "total_forks": {"$sum": "$forks"},
                    "total_watchers": {"$sum": "$watchers"},
                    "total_branches": {"$sum": "$branches"},
                    # Your commits, not other people's: a fork carries the history of
                    # the repository it was copied from (often thousands of commits by
                    # others), so forks are left out of the commit totals.
                    "total_commits_year": {"$sum": {"$cond": ["$is_fork", 0, "$commits_last_year"]}},
                    "total_commits": {"$sum": {"$cond": ["$is_fork", 0, "$commits_total"]}},
                }},
                {"$project": {"_id": 0}},
            ],
            "languages": [
                {"$project": {"languages": {"$objectToArray": "$languages"}}},
                {"$unwind": "$languages"},
                {"$group": {
                    "_id": "$languages.k",
                    "bytes": {"$sum": "$languages.v"},
                    "count": {"$sum": 1},
                }},
                {"$sort": {"bytes": -1}},
                {"$limit": 8},
            ],
            # Repositories by their main language. Byte counts favour whatever is
            # bulkiest (notebooks, vendored code), so this counts repositories.
            "primary_languages": [
                {"$match": {"is_fork": {"$ne": True}, "language": {"$nin": ["", None]}}},
                {"$group": {"_id": "$language", "count": {"$sum": 1}}},
                {"$sort": {"count": -1, "_id": 1}},
            ],
            "hygiene": [
                {"$match": {"is_fork": {"$ne": True}}},
                {"$project": {"_id": 0, "name": 1, "html_url": 1, "description": 1, "topics": 1,
                              "license": 1, "pushed_at": 1, "is_archived": 1, "is_private": 1}},
            ],
            "most_starred": [{"$sort": {"stars": -1}}, {"$limit": 10}, {"$project": proj}],
            "most_viewed": [
                {"$sort": {"views_all_time": -1}}, {"$limit": 10}, {"$project": proj},
            ],
            "latest": [
                {"$sort": {"synced_at": -1}}, {"$limit": 1},
                {"$project": {"_id": 0, "synced_at": 1}},
            ],
        }},
    ]))

    result = faceted[0] if faceted else {}
    stats_agg = result.get("stats") or []
    if not stats_agg:
        return empty

    stats = dict(stats_agg[0])
    stats["public_repos"] = stats["total_repos"] - stats["private_repos"]

    # Traffic totals come from the accumulated day-wise store, not from each repo's
    # 14-day rollup — so these keep climbing as history builds, and re-syncing the
    # same window doesn't double-count.
    traffic = list(_traffic_col().aggregate([
        {"$facet": {
            "totals": [
                {"$group": {
                    "_id": None,
                    "total_views": {"$sum": "$views"},
                    "total_views_unique": {"$sum": "$views_uniques"},
                    "total_clones": {"$sum": "$clones"},
                    "total_clones_unique": {"$sum": "$clones_uniques"},
                }},
                {"$project": {"_id": 0}},
            ],
            # Counted server-side. `distinct("date")` shipped every recorded day
            # back over the wire only to take its length — a list that grows
            # forever by design, since this history is never pruned.
            "days": [{"$group": {"_id": "$date"}}, {"$count": "n"}],
        }},
    ]))
    traffic_result = traffic[0] if traffic else {}
    totals = traffic_result.get("totals") or []
    days = traffic_result.get("days") or []

    if totals:
        stats.update(totals[0])
        stats["traffic_days_recorded"] = days[0]["n"] if days else 0
    else:
        stats.update({
            "total_views": 0, "total_views_unique": 0,
            "total_clones": 0, "total_clones_unique": 0,
            "traffic_days_recorded": 0,
        })

    top_languages = [
        {"name": d["_id"], "bytes": d["bytes"], "count": d["count"]}
        for d in result.get("languages", [])
    ]

    primary = result.get("primary_languages") or []
    # Eight named slices at most; the rest are one "Other".
    primary_languages = [{"name": d["_id"], "count": d["count"]} for d in primary[:7]]
    if len(primary) > 7:
        primary_languages.append({"name": "Other", "count": sum(d["count"] for d in primary[7:])})

    latest = result.get("latest") or []
    synced_at = latest[0]["synced_at"].isoformat() if latest and latest[0].get("synced_at") else None

    return {
        **stats,
        "top_languages": top_languages,
        "primary_languages": primary_languages,
        "hygiene": repo_hygiene(result.get("hygiene") or []),
        "most_starred": result.get("most_starred", []),
        "most_viewed": result.get("most_viewed", []),
        "synced_at": synced_at,
    }
