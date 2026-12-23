"""Deleting an account from Settings: 30 days to change your mind, then everything goes."""

import time
from datetime import datetime, timedelta, timezone

import mongomock
import pytest
from bson import ObjectId

from fastapi.testclient import TestClient

from app import access, account_deletion, cron, database, github_account
from app.auth import firebase, firebase_admin
from app.auth.crypto import encrypt
from app.main import app
import test_sessions as ts

ANN, ADMIN = "ann@example.com", "admin@example.com"


@pytest.fixture(autouse=True)
def gone(monkeypatch):
    monkeypatch.setattr(firebase, "_jwks", ts.FakeJwks())
    monkeypatch.setattr(access, "ACCESS_MODE", "open")
    monkeypatch.setattr(access, "ADMIN_EMAILS", {ADMIN})
    deleted = []
    monkeypatch.setattr(firebase_admin, "delete_user", deleted.append)
    database._client = mongomock.MongoClient()
    yield deleted
    database._client = None


@pytest.fixture
def client():
    return TestClient(app)


def db():
    return database.get_db()


def join(client, email, github_id=None, data_id=None):
    head = ts.token(email, int(time.time()) - 60)
    assert client.get("/api/auth/me", headers=head).status_code == 200
    if github_id:
        data_id = data_id or ObjectId()
        gh = {"id": github_id, "login": f"gh{github_id}", "data_id": data_id, "token_enc": encrypt("t"), "scopes": ["repo"]}
        db()["users"].update_one({"email": email}, {"$set": {"github": gh, "github_link": {"id": github_id, "login": gh["login"]}}})
        db()["github_accounts"].update_one({"_id": github_id}, {"$set": {"data_id": data_id}}, upsert=True)
        for name in github_account.DATA_COLLECTIONS:
            db()[name].insert_one({"owner_id": data_id, "x": email})
        db()["meta"].update_one({"_id": f"sync:{data_id}"}, {"$set": {"last_sync_at": datetime.now(timezone.utc)}}, upsert=True)
        db()["sync_jobs"].update_one({"_id": data_id}, {"$set": {"status": "done"}}, upsert=True)
        client.get("/api/auth/me", headers=head)  # gives the account its place in the schedule
        assert db()["sync_schedule"].find_one({"_id": data_id})
        db()["sync_runs"].insert_one({"account": data_id, "started_by": db()["users"].find_one({"email": email})["_id"]})
    return head, data_id


def make_due(email):
    db()["users"].update_one({"email": email}, {"$set": {"deletion.delete_at": datetime.now(timezone.utc) - timedelta(minutes=1)}})


def test_asking_sets_a_date_30_days_on_and_nothing_else_changes(client, gone):
    head, data_id = join(client, ANN, 5)
    d = client.post("/api/settings/deletion", headers=head).json()["deletion"]
    left = datetime.fromisoformat(d["delete_at"]) - datetime.now(timezone.utc)
    assert timedelta(days=29, hours=23) < left <= timedelta(days=30)
    me = client.get("/api/auth/me", headers=head)  # still signed in
    assert me.status_code == 200 and me.json()["deletion"] == d
    assert client.post("/api/settings/deletion", headers=head).json()["deletion"] == d  # twice: same date
    assert account_deletion.purge_due() == 0 and not gone
    assert db()["traffic_daily"].count_documents({"owner_id": data_id}) == 1


def test_signing_out_never_deletes_and_deleting_never_signs_out(client):
    head, _ = join(client, ANN, 5)
    client.post("/api/auth/signout", headers=head)
    assert "deletion" not in db()["users"].find_one({"email": ANN})
    again = ts.token(ANN, int(time.time()) - 5)
    client.post("/api/settings/deletion", headers=again)
    assert client.get("/api/auth/me", headers=again).status_code == 200


def test_syncs_stop_while_waiting_and_come_back_when_kept(client):
    head, data_id = join(client, ANN, 5)
    client.post("/api/settings/deletion", headers=head)
    assert list(github_account.iter_tenants()) == [] and github_account.tenants_for_account(data_id) == []
    r = client.post("/api/github/sync", headers=head)
    assert r.status_code == 409 and r.json()["detail"]["code"] == "deletion_pending"
    assert client.delete("/api/settings/deletion", headers=head).json() == {"deletion": None}
    assert len(github_account.tenants_for_account(data_id)) == 1
    make_later = account_deletion.purge_due()
    assert make_later == 0 and db()["users"].count_documents({"email": ANN}) == 1


