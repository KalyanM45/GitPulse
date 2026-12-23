"""The shared list of developers: read in runs that carry on where the last one stopped."""

import re
from datetime import datetime, timedelta, timezone

import mongomock
import pytest
import requests
from bson import ObjectId

from app import database, tenant
from app.services import developers_service as devs
from app.services import github_service as gh

NOW = datetime.now(timezone.utc)


class GitHub:
    """Answers the service's queries over made-up people."""

    def __init__(self, people):
        self.people, self.calls = people, 0

    def __call__(self, query, variables=None, timeout=45):
        self.calls += 1
        lo, hi = re.search(r":(?:>=)?(\d+)(?:\.\.(\d+))?", variables["q"]).groups()
        lo, hi = int(lo), int(hi or 10**9)
        hits = [self.node(p) for p in self.people if lo <= p["followers"] <= hi]
        at = int(variables.get("after") or 0)
        return {"search": {"userCount": len(hits), "nodes": hits[at:at + 20],
                           "pageInfo": {"hasNextPage": at + 20 < min(len(hits), 60), "endCursor": str(at + 20)}}}

    def node(self, p):
        return {"databaseId": p["id"], "login": p["login"], "name": None, "location": p["loc"],
                "followers": {"totalCount": p["followers"]}}


def person(i, followers, loc="India"):
    return {"id": i, "login": f"p{i}", "followers": followers, "loc": loc}


@pytest.fixture
def github(monkeypatch):
    database._client = mongomock.MongoClient()
    devs._boards.clear()
    # GitHub's limits scaled down with the population: 20 a page, 60 a search.
    monkeypatch.setattr(devs, "_BAND", 50)
    monkeypatch.setattr(devs, "_SEARCH_MAX", 60)
    people = [person(i, 500 + i) for i in range(1, 251)]
    people += [person(5001, 800, "Vijayawada"), person(5003, 499)]
    fake = GitHub(people)
    monkeypatch.setattr(gh, "_graphql", fake)
    with tenant.use(tenant.Tenant(ObjectId(), 1, "admin", "tok")):
        yield fake
    database._client = None


def test_the_list_holds_everyone_with_enough_followers(github):
    assert devs.refresh()["developers"] == "done"
    col = database.get_db()["developers"]
    assert col.count_documents({}) == 251  # none missed or doubled where searches meet
    d = col.find_one({"_id": 5001})
    assert (d["followers"], d["cc"], d["state"]) == (800, "IN", "02") and not col.find_one({"_id": 5003})
    assert devs.ready() == ["followers"] and not devs.due()
    assert devs.ahead("followers", 740, None, "IN") == 11 and devs.ahead("followers", 740, 5001, "IN") == 10


def test_a_refresh_out_of_time_carries_on_and_ends_the_same(github, monkeypatch):
    monkeypatch.setattr(devs, "_BAND", 10)  # many small searches
    runs = 0
    while (out := devs.refresh(lambda: 0))["developers"] == "paused":
        runs += 1
        assert devs.ready() == [] and devs.due()
        assert runs < 50
    assert runs >= 3 and out == {"developers": "done", "count": 251, "gone": 0}


def days_pass(n):
    """The last refresh, and all it noted, moved back."""
    meta = database.get_db()["github_meta"]
    s, back = devs.state(), timedelta(days=n, minutes=20)
    meta.update_one({"_id": "developers"}, {"$set": {
        k: s[k] - back for k in ("started_at", "finished_at", "marked", "before") if s.get(k)} | {"run": s["run"] - n}})
    database.get_db()["developers"].update_many({}, {"$set": {"run": s["run"] - n}})


