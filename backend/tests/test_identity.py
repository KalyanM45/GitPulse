"""People and repositories are followed by GitHub id: names change and get reused."""

from datetime import datetime, timezone

import mongomock
import pytest
from bson import ObjectId

from app import database, demo, github_account, tenant
from app.services import follower_service, github_service, repo_identity
from app.tenant import Tenant

NOW = datetime(2026, 12, 1, tzinfo=timezone.utc)
refresh_identity = github_account.refresh_identity  # the real one: conftest stands in for it


@pytest.fixture
def account(monkeypatch):
    monkeypatch.setattr(database, "_client", mongomock.MongoClient(), raising=False)
    monkeypatch.setattr(database, "get_db", lambda: database._client["test"])
    t = Tenant(user_id=ObjectId(), github_id=7, github_login="oldname", github_token="tok")
    with tenant.use(t):
        yield t


# ── The account itself ─────────────────────────────────────────────────────

def test_a_changed_username_is_picked_up_before_syncing(account, monkeypatch):
    db = database.get_db()
    uid = db["users"].insert_one({"github": {"id": 7, "login": "oldname"}, "pro_github_id": 7,
                                  "github_link": {"id": 7, "login": "oldname"}}).inserted_id
    other = db["users"].insert_one({"github": {"id": 8, "login": "oldname"}}).inserted_id
    db["github_accounts"].insert_one({"_id": 7, "login": "oldname"})
    db["tracked_profiles"].insert_one({"github_id": 7, "login": "oldname"})
    monkeypatch.setattr(github_service, "fetch_user_by_id", lambda gid: {"id": gid, "login": "newname"})

    t = refresh_identity(account)
    assert (t.github_login, t.github_id, t.user_id) == ("newname", 7, account.user_id)
    u = db["users"].find_one({"_id": uid})
    assert u["github"]["login"] == u["github_link"]["login"] == u["pro_github_login"] == "newname"
    assert db["github_accounts"].find_one()["login"] == db["tracked_profiles"].find_one()["login"] == "newname"
    assert db["users"].find_one({"_id": other})["github"]["login"] == "oldname"


def test_both_kinds_of_sync_run_under_the_current_username(account, monkeypatch):
    from dataclasses import replace

    from app.services import following_service, sync_runner

    monkeypatch.setattr(github_account, "refresh_identity", lambda t: replace(t, github_login="newname"))
    seen = []
    monkeypatch.setattr(sync_runner, "_sync_everything", lambda p: seen.append(tenant.current().github_login) or {})
    monkeypatch.setattr(follower_service, "sync_followers",
                        lambda: seen.append(tenant.current().github_login) or {})
    monkeypatch.setattr(following_service, "sync_following", lambda: 0)
    monkeypatch.setattr(follower_service, "refresh_follower_cards", lambda: {})
    sync_runner.run_full_sync()
    sync_runner.run_audience_check()
    assert seen == ["newname", "newname"]


def test_the_demo_stays_with_its_account(account, monkeypatch):
    db = database.get_db()
    monkeypatch.setattr(demo, "DEMO_GITHUB_LOGIN", "OldName")
    monkeypatch.setattr(demo, "tenant_for", lambda u: Tenant(u["_id"], u["github"]["id"], u["github"]["login"], "t"))
    db["users"].insert_one({"github": {"id": 7, "login": "oldname"}})
    assert demo._load()[0].github_id == 7
    db["users"].update_one({"github.id": 7}, {"$set": {"github.login": "newname"}})
    db["users"].insert_one({"github": {"id": 99, "login": "oldname"}})  # took the name, then joined
    assert demo._load()[0].github_id == 7
    monkeypatch.setattr(demo, "DEMO_GITHUB_LOGIN", "oldname2")
    db["users"].insert_one({"github": {"id": 5, "login": "oldname2"}})
    assert demo._load()[0].github_id == 5  # another username in the settings picks again


# ── Followers ──────────────────────────────────────────────────────────────

