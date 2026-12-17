"""Ranks: places by followers and repository stars from GitHub search counts,
refreshed by the sync at most once a day, with a daily history."""

from datetime import date, datetime, timedelta, timezone

import random
import re

import mongomock
import pytest
from bson import ObjectId

from app import database, tenant
from app.services import github_service as gh
from app.services import insights_service as ins
from app.services import profile_service
from app.services import pulse_extras_service as px
from app.services import rank_service as rk

TODAY = date(2026, 3, 15)

COUNTS = {
    "type:user": 1000,
    "type:user followers:>50": 9,
    'type:user followers:>50 location:"India"': 2,
    'type:user location:"India"': 300,
    'type:user followers:>50 location:"Pune"': 0,
    'type:user location:"Pune"': 40,
    "stars:>120": 400,
    'language:"Python" stars:>120': 30,
    "stars:>15": 9000,
}


@pytest.fixture
def db(monkeypatch):
    database._client = mongomock.MongoClient()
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
    monkeypatch.setattr(gh, "search_users", lambda q, first=100: (0, []))
    monkeypatch.setattr(px, "newest_user_id", lambda: 5000)
    monkeypatch.setattr(rk, "newest_user_id", lambda: 5000)
    monkeypatch.setattr(profile_service, "get_profile", lambda: {
        "id": 1234, "created_at": "2020-05-01T10:00:00Z", "followers": 50, "location": "Pune, Maharashtra, India"})
    return calls


def repos(db):
    db["repo_snapshots"].insert_many([
        {"name": "top", "stars": 120, "language": "Python"},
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
    assert f["country"] == {"name": "India", "rank": 3, "users": 300}
    assert f["region"] == {"name": "Pune", "rank": 1, "users": 40}
    # Public, non-fork repositories with 10+ stars, most starred first.
    assert [r["name"] for r in out["repos"]] == ["top", "small"]
    assert out["repos"][0] == {"name": "top", "stars": 120, "world": 401,
                               "language": {"name": "Python", "rank": 31}}
    assert out["repos"][1]["language"] is None
    assert out["account"] == {"id": 1234, "created_at": "2020-05-01T10:00:00Z", "newest_id": 5000}
    assert out["history"] == [{"day": "2026-03-15", "followers": 50, "world": 10, "users": 1000,
                               "country": 3, "region": 1, "repos": {"top": 401, "small": 9001}}]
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


def test_ranks_are_per_account(db, searches):
    rk.sync_ranks()
    other = tenant.Tenant(ObjectId(), 2, "bob", "tok")
    with tenant.use(other):
        assert rk.get_ranks() == {"fetched_at": None, "followers": None, "repos": [], "boards": None, "account": None,
                                  "history": [], "min_repo_stars": rk.MIN_REPO_STARS}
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


# ── Leaderboards ────────────────────────────────────────────────────────────

def population(n=20_000, seed=7):
    """Accounts whose followers fall off like real ones, many sharing a count."""
    rnd = random.Random(seed)
    return [{"login": f"u{i}", "name": None, "avatar_url": None, "followers": int(rnd.paretovariate(1.2)) - 1,
             "loc": rnd.choice(["India", "Chile"])} for i in range(n)]


def fake_search(people, calls):
    """GraphQL user search over `people`: followers:>N or A..B, an optional
    location, at most 100 back and in no useful order (like the real one)."""
    def search(q, first=100):
        calls.append(q)
        loc = re.search(r'location:"([^"]+)"', q)
        gt = re.search(r"followers:>(=?)(\d+)", q)
        rng = re.search(r"followers:(\d+)\.\.(\d+)", q)
        hit = [p for p in people
               if (not loc or p["loc"] == loc.group(1))
               and (not gt or p["followers"] > int(gt.group(2)) - (gt.group(1) == "="))
               and (not rng or int(rng.group(1)) <= p["followers"] <= int(rng.group(2)))]
        shown = sorted(hit, key=lambda p: hash(p["login"]) % 997)[:first]
        return len(hit), [{k: p[k] for k in ("login", "name", "avatar_url", "followers")} for p in shown]
    return search


def true_rank(people, f, loc=None):
    return 1 + sum(p["followers"] > f and (loc is None or p["loc"] == loc) for p in people)


@pytest.mark.parametrize("pick", [5_000, 200, 3, 0])  # mid-table, high, near the top, the very top
@pytest.mark.parametrize("loc", [None, "India"])
def test_boards_hold_the_exact_top_hundred(monkeypatch, pick, loc):
    people = population()
    pool = [p for p in people if loc is None or p["loc"] == loc]
    me = sorted(pool, key=lambda p: -p["followers"])[pick]
    calls: list[str] = []
    monkeypatch.setattr(gh, "search_users", fake_search(people, calls))
    mine = {k: me[k] for k in ("login", "name", "avatar_url", "followers")}
    board = rk._board(f'location:"{loc}"' if loc else "", mine, true_rank(people, me["followers"], loc))
    rows = board["top"]
    assert board["complete"] and len(rows) == rk.BOARD_SIZE
    best = sorted((p["followers"] for p in pool), reverse=True)[: rk.BOARD_SIZE]
    assert [r["followers"] for r in rows] == best  # the real top 100, in order
    for r in rows:
        assert r["rank"] == true_rank(people, r["followers"], loc)
    assert [r["login"] for r in rows if r.get("you")] == ([me["login"]] if pick < 100 else [])
    assert len(calls) <= 8


def test_a_crowded_follower_count_is_cut_and_said_so(monkeypatch):
    people = [{"login": f"z{i}", "name": None, "avatar_url": None, "followers": 0, "loc": "X"} for i in range(300)]
    people += [{"login": f"a{i}", "name": None, "avatar_url": None, "followers": 5, "loc": "X"} for i in range(20)]
    monkeypatch.setattr(gh, "search_users", fake_search(people, []))
    board = rk._board('location:"X"', {"login": "a0", "name": None, "avatar_url": None, "followers": 5}, 1)
    assert not board["complete"] and len(board["top"]) == rk.BOARD_SIZE
    assert [r["rank"] for r in board["top"][:20]] == [1] * 20 and board["top"][20]["rank"] == 21


def test_a_sync_stores_the_boards(db, searches, monkeypatch):
    people = [{"login": "alice" if i == 50 else f"p{i}", "name": None, "avatar_url": None, "followers": 100 - i,
               "loc": "India"} for i in range(60)]
    monkeypatch.setattr(gh, "search_users", fake_search(people, []))
    monkeypatch.setattr(profile_service, "get_profile", lambda: {
        "login": "alice", "id": 1234, "created_at": "2020-05-01T10:00:00Z", "followers": 50, "location": "India"})
    rk.sync_ranks()
    boards = rk.get_ranks()["boards"]
    assert set(boards) == {"world", "country"}
    assert any(r.get("you") and r["login"] == "alice" for r in boards["world"]["top"])


def test_ranks_stored_before_the_boards_refresh_at_the_next_sync(db, searches):
    rk.sync_ranks()
    db["ranks"].update_one({"kind": "latest"}, {"$unset": {"boards": ""}})
    assert rk.due()


def test_boards_of_the_old_shape_refresh_at_the_next_sync(db, searches):
    rk.sync_ranks()
    db["ranks"].update_one({"kind": "latest"}, {"$set": {"boards": {"world": {"top": [], "near": []}}}})
    assert rk.due()
