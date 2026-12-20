"""The repository page (/api/repos/{name}/analytics): one repository's traffic,
stars and standing, with unrecorded days left as gaps rather than zeros."""

from datetime import date, datetime

import mongomock
import pytest
from bson import ObjectId

from app import database, tenant
from app.services import insights_service as ins
from app.services import repo_analytics_service as ra
from app.services.repo_service import commit_weeks_from

TODAY = date(2026, 12, 3)


@pytest.fixture
def db(monkeypatch):
    database._client = mongomock.MongoClient()
    monkeypatch.setattr(ins, "_today", lambda: TODAY)
    t = tenant.Tenant(ObjectId(), 1, "alice", "tok")
    with tenant.use(t):
        yield tenant.tenant_db()
    database._client = None


def at(day: str) -> datetime:
    return datetime.fromisoformat(f"{day}T12:00:00")


def _traffic(d, repo, day, views, uniques=1, clones=0):
    d["traffic_daily"].insert_one({"repo": repo, "date": day, "views": views, "views_uniques": uniques,
                                   "clones": clones, "clones_uniques": min(clones, 1)})


def test_unknown_repository_is_none(db):
    assert ra.get_repo_analytics("nope", 7) is None


def test_one_repository_only_with_rank_and_share(db):
    d = db
    d["repo_snapshots"].insert_many([
        {"name": "a", "stars": 5, "created_at": "2025-01-01T00:00:00Z"},
        {"name": "b", "stars": 1, "created_at": "2025-01-01T00:00:00Z"},
    ])
    d["star_snapshots"].insert_one({"repo": "a", "stars": 3, "captured_at": at("2026-11-20")})
    d["star_snapshots"].insert_one({"repo": "a", "stars": 5, "captured_at": at("2026-12-03")})
    d["star_snapshots"].insert_one({"repo": "b", "stars": 1, "captured_at": at("2026-12-03")})
    for day in ("2026-11-27", "2026-11-28", "2026-12-01"):
        _traffic(d, "a", day, 10, clones=2)
        _traffic(d, "b", day, 30)

    out = ra.get_repo_analytics("a", 7)
    t = out["traffic"]
    assert t["views"] == 30 and t["clones"] == 6  # b's views aren't counted
    # Dec 3's sync covers the week: a missing row there is a day with 0 views,
    # except at the end: after the last day with traffic (Dec 1), the last two
    # days aren't reported by GitHub yet, so they're not known rather than 0.
    assert [p["views"] for p in t["days"]] == [10, 10, 0, 0, 10, None, None]
    assert t["views_uniques"] == 3
    assert out["stars"]["gained"] == 2
    assert out["standing"] == {"rank": 2, "repos_viewed": 2, "share": 0.25}
    # Nov 27 is a Friday, Nov 28 a Saturday, Dec 1 a Tuesday (index 0 = Sunday).
    w = out["weekday_views"]
    assert w["avg"][5] == 10 and w["avg"][6] == 10 and w["avg"][2] == 10 and w["avg"][0] == 0
    assert out["range"]["bucket_days"] == 1 and out["range"]["start"] == "2026-11-27"
    # Once GitHub has figures for Dec 3 (here for b), a's missing rows are 0.
    _traffic(d, "b", "2026-12-03", 4)
    assert [p["views"] for p in ra.get_repo_analytics("a", 7)["traffic"]["days"]][-2:] == [0, 0]


def test_days_before_the_repository_existed_are_not_recorded(db):
    d = db
    d["repo_snapshots"].insert_one({"name": "new", "stars": 0, "created_at": "2026-12-01T08:00:00Z"})
    d["repo_snapshots"].insert_one({"name": "old", "stars": 0, "created_at": "2024-01-01T00:00:00Z"})
    d["star_snapshots"].insert_one({"repo": "old", "stars": 0, "captured_at": at("2026-12-03")})
    _traffic(d, "old", "2026-11-01", 4)
    _traffic(d, "new", "2026-12-02", 7)

    days = ra.get_repo_analytics("new", 7)["traffic"]["days"]
    by = {p["date"]: p["views"] for p in days}
    assert by["2026-11-30"] is None and by["2026-12-01"] == 0 and by["2026-12-02"] == 7

    # All time starts at the repository's creation, not the account's first record.
    out = ra.get_repo_analytics("new", 0)
    assert out["range"]["start"] == "2026-12-01"
    assert out["standing"]["rank"] == 1


def test_commit_weeks_from_github_activity():
    weeks = commit_weeks_from([
        {"week": 1764460800, "total": 3, "days": [0, 1, 2, 0, 0, 0, 0]},  # Sun 2025-11-30
        {"total": 1},  # malformed: skipped
    ])
    assert weeks == [{"week": "2025-11-30", "total": 3, "days": [0, 1, 2, 0, 0, 0, 0]}]