def test_when_the_day_comes_everything_of_theirs_goes(client, gone):
    head, data_id = join(client, ANN, 5)
    other, other_data = join(client, "bob@example.com", 6)
    uid = f"uid-{ANN}"
    db()["error_events"].insert_many([{"uid": uid}, {"email": ANN}, {"email": "bob@example.com"}])
    db()["pro_grants"].insert_one({"_id": ANN})
    db()["admin_actions"].insert_one({"target": ANN, "action": "plan"})
    db()["tracked_profiles"].insert_one({"github_id": 5, "data_id": data_id})
    db()["share_sessions"].insert_one({"data_id": data_id})
    client.post("/api/settings/deletion", headers=head)
    make_due(ANN)
    assert cron.account_deletion.purge_due() == 1
    assert gone == [uid]
    left = {}
    for name in db().list_collection_names():
        for doc in db()[name].find({}):
            if any(x in str(doc) for x in (ANN, str(data_id))):
                left[name] = doc
    assert set(left) == {"session_cutoffs"}  # only what refuses their old sign-ins
    assert db()["github_accounts"].count_documents({"_id": 5}) == 0
    for name in github_account.DATA_COLLECTIONS:  # someone else's data is untouched
        assert db()[name].count_documents({"owner_id": other_data}) == 1, name
    assert client.get("/api/auth/me", headers=other).status_code == 200
    # A tab left open can't bring the account back.
    assert client.get("/api/auth/me", headers=head).status_code == 401
    assert db()["users"].count_documents({"email": ANN}) == 0


def test_shared_github_data_stays_until_the_last_login_goes(client):
    head, data_id = join(client, ANN, 5)
    bob, _ = join(client, "bob@example.com", 5, data_id)
    db()["users"].update_one({"email": "bob@example.com"}, {"$unset": {"github": ""}})  # disconnected, still linked
    client.post("/api/settings/deletion", headers=head)
    make_due(ANN)
    assert account_deletion.purge_due() == 1
    assert db()["traffic_daily"].count_documents({"owner_id": data_id}) == 2
    client.post("/api/settings/deletion", headers=bob)
    make_due("bob@example.com")
    assert account_deletion.purge_due() == 1
    assert db()["traffic_daily"].count_documents({}) == 0


def test_an_erase_that_fails_is_tried_again_and_cant_be_undone(client, monkeypatch, gone):
    head, _ = join(client, ANN, 5)
    client.post("/api/settings/deletion", headers=head)
    make_due(ANN)

    def down(uid):
        raise firebase_admin.AdminError(502, "x", "down")

    monkeypatch.setattr(firebase_admin, "delete_user", down)
    assert account_deletion.purge_due() == 0
    r = client.delete("/api/settings/deletion", headers=head)
    assert r.status_code == 409 and r.json()["detail"]["code"] == "deletion_started"
    monkeypatch.setattr(firebase_admin, "delete_user", gone.append)
    assert account_deletion.purge_due() == 0  # not straight away
    db()["users"].update_one({"email": ANN}, {"$set": {"deletion.erasing_at": datetime.now(timezone.utc) - timedelta(hours=2)}})
    assert account_deletion.purge_due() == 1 and db()["users"].count_documents({}) == 0


def test_an_account_that_never_connected_github(client):
    head, _ = join(client, ANN)
    client.post("/api/settings/deletion", headers=head)
    make_due(ANN)
    assert account_deletion.purge_due() == 1 and db()["users"].count_documents({}) == 0


def test_not_for_admins_or_while_paying(client):
    head, _ = join(client, ADMIN)
    assert client.post("/api/settings/deletion", headers=head).json()["detail"]["code"] == "admin_account"
    head, _ = join(client, ANN, 5)
    db()["users"].update_one({"email": ANN}, {"$set": {"billing": {"status": "active", "plan": "pro"}}})
    assert client.post("/api/settings/deletion", headers=head).json()["detail"]["code"] == "subscription_active"
    db()["users"].update_one({"email": ANN}, {"$set": {"billing.cancel_at_period_end": True}})
    assert client.post("/api/settings/deletion", headers=head).status_code == 200


def test_signing_up_records_which_terms_were_shown(client):
    join(client, ANN)
    t = db()["users"].find_one({"email": ANN})["terms"]
    assert t["version"] and t["accepted_at"]


def test_the_scheduler_erases_due_accounts(client, monkeypatch):
    head, _ = join(client, ANN, 5)
    client.post("/api/settings/deletion", headers=head)
    make_due(ANN)
    monkeypatch.setattr(cron, "ensure_indexes", lambda: None)
    monkeypatch.setattr(cron.schedule, "dispatch", lambda remaining_ms: {})
    monkeypatch.setattr(cron.tracked, "dispatch", lambda: {})
    assert cron.dispatch()["accounts_deleted"] == 1


def test_firebase_deletion_accepts_an_account_already_gone(monkeypatch):
    class R:
        def __init__(self, code, text):
            self.status_code, self.text = code, text
    monkeypatch.undo()
    monkeypatch.setattr(firebase_admin, "_load_key", lambda: {"project_id": "p"})
    monkeypatch.setattr(firebase_admin, "_access_token", lambda k: "t")
    monkeypatch.setattr(firebase_admin.requests, "post", lambda *a, **k: R(400, "USER_NOT_FOUND"))
    firebase_admin.delete_user("u")
    monkeypatch.setattr(firebase_admin.requests, "post", lambda *a, **k: R(500, "no"))
    with pytest.raises(firebase_admin.AdminError):
        firebase_admin.delete_user("u")