def test_a_reused_username_is_not_the_person_who_left(account):
    db = tenant.tenant_db()
    db["follower_events"].insert_one({"github_id": 1, "login": "sam", "event_type": "unfollowed", "event_at": NOW})
    db["follower_snapshots"].insert_one({"github_id": 2, "login": "sam", "captured_at": NOW})  # someone new
    left = follower_service.get_current_unfollowed()
    assert [r["github_id"] for r in left["data"]] == [1]
    assert [e["github_id"] for e in follower_service.get_follower_history("sam")] == []


def test_old_rows_without_an_id_still_match_by_name(account):
    db = tenant.tenant_db()
    db["follower_events"].insert_one({"login": "ann", "event_type": "unfollowed", "event_at": NOW})
    db["follower_snapshots"].insert_one({"github_id": 3, "login": "ann", "captured_at": NOW})
    assert follower_service.get_current_unfollowed()["total"] == 0
    assert len(follower_service.get_follower_history("ann")) == 1


# ── Repositories ───────────────────────────────────────────────────────────

def store(name, repo_id, views):
    db = tenant.tenant_db()
    db["repo_snapshots"].insert_one({"name": name, "repo_id": repo_id})
    db["traffic_daily"].insert_one({"repo": name, "date": "2026-12-01", "views": views})
    db["star_snapshots"].insert_one({"repo": name, "stars": views, "captured_at": NOW})


def views():
    return {d["repo"]: d["views"] for d in tenant.tenant_db()["traffic_daily"].find({})
            if not d["repo"].startswith("~")}


def test_a_renamed_repository_keeps_its_history(account):
    store("old", 1, 10)
    store("other", 2, 20)
    assert repo_identity.follow_renames([{"id": 1, "name": "new"}, {"id": 2, "name": "other"}]) == 1
    assert views() == {"new": 10, "other": 20}
    db = tenant.tenant_db()
    assert db["star_snapshots"].find_one({"repo": "new"})["stars"] == 10
    assert {d["name"] for d in db["repo_snapshots"].find({})} == {"new", "other"}


def test_two_repositories_swapping_names(account):
    store("a", 1, 10)
    store("b", 2, 20)
    repo_identity.follow_renames([{"id": 1, "name": "b"}, {"id": 2, "name": "a"}])
    assert views() == {"b": 10, "a": 20}


def test_a_new_repository_does_not_inherit_a_deleted_ones_history(account):
    store("app", 1, 10)
    repo_identity.follow_renames([{"id": 9, "name": "app"}])
    assert views() == {}
    assert tenant.tenant_db()["traffic_daily"].count_documents({}) == 1  # set aside, not deleted


def test_renamed_to_a_name_with_leftover_history(account):
    store("app", 1, 10)
    tenant.tenant_db()["traffic_daily"].insert_one({"repo": "new", "date": "2026-12-01", "views": 99})
    repo_identity.follow_renames([{"id": 1, "name": "new"}])
    assert views() == {"new": 10}


def test_only_this_accounts_repositories_move(account):
    store("old", 1, 10)
    with tenant.use(Tenant(user_id=ObjectId(), github_id=8, github_login="bob", github_token="t")):
        store("old", 5, 50)
    repo_identity.follow_renames([{"id": 1, "name": "new"}])
    with tenant.use(Tenant(user_id=ObjectId(), github_id=9, github_login="x", github_token="t")):
        assert views() == {}
    raw = tenant.get_db()["traffic_daily"]
    assert raw.find_one({"views": 50})["repo"] == "old"


def test_nothing_happens_before_ids_are_stored(account):
    tenant.tenant_db()["repo_snapshots"].insert_one({"name": "app"})
    tenant.tenant_db()["traffic_daily"].insert_one({"repo": "app", "date": "2026-12-01", "views": 5})
    assert repo_identity.follow_renames([{"id": 1, "name": "app"}]) == 0
    assert views() == {"app": 5}
