"""Ranks: places from GitHub search counts and the shared list of developers,
refreshed by the sync at most once a day, with a daily history."""

from datetime import date, datetime, timedelta, timezone

import mongomock
import pytest
from bson import ObjectId

from app import database, tenant
from app.services import developers_service as devs
from app.services import github_service as gh
from app.services import insights_service as ins
from app.services import profile_service
from app.services import pulse_extras_service as px
from app.services import rank_service as rk

TODAY = date(2026, 3, 15)
READY = {"finished_at": datetime(2026, 3, 14, tzinfo=timezone.utc), "growth_days": 7}

COUNTS = {
    "type:user": 1000,
    "type:user followers:>50": 9,
    'type:user followers:51..499 location:"India"': 2,
    'type:user followers:51..499 location:"Maharashtra"': 0,
    "stars:>120": 400,
    'language:"Python" stars:>120': 30,
    "stars:>15": 9000,
    "forks:>25": 70,
}


def dev(i, login, followers, gained, cc=None, state=None):
    return {"_id": i, "login": login, "name": None, "followers": followers,
            "gained": gained, "cc": cc, "state": state, "run": 1}


def shared():
    """The shared list: IN.16 is Maharashtra, IN.19 Karnataka."""
    database.get_db()["developers"].insert_many([
        dev(1, "ann", 9000, 50, "IN", "16"), dev(2, "ben", 5000, 900, "IN", "19"),
        dev(3, "cat", 5000, -10, "US", "CA"), dev(4, "dan", 600, None),
        dev(1234, "alice", 700, 40, "IN", "16"),  # last week's figures: never ahead of themselves
    ])
    database.get_db()["github_meta"].insert_one({"_id": "developers", **READY})


@pytest.fixture
def db(monkeypatch):
    database._client = mongomock.MongoClient()
    devs._boards.clear()
    shared()
    monkeypatch.setattr(ins, "_today", lambda: TODAY)
    t = tenant.Tenant(ObjectId(), 1, "alice", "tok")
    with tenant.use(t):
        yield tenant.tenant_db()
    database._client = None


@pytest.fixture
def searches(monkeypatch):
    calls: list[str] = []

    def count(kind, q):
        calls.append(q)
        return COUNTS[q]

    monkeypatch.setattr(gh, "search_count", count)
    monkeypatch.setattr(devs, "_ask", lambda *a: {"search": {"nodes": []}})  # nobody to fill a board with
    monkeypatch.setattr(px, "newest_user_id", lambda: 5000)
    monkeypatch.setattr(rk, "newest_user_id", lambda: 5000)
    monkeypatch.setattr(profile_service, "get_profile", lambda: {
        "id": 1234, "login": "alice", "created_at": "2020-05-01T10:00:00Z", "followers": 50, "location": "Pune, Maharashtra, India"})
    return calls


def repos(db):
    db["repo_snapshots"].insert_many([
        {"name": "top", "stars": 120, "language": "Python", "forks": 25},
        {"name": "small", "stars": 15},
        {"name": "tiny", "stars": 3},
        {"name": "fork", "stars": 900, "is_fork": True},
        {"name": "hidden", "stars": 800, "is_private": True},
    ])


def test_a_sync_stores_places_and_a_day_of_history(db, searches):
    repos(db)
    assert rk.sync_ranks() == {"ranks_updated": True}
    out = rk.get_ranks()
    f = out["followers"]
    assert (f["world"], f["users"], f["count"]) == (10, 1000, 50)
    # Two in the list are in India, one of them in Maharashtra; search finds two
    # more in India between 50 followers and the list's minimum.
    assert f["country"] == {"name": "India", "rank": 5}
    assert f["region"] == {"name": "Maharashtra", "rank": 2}
    assert out["gained"] == {"count": 40, "world": 3, "of": 3, "country": {"name": "India", "rank": 3},
                             "region": {"name": "Maharashtra", "rank": 2}}
    # Public, non-fork repositories with 10+ stars, most starred first.
    assert [r["name"] for r in out["repos"]] == ["top", "small"]
    assert out["repos"][0] == {"name": "top", "stars": 120, "world": 401,
                               "language": {"name": "Python", "rank": 31}, "forks": 25, "by_forks": 71}
    assert out["repos"][1]["by_forks"] is None  # too few forks to say much
    assert out["repos"][1]["language"] is None
    assert out["account"] == {"id": 1234, "created_at": "2020-05-01T10:00:00Z", "newest_id": 5000}
    assert out["history"] == [{"day": "2026-03-15", "followers": 50, "world": 10, "users": 1000,
                               "country": 5, "region": 2, "repos": {"top": 401, "small": 9001}}]
    assert out["fetched_at"]


def test_ranks_refresh_at_most_once_a_day(db, searches):
    rk.sync_ranks()
    n = len(searches)
    assert rk.sync_ranks() == {} and len(searches) == n  # done today: no searches
    db["ranks"].update_one({"kind": "latest"},
                           {"$set": {"fetched_at": datetime.now(timezone.utc) - timedelta(hours=21)}})
    assert rk.sync_ranks() == {"ranks_updated": True} and len(searches) > n


def test_a_failing_part_keeps_what_was_stored(db, searches, monkeypatch):
    repos(db)
    rk.sync_ranks()

    def broken(kind, q):
        raise RuntimeError("search down")

    monkeypatch.setattr(gh, "search_count", broken)
    rk.sync_ranks(force=True)
    out = rk.get_ranks()
    assert out["followers"]["world"] == 10 and out["repos"][0]["world"] == 401
    assert rk.due()  # and is asked for again at the next sync, not tomorrow


