"""The shared list of developers: gathered in steps that carry on where they stopped."""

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
    """Answers the service's queries over made-up people; repositories by owner."""

    def __init__(self, people):
        self.people, self.calls = people, 0

    def __call__(self, query, variables=None, timeout=45):
        self.calls += 1
        q, repos = variables["q"], "REPOSITORY" in query
        lo, hi = re.search(r":(?:>=)?(\d+)(?:\.\.(\d+))?", q).groups()
        lo, hi = int(lo), int(hi or 10**9)
        if repos:
            hits = [{"name": f"r{s}", "stargazerCount": s, "owner": {"__typename": p["type"], **self.node(p)}}
                    for p in self.people for s in p["repos"] if lo <= s <= hi]
            hits.reverse()  # not in a useful order, like the real one
        else:
            hits = [self.node(p) for p in self.people if p["type"] == "User" and lo <= p["followers"] <= hi]
        at = int(variables.get("after") or 0)
        return {"search": {"userCount": len(hits), "repositoryCount": len(hits), "nodes": hits[at:at + 20],
                           "pageInfo": {"hasNextPage": at + 20 < min(len(hits), 60), "endCursor": str(at + 20)}}}

    def node(self, p):
        return {"databaseId": p["id"], "login": p["login"], "name": None, "location": p["loc"],
                "followers": {"totalCount": p["followers"]}}

def person(i, followers, repos=(), loc="India", type="User"):
    return {"id": i, "login": f"p{i}", "followers": followers, "repos": list(repos), "loc": loc, "type": type}


@pytest.fixture
def github(monkeypatch):
    database._client = mongomock.MongoClient()
    devs._boards.clear()
    # GitHub's limits scaled down with the population: 20 a page, 60 a search.
    monkeypatch.setattr(devs, "_BAND", 50)
    monkeypatch.setattr(devs, "_SEARCH_MAX", 60)
    people = [person(i, 500 + i) for i in range(1, 251)]
    people += [person(5001, 10, [1500, 30, 4000, 1000], "Vijayawada"), person(5002, 10, [999]), person(5003, 499),
               person(5004, 0, [80_000], type="Organization")]
    fake = GitHub(people)
    monkeypatch.setattr(gh, "_graphql", fake)
    with tenant.use(tenant.Tenant(ObjectId(), 1, "admin", "tok")):
        yield fake
    database._client = None


def test_the_list_holds_the_most_followed_and_the_owners_of_popular_repositories(github):
    assert devs.refresh()["developers"] == "done"
    col = database.get_db()["developers"]
    assert col.count_documents({}) == 251  # none missed or doubled where searches meet
    d = col.find_one({"_id": 5001})
    assert (d["top"], d["top_repo"], d["cc"], d["state"]) == (4000, "r4000", "IN", "02")
    assert not col.find_one({"_id": {"$in": [5002, 5003, 5004]}})
    assert devs.ready() == ["followers", "top"] and not devs.due()
    assert devs.ahead("followers", 740, None, "IN") == 10
    assert devs.ahead("top", 1000, 5001) == 0 and devs.ahead("top", 1000, None) == 1


def test_a_refresh_out_of_time_carries_on_and_ends_the_same(github, monkeypatch):
    monkeypatch.setattr(devs, "_BAND", 10)  # many small searches
    runs = 0
    while (out := devs.refresh(lambda: 0))["developers"] == "paused":
        runs += 1
        assert devs.ready() == [] and devs.due()
        assert runs < 50
    assert runs >= 3 and out == {"developers": "done", "count": 251, "gone": 0}
    assert database.get_db()["developers"].find_one({"_id": 5001})["top"] == 4000


def a_week_later():
    """The first refresh, moved back a week."""
    col, meta = database.get_db()["developers"], database.get_db()["github_meta"]
    col.update_many({}, {"$set": {"run": 1}})
    col.update_many({"top": {"$exists": True}}, {"$set": {"top_run": 1}})
    meta.update_one({"_id": "developers"}, {"$set": {
        "run": 1, "started_at": NOW - timedelta(days=7, minutes=20), "finished_at": NOW - timedelta(days=7)}})