def test_growth_is_counted_over_the_last_week_or_two(github):
    devs.refresh()
    by_id = {p["id"]: p for p in github.people}
    days_pass(1)
    by_id[100]["followers"] += 5
    github.people = [p for p in github.people if p["id"] != 7] + [person(6000, 900)]
    assert devs.refresh() == {"developers": "done", "count": 251, "gone": 1}
    assert devs.ready() == ["followers"] and devs.one(100)["gained"] is None  # a day says little
    days_pass(6)
    by_id[100]["followers"] += 40
    devs.refresh()
    assert devs.ready() == ["followers", "gained"] and devs.state()["growth_days"] == 7
    assert (devs.one(100)["gained"], devs.one(101)["gained"]) == (45, 0)
    assert devs.one(6000)["gained"] is None and not devs.one(7)  # new since: nothing to compare with
    assert [r["login"] for r in devs.board("gained")] == ["p100"]
    days_pass(3)
    by_id[100]["followers"] += 10
    devs.refresh()
    assert (devs.one(100)["gained"], devs.state()["growth_days"]) == (55, 10)
    days_pass(4)
    devs.refresh()  # a week after the last note: counted from there now
    assert (devs.one(100)["gained"], devs.state()["growth_days"]) == (10, 7)


def test_only_one_refresh_runs_at_a_time(github):
    database.get_db()["github_meta"].insert_one({"_id": "developers", "busy": True, "run": 1,
                                                 "lock_until": NOW + timedelta(minutes=5)})
    assert not devs.due() and devs.refresh() == {"developers": "not due"} and github.calls == 0


def test_a_failed_refresh_frees_its_place_and_keeps_its_progress(github, monkeypatch):
    def broken(*a, **k):
        raise RuntimeError("down")

    monkeypatch.setattr(devs, "_gather", broken)
    with pytest.raises(RuntimeError):
        devs.refresh()
    assert devs.state()["busy"]
    assert not devs.due() and devs.due(NOW + timedelta(hours=1))  # not every five minutes


def test_when_github_asks_for_a_pause_it_waits_and_keeps_its_progress(github, monkeypatch):
    calls = []

    def limited(query, variables=None, timeout=45):
        if "after" in variables:
            calls.append(1)
            if len(calls) > 10:
                resp = requests.Response()
                resp.status_code, resp.headers["Retry-After"] = 403, "900"
                raise requests.HTTPError(response=resp)
        return github(query, variables, timeout)

    monkeypatch.setattr(gh, "_graphql", limited)
    out = devs.refresh()
    assert out == {"developers": "paused", "wait": 900}
    assert not devs.due() and devs.due(NOW + timedelta(minutes=20))
    assert 0 < database.get_db()["developers"].count_documents({}) < 251 and devs.state()["cursor"]


def test_the_backup_key_is_used_only_when_github_refuses_the_main_one(github, monkeypatch):
    refused = {"main": False, "backup": False}
    monkeypatch.setattr(gh, "token_rejected", lambda key: refused[key])
    monkeypatch.setattr(devs, "RANKS_GITHUB_KEYS", ["main", "backup"])
    assert devs._tenant().github_token == "main"
    refused["main"] = None  # GitHub couldn't be asked: not a refusal
    assert devs._tenant().github_token == "main"
    refused["main"] = True
    assert devs._tenant().github_token == "backup"
    refused["backup"] = True
    assert devs._tenant() is None and devs.run() == {"developers": "no token"}


@pytest.mark.parametrize("fields, answer", [
    ({}, "started"),                                                                        # never gathered
    ({"busy": True}, "started"),                                                        # waiting for its next run
    ({"busy": True, "lock_until": NOW + timedelta(minutes=9)}, "running"),
    ({"busy": True, "lock_until": NOW + timedelta(minutes=9), "paused_until": NOW + timedelta(minutes=9)}, "paused"),
    ({"finished_at": NOW - timedelta(minutes=30)}, "too_soon"),
    ({"finished_at": NOW - timedelta(hours=3)}, "started"),
])
def test_an_admin_can_ask_for_an_update(github, monkeypatch, fields, answer):
    from app.services import sync_runner

    monkeypatch.setattr(sync_runner, "start_developers", lambda: "started")
    database.get_db()["github_meta"].insert_one({"_id": "developers", **fields})
    assert devs.ask() == answer
    if answer == "started":
        assert devs.due()


