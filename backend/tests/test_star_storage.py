"""Star history stored per change, not per sync: the same charts and numbers from a
fraction of the rows, and the one-time cleanup of older history changes nothing
anyone sees."""

import copy
import random
from datetime import date, datetime, timedelta, timezone

import mongomock
import pytest
from bson import ObjectId

from app import database, tenant
from app.services import insights_service as ins
from app.services import repo_analytics_service as ra
from app.services import repo_service
from app.services.repo_service import get_star_history, record_stars, record_sync_day
from app.services.star_service import compact_star_history

TODAY = date(2026, 12, 3)


@pytest.fixture
def db(monkeypatch):
    database._client = mongomock.MongoClient()
    monkeypatch.setattr(ins, "_today", lambda: TODAY)
    t = tenant.Tenant(ObjectId(), 1, "alice", "tok")
    with tenant.use(t):
        yield tenant.tenant_db()
    database._client = None


def raw():
    return database.get_db()


def test_a_sync_that_sees_the_same_count_adds_no_row(db):
    t0 = datetime(2026, 12, 1, 6, tzinfo=timezone.utc)
    for h, stars in enumerate([5, 5, 5, 6, 6, 5]):
        record_stars("a", stars, t0 + timedelta(hours=h))
    rows = list(raw()["star_snapshots"].find({}, {"_id": 0, "owner_id": 0}).sort("captured_at", 1))
    assert [r["stars"] for r in rows] == [5, 6, 5]
    assert rows[0]["seen_until"] == (t0 + timedelta(hours=2)).replace(tzinfo=None)
    assert rows[1]["seen_until"] == (t0 + timedelta(hours=4)).replace(tzinfo=None)
    assert "seen_until" not in rows[2]


def test_backfilled_history_isnt_extended(db):
    raw()["star_snapshots"].insert_one({"owner_id": tenant.current().user_id, "repo": "a", "stars": 5,
                                        "captured_at": datetime(2026, 1, 1), "backfilled": True})
    record_stars("a", 5, datetime(2026, 12, 1, tzinfo=timezone.utc))
    assert raw()["star_snapshots"].count_documents({"backfilled": {"$ne": True}}) == 1


def test_each_account_keeps_its_own_history(db):
    record_stars("a", 5, datetime(2026, 12, 1, tzinfo=timezone.utc))
    with tenant.use(tenant.Tenant(ObjectId(), 2, "bob", "tok")):
        record_stars("a", 5, datetime(2026, 12, 2, tzinfo=timezone.utc))
        record_sync_day(datetime(2026, 12, 2, tzinfo=timezone.utc))
    assert raw()["star_snapshots"].count_documents({}) == 2
    assert ins._sync_days(db) == [date(2026, 12, 1)]  # bob's day isn't alice's


def test_sync_days_are_counted_once(db):
    for h in range(5):
        record_sync_day(datetime(2026, 12, 1, h, tzinfo=timezone.utc))
    record_sync_day(datetime(2026, 12, 2, tzinfo=timezone.utc))
    assert ins._sync_days(db) == [date(2026, 12, 1), date(2026, 12, 2)]


def test_the_star_chart_shows_flat_stretches_and_the_latest_check(db):
    t0 = datetime(2026, 11, 1, 6, tzinfo=timezone.utc)
    for day in range(20):
        record_stars("a", 10 if day < 15 else 12, t0 + timedelta(days=day))
    pts = [(p["captured_at"][:10], p["stars"]) for p in get_star_history("a")]
    assert pts == [("2026-11-01", 10), ("2026-11-15", 10), ("2026-11-16", 12), ("2026-11-20", 12)]


def _old_style_history(seed: int):
    """Fake history the way syncs used to write it: a row per repository per sync,
    several syncs a day, some days skipped, counts that go up and sometimes down."""
    rng = random.Random(seed)
    owner = tenant.current().user_id
    stars = {"a": 3, "b": 0, "c": 40}
    db = raw()
    for name, n in stars.items():
        db["repo_snapshots"].insert_one({"owner_id": owner, "name": name, "stars": n,
                                         "created_at": "2025-06-01T00:00:00Z"})
    rows, day = [], date(2026, 6, 1)
    while day <= TODAY:
        if rng.random() < 0.8:  # some days nobody synced
            for _ in range(rng.randint(1, 4)):
                at = datetime.combine(day, datetime.min.time()) + timedelta(minutes=rng.randint(0, 1439))
                for name in stars:
                    r = rng.random()
                    stars[name] = max(0, stars[name] + (1 if r < 0.08 else -1 if r < 0.1 else 0))
                    rows.append({"owner_id": owner, "repo": name, "stars": stars[name], "captured_at": at})
            for name in stars:
                for vd in range(2):
                    db["traffic_daily"].update_one(
                        {"owner_id": owner, "repo": name, "date": (day - timedelta(days=vd)).isoformat()},
                        {"$set": {"views": rng.randint(0, 9), "views_uniques": 1, "clones": 0, "clones_uniques": 0}},
                        upsert=True)
        day += timedelta(days=1)
    rows.sort(key=lambda r: r["captured_at"])
    db["star_snapshots"].insert_many(rows)
    # Backfilled history from before tracking began.
    db["star_snapshots"].insert_many([
        {"owner_id": owner, "repo": "c", "stars": n, "captured_at": datetime(2026, 5, d, 23, 59, 59), "backfilled": True}
        for d, n in ((1, 30), (10, 35), (20, 38))])
    for name, n in stars.items():
        db["repo_snapshots"].update_one({"owner_id": owner, "name": name}, {"$set": {"stars": n}})
    return len(rows)


