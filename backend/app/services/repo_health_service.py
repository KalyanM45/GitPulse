"""Issues, pull requests and releases of the user's repositories.

Run after the repository sync. For each owned repository that isn't a fork or
archived, one batched GraphQL request (a few repositories at a time) brings:

  - open issues and open pull requests (GitHub's `open_issues_count` lumps the two
    together, so the repository list over-counts issues without this);
  - which open items are waiting for the owner: someone else opened it, it isn't a
    bot, and the owner wasn't the last to comment or review;
  - time to close an issue and to merge a pull request opened by someone else,
    over the 30 most recently updated ones (the owner's own, bots' and pull
    requests their own author merged are left out: they say nothing about how
    quickly others get an answer). Each span is kept, so the overall figure is a
    median over every item rather than a median of per-repository medians;
  - releases and how often their files were downloaded;
  - the license;
  - forks people kept working on: pushed to after they were made.

The figures are written onto each repo_snapshots document, and the waiting items
are replaced as a whole in `attention_items` on every sync.
"""

import logging
from datetime import datetime, timezone
from statistics import median

from ..tenant import current, tenant_db as get_db
from .github_service import fetch_repos_health

log = logging.getLogger(__name__)

# Items that have been quiet this long are probably abandoned rather than waiting.
_MAX_WAITING_DAYS = 365


def _parse(ts: str | None) -> datetime | None:
    if not ts:
        return None
    return datetime.fromisoformat(ts.replace("Z", "+00:00"))


def _is_bot(author: dict | None) -> bool:
    if not author:
        return True  # a deleted account ("ghost"): nobody to answer
    return author.get("__typename") == "Bot" or author.get("login", "").endswith("[bot]")


def _spans(pairs: list[tuple[datetime | None, datetime | None]]) -> list[float]:
    return [round((b - a).total_seconds() / 3600, 3) for a, b in pairs if a and b and b >= a]


def _hours(spans: list[float]) -> float | None:
    return round(median(spans), 1) if spans else None


def _last(conn: dict | None) -> dict | None:
    nodes = (conn or {}).get("nodes") or []
    return nodes[-1] if nodes else None


def _waiting(node: dict, kind: str, me: str, now: datetime) -> dict | None:
    """The item, if it is waiting for the owner; None otherwise."""
    author = node.get("author")
    if _is_bot(author) or (author or {}).get("login", "").lower() == me:
        return None
    if kind == "pr" and node.get("isDraft"):
        return None

    # The latest word on it: a comment, or for a pull request also a review.
    latest = [x for x in (_last(node.get("comments")), _last(node.get("reviews"))) if x]
    latest.sort(key=lambda x: x.get("createdAt") or "")
    last = latest[-1] if latest else None
    if last and (last.get("author") or {}).get("login", "").lower() == me:
        return None  # the owner answered last: the ball is in the other court
    if last and _is_bot(last.get("author")):
        last = None  # a bot's comment (CI, auto-reply) isn't an answer

    since = _parse((last or {}).get("createdAt")) or _parse(node.get("createdAt"))
    if not since or (now - since).days > _MAX_WAITING_DAYS:
        return None
    return {
        "kind": kind,
        "number": node.get("number"),
        "title": node.get("title", ""),
        "url": node.get("url", ""),
        "author": (author or {}).get("login", ""),
        "created_at": _parse(node.get("createdAt")),
        "waiting_since": since,
        "comments": ((node.get("comments") or {}).get("totalCount")) or 0,
        "replied": bool(last),
    }


def _by_others(nodes: list[dict], me: str) -> list[dict]:
    return [n for n in nodes
            if not _is_bot(n.get("author")) and (n.get("author") or {}).get("login", "").lower() != me]


def _reviewed_merges(nodes: list[dict], me: str) -> list[dict]:
    """Pull requests by others that someone other than their author merged: a
    collaborator merging their own work in seconds isn't anyone waiting."""
    return [n for n in _by_others(nodes, me)
            if ((n.get("mergedBy") or {}).get("login") or "").lower()
            != ((n.get("author") or {}).get("login") or "").lower()]


def _active_forks(nodes: list[dict]) -> list[dict]:
    """Forks with a push of their own. A new fork carries over the original's last
    push, so only one clearly later than the fork itself counts."""
    out = []
    for n in nodes:
        made, pushed = _parse((n or {}).get("createdAt")), _parse((n or {}).get("pushedAt"))
        if made and pushed and (pushed - made).total_seconds() > 3600:
            out.append({"full_name": n["nameWithOwner"], "url": n["url"], "pushed_at": n["pushedAt"],
                        "stars": n.get("stargazerCount") or 0})
    return out