def test_one_start_carries_on_to_the_end(github, monkeypatch):
    from app.services import sync_runner

    answers, slept, started = [], [], []
    monkeypatch.setattr(devs, "_tenant", lambda: tenant.Tenant(ObjectId(), 0, "", "t"))
    monkeypatch.setattr(sync_runner, "start_developers", lambda: started.append(1) or "started")
    monkeypatch.setattr(devs.time, "sleep", slept.append)

    def refresh(left):
        kind = answers.pop(0)
        until = devs._now() + timedelta(seconds=300) if kind == "limit" else None
        devs._meta().update_one({"_id": "developers"}, {"$set": {"paused_until": until}}, upsert=True)
        return {"limit": {"developers": "paused", "wait": 300}, "time": {"developers": "paused"},
                "done": {"developers": "done"}}[kind]

    monkeypatch.setattr(devs, "refresh", refresh)
    answers[:] = ["limit", "done"]  # waits out the pause, then finishes
    assert devs.run(lambda: 900)["developers"] == "done" and len(slept) == 1 and not started
    answers[:] = ["time"]           # out of time: the next run is started
    devs.run(lambda: 900)
    assert len(started) == 1
    answers[:] = ["limit"]          # no time left to wait: the next run waits instead
    devs.run(lambda: 200)
    assert len(started) == 2 and len(slept) == 1
    devs._meta().update_one({"_id": "developers"}, {"$set": {"paused_until": devs._now() + timedelta(minutes=30)}})
    devs.run(lambda: 900)           # a long pause is left for the next start
    assert len(started) == 2 and len(slept) == 1


# ── Small places ────────────────────────────────────────────────────────────

@pytest.fixture
def small(github, monkeypatch):
    """Andhra Pradesh: two in the list, more below its minimum; the search also
    returns someone the location doesn't really place there."""
    asked = []
    below = [(i, 400 - i, "Guntur") for i in range(10, 160)] + [(900, 450, "Vijayawada, Texas, USA"), (2, 480, "Vijayawada")]

    def search(query, variables=None, timeout=45):
        asked.append(variables["q"])
        nodes = [{"databaseId": i, "login": f"p{i}", "name": None, "location": loc, "followers": {"totalCount": f}}
                 for i, f, loc in below]
        return {"search": {"nodes": sorted(nodes, key=lambda n: -n["followers"]["totalCount"])[:100]}}

    monkeypatch.setattr(gh, "_graphql", search)
    database.get_db()["developers"].insert_many([
        {"_id": 1, "login": "p1", "followers": 900, "cc": "IN", "state": "02"},
        {"_id": 2, "login": "p2", "followers": 600, "cc": "IN", "state": "02"}])
    database.get_db()["github_meta"].insert_one({"_id": "developers", "finished_at": NOW - timedelta(days=1)})
    return asked


def test_a_small_place_is_filled_up_to_a_hundred(small):
    assert len(devs.board("followers", "IN", "02")) == 2
    assert devs.fill("IN", "02")
    assert 'location:"Andhra Pradesh"' in small[0] and "followers:1..499" in small[0]
    board = devs.board("followers", "IN", "02")
    assert len(board) == 100 and [r["login"] for r in board[:4]] == ["p1", "p2", "p10", "p11"]  # p2 once, no Texan
    assert len(devs.board("followers")) == 2  # the world's list is as it was
    n = len(small)
    assert not devs.fill("IN", "02") and len(small) == n  # once per update of the list
    database.get_db()["github_meta"].update_one({"_id": "developers"}, {"$set": {"finished_at": NOW + timedelta(days=6)}})
    assert devs.fill("IN", "02")


def test_a_place_below_the_minimum_agrees_with_the_board(small):
    assert devs.place_in_board(389, 11, "IN", "02") is None  # nothing filled yet
    devs.fill("IN", "02")
    row = next(r for r in devs.board("followers", "IN", "02") if r["login"] == "p11")
    assert devs.place_in_board(389, 11, "IN", "02") == row["rank"] == 4
    assert devs.place_in_board(5, 7, "IN", "02") is None  # below the hundredth: search counts them


def test_a_large_place_is_not_searched(small, monkeypatch):
    monkeypatch.setattr(devs, "BOARD_SIZE", 2)
    assert not devs.fill("IN", "02") and not small


def test_search_names_are_the_places_own():
    from app.services.places import search_names

    names = search_names("IN", "02")
    assert names[0] == "Andhra Pradesh" and {"vijayawada", "visakhapatnam", "vizag"} <= set(names)
    assert "hyderabad" in search_names("IN") and "hyderabad" not in search_names("PK")  # better known in India