def _chart_values(points):
    """The star chart as a step function: the count on each day."""
    out, last = {}, None
    by_day = {p["captured_at"][:10]: p["stars"] for p in points}
    d = date.fromisoformat(min(by_day))
    while d <= TODAY:
        last = by_day.get(d.isoformat(), last)
        out[d] = last
        d += timedelta(days=1)
    return out


def _views(r):
    return {k: v for k, v in r.items() if k != "star_history"}


@pytest.mark.parametrize("seed", [1, 2, 3])
def test_compacting_old_history_changes_nothing_anyone_sees(db, seed):
    n = _old_style_history(seed)
    ranges = (7, 30, 90, 0)
    before = {
        "insights": {d: ins.get_insights(d) for d in (7, 30, 90, 365)},
        "repo": {(name, d): ra.get_repo_analytics(name, d) for name in "abc" for d in ranges},
    }
    preview = compact_star_history(raw())
    assert raw()["star_snapshots"].count_documents({}) == n + 3  # a preview changes nothing
    result = compact_star_history(raw(), apply=True)
    assert result["delete"] == preview["delete"] > n * 0.6  # most rows were repeats
    after = {
        "insights": {d: ins.get_insights(d) for d in (7, 30, 90, 365)},
        "repo": {(name, d): ra.get_repo_analytics(name, d) for name in "abc" for d in ranges},
    }
    assert after["insights"] == before["insights"]
    for k in before["repo"]:
        assert _views(after["repo"][k]) == _views(before["repo"][k])
        # The chart draws the same counts on every day...
        assert _chart_values(after["repo"][k]["star_history"]) == _chart_values(before["repo"][k]["star_history"])
        # ...from the first point to the latest one.
        assert after["repo"][k]["star_history"][-1]["captured_at"][:10] == before["repo"][k]["star_history"][-1]["captured_at"][:10]
    # Running it again finds nothing more to do.
    assert compact_star_history(raw(), apply=True)["delete"] == 0
    assert _views(ra.get_repo_analytics("a", 30)) == _views(before["repo"][("a", 30)])


def test_new_syncs_after_compacting_carry_on_the_history(db):
    _old_style_history(4)
    compact_star_history(raw(), apply=True)
    before = copy.deepcopy(get_star_history("a"))
    last = before[-1]["stars"]
    t = datetime(2026, 12, 3, 20, tzinfo=timezone.utc)
    record_stars("a", last, t)
    record_stars("a", last + 1, t + timedelta(minutes=1))
    after = get_star_history("a")
    assert after[-1]["stars"] == last + 1
    assert raw()["star_snapshots"].count_documents({"repo": "a", "stars": last + 1}) == 1


def test_a_sync_writes_one_row_per_changed_repo(db, monkeypatch):
    repos = [{"name": n, "full_name": f"alice/{n}", "html_url": f"https://github.com/alice/{n}",
              "stargazers_count": 7} for n in ("a", "b")]
    monkeypatch.setattr(repo_service, "fetch_all_repos", lambda: repos)
    blank = {"languages": {}, "views": {"count": 0, "uniques": 0, "views": []},
             "clones": {"count": 0, "uniques": 0, "clones": []}, "activity": [], "commits": 1,
             "branches": 1, "watchers": 0, "referrers": [], "paths": []}
    monkeypatch.setattr(repo_service, "_fetch_all_parallel", lambda rs: ((r, blank) for r in rs))
    for _ in range(3):
        repo_service.sync_repos()
    assert raw()["star_snapshots"].count_documents({}) == 2
    assert raw()["sync_days"].count_documents({}) == 1
    repos[0]["stargazers_count"] = 8
    repo_service.sync_repos()
    assert raw()["star_snapshots"].count_documents({}) == 3


def test_indexes_left_from_single_user_days_are_dropped(monkeypatch):
    database._client = mongomock.MongoClient()
    db = raw()
    db["star_snapshots"].create_index([("repo", 1), ("captured_at", 1)])
    db["follower_events"].create_index([("event_at", 1)])
    db["follower_events"].create_index([("login", 1), ("event_at", -1)])
    db["traffic_daily"].create_index([("date", -1)])
    db["repo_snapshots"].create_index([("stars", -1), ("name", 1)])
    db["follower_events"].create_index("expires_at", expireAfterSeconds=0)  # a TTL index stays
    monkeypatch.setattr("app.github_account.register_existing_accounts", lambda: None)
    from app.indexes import _SCOPED, ensure_indexes
    ensure_indexes()
    for name in _SCOPED:
        for idx, spec in db[name].index_information().items():
            assert idx == "_id_" or spec["key"][0][0] == "owner_id" or "expireAfterSeconds" in spec, (name, idx)
    assert "expires_at_1" in db["follower_events"].index_information()
    assert "owner_id_1_repo_1_captured_at_1" in db["star_snapshots"].index_information()
    assert "owner_id_1_day_1" in db["sync_days"].index_information()
    database._client = None