def test_ranks_are_per_account(db, searches):
    rk.sync_ranks()
    other = tenant.Tenant(ObjectId(), 2, "bob", "tok")
    with tenant.use(other):
        out = rk.get_ranks()
        assert not any(out[k] for k in ("fetched_at", "followers", "repos", "gained", "boards", "account",
                                        "history", "list_ready"))
        assert out["list_at"] == "2026-03-14T00:00:00+00:00"  # the list itself is everyone's
        assert rk.due()


def test_the_sync_has_a_ranks_step():
    from app.services import sync_runner
    assert ("ranks", "Ranks") in sync_runner.STEPS


def test_every_repository_with_ten_stars_is_ranked_and_equal_stars_share_a_search(db, searches):
    db["repo_snapshots"].insert_many([{"name": f"r{i}", "stars": 15} for i in range(6)])
    rk.sync_ranks()
    assert [r["world"] for r in rk.get_ranks()["repos"]] == [9001] * 6
    assert searches.count("stars:>15") == 1


def test_ranks_with_too_few_repositories_refresh_at_the_next_sync(db, searches):
    repos(db)
    rk.sync_ranks()
    assert not rk.due()
    db["ranks"].update_one({"kind": "latest"}, {"$set": {"repos": [{"name": "top"}]}})  # stored by the old top-3 cap
    assert rk.due()


# ── The shared list ─────────────────────────────────────────────────────────

def test_with_enough_followers_country_places_need_no_search(db, searches, monkeypatch):
    monkeypatch.setattr(profile_service, "get_profile", lambda: {
        "id": 1234, "login": "alice", "created_at": "2020-05-01T10:00:00Z", "followers": 5000, "location": "Pune"})
    monkeypatch.setitem(COUNTS, "type:user followers:>5000", 1)
    rk.sync_ranks()
    out = rk.get_ranks()
    assert out["followers"]["country"] == {"name": "India", "rank": 2}  # ben has as many: they share it
    assert not any("location" in q for q in searches)


def test_boards_are_the_same_list_for_everyone_with_your_row_marked(db, searches):
    rk.sync_ranks()
    boards = rk.get_ranks()["boards"]
    assert set(boards) == {"followers", "gained"} and set(boards["followers"]) == {"world", "country", "region"}
    world = boards["followers"]["world"]
    assert [(r["rank"], r["login"]) for r in world] == [(1, "ann"), (2, "ben"), (2, "cat"), (4, "alice"), (5, "dan")]
    assert [r["login"] for r in world if r.get("you")] == ["alice"]
    assert [r["login"] for r in boards["gained"]["world"]] == ["ben", "ann", "alice"]  # only those who grew
    assert [r["login"] for r in boards["followers"]["region"]] == ["ann", "alice"]
    assert not any(r.get("you") for r in devs.board("followers"))  # the shared copy stays unmarked


def test_losing_followers_gets_no_growth_place(db, searches):
    database.get_db()["developers"].update_one({"_id": 1234}, {"$set": {"gained": -3}})
    rk.sync_ranks()
    assert rk.get_ranks()["gained"] is None


def test_before_the_list_exists_only_search_places_show_and_then_they_refresh(db, searches):
    meta = database.get_db()["github_meta"]
    meta.delete_many({})
    rk.sync_ranks()
    out = rk.get_ranks()
    assert out["followers"]["world"] == 10 and out["followers"]["country"] is None
    assert out["boards"] is None and not out["list_ready"] and not rk.due()
    meta.insert_one({"_id": "developers", **READY})
    assert rk.due()


def test_growth_opens_after_the_second_refresh(db, searches):
    meta = database.get_db()["github_meta"]
    meta.update_one({"_id": "developers"}, {"$set": {"growth_days": None}})
    rk.sync_ranks()
    out = rk.get_ranks()
    assert out["followers"]["country"]["rank"] == 5 and out["gained"] is None
    assert set(out["boards"]) == {"followers"} and not rk.due()
    meta.update_one({"_id": "developers"}, {"$set": READY})
    assert rk.due()
    rk.sync_ranks()
    assert rk.get_ranks()["gained"]["world"] == 3 and not rk.due()


def test_a_small_places_board_fills_at_the_next_sync_and_holds_your_rank(db, searches, monkeypatch):
    rk.sync_ranks()
    assert len(rk.get_ranks()["boards"]["followers"]["region"]) == 2
    database.get_db()["developers"].delete_one({"_id": 1234})  # 50 followers: not in the list any more
    database.get_db()["developer_places"].delete_many({})
    monkeypatch.setattr(devs, "_ask", lambda *a: {"search": {"nodes": [
        {"databaseId": i, "login": login, "name": None, "location": "Pune", "followers": {"totalCount": f}}
        for i, login, f in ((70, "eve", 300), (1234, "alice", 50), (71, "fay", 20))]}})
    assert rk.sync_ranks() == {}  # ranked today already, yet the board fills
    board = rk.get_ranks()["boards"]["followers"]["region"]
    assert [(r["rank"], r["login"], r.get("you", False)) for r in board] == [
        (1, "ann", False), (2, "eve", False), (3, "alice", True), (4, "fay", False)]
    rk.sync_ranks(force=True)
    assert rk.get_ranks()["followers"]["region"]["rank"] == 3
