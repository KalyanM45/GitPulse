import logging
from datetime import datetime, timedelta, timezone

from ..tenant import current
from ..tenant import tenant_db as get_db

from .github_service import (
    fetch_contributions_by_repository,
    fetch_contributions_graphql,
    fetch_user_created_year,
)

log = logging.getLogger(__name__)

# Older years rarely change, so a sync refreshes only this year and last year,
# and the rest once a week (or when one is missing). One GraphQL call per year
# adds up for accounts that are ten-plus years old.
_FULL_REFRESH_EVERY = timedelta(days=7)


def sync_contributions() -> dict:
    db  = get_db()
    col = db["contributions"]
    username = current().github_login
    synced_at    = datetime.now(timezone.utc)
    current_year = synced_at.year

    # Remove legacy docs that have no year field
    col.delete_many({"year": {"$exists": False}})

    created_year = fetch_user_created_year()
    years_synced = 0

    stored = {d["year"]: d.get("synced_at") for d in col.find({}, {"year": 1, "synced_at": 1})}

    def due(year: int) -> bool:
        if year >= current_year - 1 or year not in stored:
            return True
        at = stored[year]
        if at is None:
            return True
        if at.tzinfo is None:
            at = at.replace(tzinfo=timezone.utc)
        return synced_at - at >= _FULL_REFRESH_EVERY

    for year in range(created_year, current_year + 1):
        if not due(year):
            continue
        try:
            data = fetch_contributions_graphql(username, year)
        except Exception:
            log.warning("Couldn't fetch %s's contributions for %d; keeping what was stored.",
                        username, year, exc_info=True)
            continue
        doc = {
            "username":            username,
            "year":                year,
            "synced_at":           synced_at,
            "total_contributions": data["total_contributions"],
            "total_commits":       data["total_commits"],
            "total_issues":        data["total_issues"],
            "total_prs":           data["total_prs"],
            "total_reviews":       data["total_reviews"],
            "restricted":          data.get("restricted", 0),
            "weeks":               data["weeks"],
        }
        col.replace_one({"year": year}, doc, upsert=True)
        years_synced += 1

    total_all_time = sum(d.get("total_contributions") or 0 for d in col.find(
        {"year": {"$gte": created_year}}, {"total_contributions": 1}))

    # Where the last 12 months went, per repository, organizations included. Its
    # own collection: a document without `year` in `contributions` would be
    # removed by the legacy clean-up above.
    try:
        by_repo = fetch_contributions_by_repository(username)
        db["contribution_repos"].replace_one(
            {"kind": "last_year"},
            {"kind": "last_year", "synced_at": synced_at, "repos": by_repo},
            upsert=True,
        )
    except Exception:
        log.warning("Could not read contributions by repository.", exc_info=True)

    return {
        "synced_at":           synced_at.isoformat(),
        "years_synced":        years_synced,
        "total_all_time":      total_all_time,
        "total_contributions": total_all_time,
    }


def get_contributions_summary(with_latest: bool = False) -> dict:
    """Per-year totals, newest first.

    `with_latest` additionally embeds the full document for the most recent year.
    The dashboard cannot know which year to ask for until this response tells it,
    so fetching the heatmap was strictly sequential: summary, then year. Returning
    the year the dashboard is certain to open with collapses that into one request.
    """
    docs = list(
        get_db()["contributions"]
        .find(
            {"year": {"$exists": True}},
            {"_id": 0, "year": 1, "total_contributions": 1, "total_commits": 1,
             "total_issues": 1, "total_prs": 1, "total_reviews": 1, "synced_at": 1},
        )
        .sort("year", -1)
    )
    if not docs:
        return {"years": [], "total_all_time": 0, "synced_at": None}

    total_all_time = sum(d.get("total_contributions", 0) for d in docs)
    for d in docs:
        if hasattr(d.get("synced_at"), "isoformat"):
            d["synced_at"] = d["synced_at"].isoformat()

    summary = {
        "years":          docs,
        "total_all_time": total_all_time,
        "synced_at":      docs[0]["synced_at"] if docs else None,
    }
    if with_latest:
        # docs is sorted newest-first, so docs[0] is the year the dashboard opens on.
        summary["latest"] = get_contributions_year(docs[0]["year"])
    return summary


def get_contributions_year(year: int) -> dict | None:
    doc = get_db()["contributions"].find_one(
        {"year": year}, {"_id": 0, "owner_id": 0}
    )
    if doc and doc.get("synced_at"):
        doc["synced_at"] = doc["synced_at"].isoformat()
    return doc


def get_contributions_by_repository() -> dict:
    """Last 12 months of contributions per repository, most first. Repositories
    the user owns are marked, so organization and outside work stand apart."""
    doc = get_db()["contribution_repos"].find_one({"kind": "last_year"}, {"_id": 0, "owner_id": 0}) or {}
    me = current().github_login.lower()
    repos = [{**r, "own": r.get("owner", "").lower() == me} for r in doc.get("repos", [])]
    # The public demo shows only public repositories.
    if current().public_repos is not None:
        repos = [r for r in repos if not r.get("is_private")]
    synced = doc.get("synced_at")
    return {
        "repos": repos,
        "total": sum(r["total"] for r in repos),
        "outside_total": sum(r["total"] for r in repos if not r["own"]),
        "synced_at": synced.isoformat() if hasattr(synced, "isoformat") else synced,
    }