def summarize(raw: dict, me: str, now: datetime) -> tuple[dict, list[dict]]:
    """One repository's figures, and the items waiting for the owner."""
    issues = (raw.get("issueList") or {}).get("nodes") or []
    prs = (raw.get("prList") or {}).get("nodes") or []
    waiting = [w for w in (_waiting(n, "issue", me, now) for n in issues) if w]
    waiting += [w for w in (_waiting(n, "pr", me, now) for n in prs) if w]

    releases = (raw.get("releases") or {}).get("nodes") or []
    downloads = sum(
        a.get("downloadCount", 0)
        for r in releases for a in ((r.get("releaseAssets") or {}).get("nodes") or [])
    )
    latest = next((r for r in releases if not r.get("isPrerelease")), releases[0] if releases else None)

    issue_spans = _spans([
        (_parse(n.get("createdAt")), _parse(n.get("closedAt")))
        for n in _by_others((raw.get("closedIssues") or {}).get("nodes") or [], me)
    ])
    merge_spans = _spans([
        (_parse(n.get("createdAt")), _parse(n.get("mergedAt")))
        for n in _reviewed_merges((raw.get("mergedPrs") or {}).get("nodes") or [], me)
    ])

    license_info = raw.get("licenseInfo") or {}
    # The 30 most recently pushed: with all 30 active there are probably more.
    active_forks = _active_forks((raw.get("forks") or {}).get("nodes") or [])
    figures = {
        "open_issues_only": (raw.get("openIssues") or {}).get("totalCount", 0),
        "open_prs": (raw.get("openPrs") or {}).get("totalCount", 0),
        "bot_prs_open": sum(1 for n in prs if _is_bot(n.get("author"))),
        "waiting_count": len(waiting),
        "median_issue_close_hours": _hours(issue_spans),
        "median_pr_merge_hours": _hours(merge_spans),
        "issue_close_spans": issue_spans,
        "pr_merge_spans": merge_spans,
        "releases_count": (raw.get("releases") or {}).get("totalCount", 0),
        "release_downloads": downloads,
        "latest_release": {
            "tag": latest.get("tagName", ""),
            "name": latest.get("name") or latest.get("tagName", ""),
            "published_at": latest.get("publishedAt"),
            "url": latest.get("url", ""),
        } if latest else None,
        "active_forks_count": len(active_forks),
        "active_forks": active_forks[:5],
        # NOASSERTION: a license file GitHub couldn't identify. Still a license.
        "license": license_info.get("spdxId") or license_info.get("name") or "",
    }
    return figures, waiting


def sync_health() -> dict:
    db = get_db()
    col = db["repo_snapshots"]
    me = current().github_login.lower()
    now = datetime.now(timezone.utc)

    repos = list(col.find(
        {"is_fork": {"$ne": True}, "is_archived": {"$ne": True}},
        {"_id": 0, "name": 1, "full_name": 1},
    ))
    by_full = {r["full_name"]: r["name"] for r in repos if r.get("full_name")}
    if not by_full:
        db["attention_items"].delete_many({})
        return {"repos_checked": 0, "waiting": 0}

    raw = fetch_repos_health(list(by_full))

    items: list[dict] = []
    for full, data in raw.items():
        name = by_full.get(full)
        if not name:
            continue
        figures, waiting = summarize(data, me, now)
        col.update_one({"name": name}, {"$set": {**figures, "health_synced_at": now}})
        items += [{**w, "repo": name} for w in waiting]

    # Replaced per repository that was checked (an item answered or closed since
    # the last sync is gone), and dropped for repositories no longer counted
    # (archived, forked, deleted). A repository whose batch failed keeps its items.
    checked = [by_full[f] for f in raw if f in by_full]
    db["attention_items"].delete_many({"$or": [
        {"repo": {"$in": checked}},
        {"repo": {"$nin": list(by_full.values())}},
    ]})
    if items:
        db["attention_items"].insert_many(items)
    return {"repos_checked": len(raw), "waiting": len(items)}


def _iso(v):
    return v.isoformat() if hasattr(v, "isoformat") else v


def get_attention(limit: int = 200) -> dict:
    """What is waiting for the owner, longest-waiting first, with repository totals."""
    db = get_db()
    items = list(db["attention_items"].find({}, {"_id": 0, "owner_id": 0})
                 .sort("waiting_since", 1).limit(limit))
    for it in items:
        for k in ("created_at", "waiting_since"):
            it[k] = _iso(it.get(k))

    totals = list(db["repo_snapshots"].aggregate([
        {"$match": {"health_synced_at": {"$exists": True},
                    "is_fork": {"$ne": True}, "is_archived": {"$ne": True}}},
        {"$group": {
            "_id": None,
            "open_issues": {"$sum": "$open_issues_only"},
            "open_prs": {"$sum": "$open_prs"},
            "bot_prs_open": {"$sum": "$bot_prs_open"},
            "waiting": {"$sum": "$waiting_count"},
            "release_downloads": {"$sum": "$release_downloads"},
            "releases": {"$sum": "$releases_count"},
            "issue_close": {"$push": "$median_issue_close_hours"},
            "pr_merge": {"$push": "$median_pr_merge_hours"},
            "issue_spans": {"$push": "$issue_close_spans"},
            "merge_spans": {"$push": "$pr_merge_spans"},
            "checked": {"$sum": 1},
        }},
    ]))
    t = totals[0] if totals else {}

    def pooled(span_lists, medians) -> tuple[float | None, int | None]:
        """The median over every item, and how many items it rests on. Repositories
        synced before spans were kept only have their own median: then it's the
        median of those, with no item count."""
        spans = [v for lst in span_lists or [] if isinstance(lst, list) for v in lst]
        if spans:
            return round(median(spans), 1), len(spans)
        vals = [v for v in medians or [] if v is not None]
        return (round(median(vals), 1), None) if vals else (None, None)

    issue_close, issue_n = pooled(t.get("issue_spans"), t.get("issue_close"))
    pr_merge, pr_n = pooled(t.get("merge_spans"), t.get("pr_merge"))

    return {
        "items": items,
        "totals": {
            "open_issues": t.get("open_issues", 0),
            "open_prs": t.get("open_prs", 0),
            "bot_prs_open": t.get("bot_prs_open", 0),
            "waiting": t.get("waiting", 0),
            "release_downloads": t.get("release_downloads", 0),
            "releases": t.get("releases", 0),
            "median_issue_close_hours": issue_close,
            "median_pr_merge_hours": pr_merge,
            "issue_close_count": issue_n,
            "pr_merge_count": pr_n,
            "repos_checked": t.get("checked", 0),
        },
    }
