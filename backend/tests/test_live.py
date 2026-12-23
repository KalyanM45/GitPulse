"""The admin console's Live page: what is running, how far it is, and its log."""

import time
from datetime import datetime, timedelta, timezone

import mongomock
import pytest
from bson import ObjectId

from app import database, live, tenant
from app.services import developers_service as devs
from app.services import sync_runner

from test_sessions import ADMIN, MEMBER, client, setup, token  # noqa: F401  (fixtures)

NOW = datetime.now(timezone.utc)


@pytest.fixture
def db():
    database._client = mongomock.MongoClient()
    yield database.get_db()
    database._client = None


def account(db, login):
    i = ObjectId()
    db["github_accounts"].insert_one({"_id": login, "data_id": i, "login": login})
    return i


def test_nothing_running(db):
    s = live.snapshot()
    assert s["syncs"] == s["checks"] == s["pulses"] == s["recent"] == []
    assert s["list"]["status"] == "idle" and s["list"]["progress"] == 0


def test_a_running_sync_shows_its_steps_and_log_but_never_a_name(db, monkeypatch):
    ann, seen = account(db, "ann"), []

    def sync(progress):
        progress("repos", {"done": 3, "total": 12, "item": "secret-repo"})
        seen.append(live.snapshot())
        return {}

    monkeypatch.setattr(sync_runner, "run_full_sync", sync)
    db["sync_jobs"].insert_one({"_id": ann, "status": "running", "started_at": NOW, "progress_at": NOW,
                                "trigger": "manual", "log": []})
    sync_runner._run(tenant.Tenant(ann, 1, "ann", "tok"))
    [row] = seen[0]["syncs"]
    assert (row["login"], row["step"], row["detail"]) == ("ann", "repos", {"done": 3, "total": 12})
    assert row["log"][-1]["text"] == "Repositories & traffic: 3 of 12"
    assert "secret-repo" not in str(seen[0]) and "tok" not in str(row["log"])
    assert live.snapshot()["syncs"] == []


def test_a_syncs_log_stays_short(db, monkeypatch):
    ann = account(db, "ann")
    monkeypatch.setattr(sync_runner, "run_full_sync", lambda progress: [
        progress("repos", {"done": i, "total": 200, "item": "r"}) for i in range(200)] and {})
    db["sync_jobs"].insert_one({"_id": ann, "status": "running", "started_at": NOW, "progress_at": NOW})
    sync_runner._run(tenant.Tenant(ann, 1, "ann", "tok"))
    log = db["sync_jobs"].find_one({"_id": ann})["log"]
    assert len(log) == sync_runner.LOG_SIZE and log[-1]["text"].endswith("199 of 200")


def test_waiting_checks_and_finished(db):
    ann, bob = account(db, "ann"), account(db, "bob")
    db["sync_jobs"].insert_one({"_id": ann, "status": "queued", "queued_at": NOW})
    db["sync_runs"].insert_many([
        {"account": bob, "kind": "followers", "status": "running", "started_at": NOW},
        {"account": ann, "kind": "followers", "status": "running", "started_at": NOW - timedelta(hours=2)},  # died
        {"account": bob, "kind": "full", "trigger": "scheduled", "status": "failed", "error": "Oops",
         "started_at": NOW, "finished_at": NOW, "duration_s": 12.5}])
    s = live.snapshot()
    assert s["syncs"][0]["queue"]["position"] == 1
    assert [c["login"] for c in s["checks"]] == ["bob"]
    assert [(r["login"], r["status"], r["error"]) for r in s["recent"]] == [("bob", "failed", "Oops")]


@pytest.mark.parametrize("fields, status, progress", [
    ({"step": "followers", "read": 50, "expected": 100, "lock_until": NOW + timedelta(minutes=9)}, "running", 0.5),
    ({"step": "followers", "read": 50, "expected": 100, "lock_until": NOW + timedelta(minutes=9),
      "paused_until": NOW + timedelta(minutes=9)}, "paused", 0.5),
    ({"step": "followers", "read": 100, "expected": 100, "lock_until": None}, "waiting", 0.99),
    ({"step": None, "finished_at": NOW}, "idle", 1),
])
def test_where_the_ranks_list_is(db, fields, status, progress):
    db["github_meta"].insert_one({"_id": "developers", **fields})
    p = devs.progress(NOW)
    assert (p["status"], p["progress"]) == (status, progress)


def test_the_ranks_list_moves_with_every_page(db, monkeypatch):
    pages = [{"nodes": [{}, {"a": 1}], "pageInfo": {"hasNextPage": i == 0, "endCursor": "x"}} for i in range(2)]
    monkeypatch.setattr(devs, "_ask", lambda *a: {"search": pages.pop(0)})
    db["github_meta"].insert_one({"_id": "developers", "step": "followers", "read": 6, "expected": 20})
    devs._pages("q", "stars:1..2")
    assert devs.progress(NOW)["read"] == 10


def test_only_admins_see_it(client):
    assert client.get("/api/admin/live", headers=token(MEMBER, int(time.time()) - 60)).status_code == 403
    assert client.get("/api/admin/live", headers=token(ADMIN, int(time.time()) - 60)).status_code == 200


def test_only_admins_can_start_the_ranks_list(client, monkeypatch):
    from app.services import sync_runner

    monkeypatch.setattr(sync_runner, "start_developers", lambda: "started")
    url, now = "/api/admin/live/ranks-list", int(time.time()) - 60
    assert client.post(url, headers=token(MEMBER, now)).status_code == 403
    assert client.post(url, headers=token(ADMIN, now)).json() == {"ok": True}
    database.get_db()["github_meta"].insert_one({"_id": "developers", "finished_at": NOW})
    r = client.post(url, headers=token(ADMIN, now))
    assert r.status_code == 429 and r.json()["detail"]["code"] == "too_soon"