def test_the_second_refresh_measures_growth(github):
    devs.refresh()
    assert devs.one(100)["gained"] is None
    a_week_later()
    by_id = {p["id"]: p for p in github.people}
    by_id[100]["followers"] += 40
    by_id[5001].update(followers=25, repos=[3500, 1200])  # found twice: once per repository
    github.people = [p for p in github.people if p["id"] != 7]
    github.people += [person(6000, 900)]
    assert devs.refresh() == {"developers": "done", "count": 251, "gone": 1}
    assert devs.ready() == ["followers", "top", "gained"] and devs.state()["growth_days"] == 7
    assert (devs.one(100)["gained"], devs.one(5001)["gained"], devs.one(101)["gained"]) == (40, 15, 0)
    assert devs.one(6000)["gained"] is None and not devs.one(7)  # new: nothing to compare with
    assert devs.one(5001)["top"] == 3500  # fewer stars than before counts too
    assert [r["login"] for r in devs.board("gained")] == ["p100", "p5001"]


def test_no_popular_repository_any_more(github):
    devs.refresh()
    a_week_later()
    next(p for p in github.people if p["id"] == 5001).update(followers=600, repos=[900])
    devs.refresh()
    assert "top" not in devs.one(5001) and devs.board("top") == []


def test_only_one_refresh_runs_at_a_time(github):
    database.get_db()["github_meta"].insert_one({"_id": "developers", "step": "owners", "run": 1,
                                                 "lock_until": NOW + timedelta(minutes=5)})
    assert not devs.due() and devs.refresh() == {"developers": "not due"} and github.calls == 0


def test_a_failed_refresh_frees_its_place_and_keeps_its_progress(github, monkeypatch):
    def broken(*a, **k):
        raise RuntimeError("down")

    monkeypatch.setitem(devs._STEP, "owners", broken)
    with pytest.raises(RuntimeError):
        devs.refresh()
    assert devs.state()["step"] == "owners"
    assert not devs.due() and devs.due(NOW + timedelta(hours=1))  # not every five minutes


def test_when_github_asks_for_a_pause_it_waits_and_keeps_its_progress(github, monkeypatch):
    calls = []

    def limited(query, variables=None, timeout=45):
        if "REPOSITORY" in query:
            calls.append(1)
            if len(calls) > 1:
                resp = requests.Response()
                resp.status_code, resp.headers["Retry-After"] = 403, "900"
                raise requests.HTTPError(response=resp)
        return github(query, variables, timeout)

    monkeypatch.setattr(gh, "_graphql", limited)
    out = devs.refresh()
    assert out == {"developers": "paused", "step": "owners", "wait": 900}
    assert not devs.due() and devs.due(NOW + timedelta(minutes=20))
    assert database.get_db()["developers"].count_documents({}) == 250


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
    ({"step": "owners"}, "started"),                                                        # waiting for its next run
    ({"step": "owners", "lock_until": NOW + timedelta(minutes=9)}, "running"),
    ({"step": "owners", "lock_until": NOW + timedelta(minutes=9), "paused_until": NOW + timedelta(minutes=9)}, "paused"),
    ({"finished_at": NOW - timedelta(hours=3)}, "too_soon"),
    ({"finished_at": NOW - timedelta(days=2)}, "started"),
])
def test_an_admin_can_ask_for_an_update(github, monkeypatch, fields, answer):
    from app.services import sync_runner

    monkeypatch.setattr(sync_runner, "start_developers", lambda: "started")
    database.get_db()["github_meta"].insert_one({"_id": "developers", **fields})
    assert devs.ask() == answer
    if answer == "started":
        assert devs.due()


def test_an_early_update_keeps_counting_growth_from_the_same_start(github):
    before = NOW - timedelta(days=9)
    database.get_db()["developers"].insert_one({"_id": 1, "login": "p1", "followers": 650, "base": 600, "run": 5})
    database.get_db()["github_meta"].insert_one({"_id": "developers", "asked": True, "run": 5, "before": before,
        "started_at": NOW - timedelta(days=2, minutes=9), "finished_at": NOW - timedelta(days=2)})
    run = devs._claim(NOW)["run"]
    devs._store([{"databaseId": 1, "login": "p1", "location": "India", "followers": {"totalCount": 700}}], run)
    assert devs.one(1)["gained"] == 100  # since the 600, not the 650
    s = devs.state()
    assert s["early"] and not s["asked"] and devs._utc(s["before"]).date() == before.date()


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
