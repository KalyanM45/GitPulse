"""Multi-user isolation, GitHub connection, and legacy-data adoption.

Uses the same signed-token setup as test_auth.py; MongoDB is mongomock and GitHub
is never called (fetch_viewer and the background job are stubbed).
"""

import time

import jwt
import mongomock
import pytest
from bson import ObjectId
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from app import database, github_account, tenant
from app.auth import crypto, firebase
from app.main import app
from app.routes import auth as auth_routes
from app.services import sync_runner

_real_run = sync_runner._run

KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


class FakeJwks:
    def get_signing_key_from_jwt(self, token):
        return type("K", (), {"key": KEY.public_key()})()


def token_for(uid: str, email: str) -> str:
    now = int(time.time())
    return jwt.encode(
        {
            "iss": "https://securetoken.google.com/test-project", "aud": "test-project",
            "auth_time": now - 5, "sub": uid, "iat": now - 5, "exp": now + 3600,
            "email": email, "email_verified": True,
        },
        KEY, algorithm="RS256", headers={"kid": "t"},
    )


@pytest.fixture(autouse=True)
def setup(monkeypatch):
    monkeypatch.setattr(firebase, "_jwks", FakeJwks())
    database._client = mongomock.MongoClient()
    started = []
    monkeypatch.setattr(sync_runner, "_run", lambda t, last_try=True: started.append(t))
    yield started
    database._client = None


@pytest.fixture
def client():
    return TestClient(app)


def h(uid, email):
    return {"Authorization": f"Bearer {token_for(uid, email)}"}


def make_connected_user(uid: str, email: str, gh_id: int, login: str, plan: str = "free") -> ObjectId:
    """A user with GitHub connected, on Free unless given a plan (the tests here
    that press "Sync now" give Pro Max: Free has none)."""
    users = database.get_db()["users"]
    grant = {} if plan == "free" else {"pro_granted": True, "granted_plan": plan}
    _id = users.insert_one({
        **grant,
        "firebase_uid": uid, "email": email, "name": "", "created_at": None,
        "github": {"id": gh_id, "login": login, "token_enc": crypto.encrypt(f"tok-{login}"),
                   "scopes": ["read:user", "repo"]},
    }).inserted_id
    return _id


def _grant(uid: str, plan: str = "pro_max") -> None:
    database.get_db()["users"].update_one({"firebase_uid": uid},
                                          {"$set": {"pro_granted": True, "granted_plan": plan}})


# ── Isolation ──────────────────────────────────────────────────────────────

def test_users_only_see_their_own_data(client):
    a = make_connected_user("uid-a", "a@x.com", 1, "alice", plan="pro_max")
    b = make_connected_user("uid-b", "b@x.com", 2, "bob", plan="pro_max")
    repos = database.get_db()["repo_snapshots"]
    repos.insert_one({"owner_id": a, "name": "alice-repo", "stars": 5})
    repos.insert_one({"owner_id": b, "name": "bob-repo", "stars": 9})
    repos.insert_one({"name": "unowned-legacy", "stars": 1})

    ra = client.get("/api/repos", headers=h("uid-a", "a@x.com")).json()
    rb = client.get("/api/repos", headers=h("uid-b", "b@x.com")).json()
    assert [r["name"] for r in ra["data"]] == ["alice-repo"]
    assert [r["name"] for r in rb["data"]] == ["bob-repo"]
    assert "owner_id" not in ra["data"][0]

    # Same repo name for two users is fine, and one can't open the other's.
    assert client.get("/api/repos/bob-repo", headers=h("uid-a", "a@x.com")).status_code == 404


def test_aggregations_are_scoped(client):
    a = make_connected_user("uid-a", "a@x.com", 1, "alice", plan="pro_max")
    b = make_connected_user("uid-b", "b@x.com", 2, "bob", plan="pro_max")
    repos = database.get_db()["repo_snapshots"]
    repos.insert_one({"owner_id": a, "name": "r1", "stars": 5, "is_private": False, "languages": {}})
    repos.insert_one({"owner_id": b, "name": "r2", "stars": 100, "is_private": False, "languages": {}})
    ov = client.get("/api/repos/overview", headers=h("uid-a", "a@x.com")).json()
    assert ov["total_repos"] == 1 and ov["total_stars"] == 5


def test_data_routes_need_github_connected(client):
    r = client.get("/api/repos", headers=h("uid-new", "new@x.com"))
    assert r.status_code == 409 and r.json()["detail"]["code"] == "github_not_connected"


def test_scoped_collection_refuses_other_owner():
    t = tenant.Tenant(ObjectId(), 1, "alice", "tok")
    with tenant.use(t):
        col = tenant.tenant_db()["repo_snapshots"]
        with pytest.raises(PermissionError):
            col.find_one({"owner_id": ObjectId()})


def test_tenant_db_without_user_fails_closed():
    with pytest.raises(tenant.NoTenant):
        tenant.tenant_db()


# ── Connecting GitHub ──────────────────────────────────────────────────────

def stub_viewer(monkeypatch, gh_id=42, login="alice", scopes=("repo", "read:user")):
    monkeypatch.setattr(
        auth_routes, "fetch_viewer",
        lambda token: ({"id": gh_id, "login": login, "avatar_url": "a"}, set(scopes)),
    )


def test_connect_stores_encrypted_token_and_starts_sync(client, monkeypatch, setup):
    stub_viewer(monkeypatch)
    me = client.get("/api/auth/me", headers=h("uid-a", "a@x.com")).json()
    assert me["github"] == {"connected": False}

    r = client.post("/api/github/connect", json={"access_token": "gho_secret_token_123", "confirmed": True},
                    headers=h("uid-a", "a@x.com"))
    assert r.status_code == 200, r.text
    assert r.json()["github"]["login"] == "alice" and r.json()["github"]["connected"]

    stored = database.get_db()["users"].find_one({"firebase_uid": "uid-a"})["github"]
    assert "gho_secret_token_123" not in str(stored)
    assert crypto.decrypt(stored["token_enc"]) == "gho_secret_token_123"
    assert len(setup) == 1 and setup[0].github_login == "alice"
    assert client.get("/api/github/sync", headers=h("uid-a", "a@x.com")).json()["status"] == "running"


def test_connect_requires_repo_scope(client, monkeypatch):
    stub_viewer(monkeypatch, scopes=("read:user",))
    r = client.post("/api/github/connect", json={"access_token": "gho_secret_token_123"},
                    headers=h("uid-a", "a@x.com"))
    assert r.status_code == 400 and r.json()["detail"]["code"] == "github_scope_missing"


def _connect(client, uid, email, token="gho_secret_token_123"):
    return client.post("/api/github/connect", json={"access_token": token, "confirmed": True}, headers=h(uid, email))


def test_two_users_share_one_github_account(client, monkeypatch, setup):
    stub_viewer(monkeypatch)
    assert _connect(client, "uid-a", "a@x.com").status_code == 200
    assert len(setup) == 1  # first connection: synced
    users = database.get_db()["users"]
    a = users.find_one({"firebase_uid": "uid-a"})
    data_id = a["github"]["data_id"]
    database.get_db()["repo_snapshots"].insert_one({"owner_id": data_id, "name": "shared-repo"})

    # While a's first sync runs, b connects: no second sync, same job.
    r = _connect(client, "uid-b", "b@x.com", "gho_other_token_456")
    assert r.status_code == 200 and len(setup) == 1
    assert r.json()["sync"]["status"] == "running"
    b = users.find_one({"firebase_uid": "uid-b"})
    assert b["github"]["data_id"] == data_id
    assert crypto.decrypt(b["github"]["token_enc"]) == "gho_other_token_456"  # their own token

    for uid, email in (("uid-a", "a@x.com"), ("uid-b", "b@x.com")):
        repos = client.get("/api/repos", headers=h(uid, email)).json()["data"]
        assert [x["name"] for x in repos] == ["shared-repo"]
    _grant("uid-b")  # new people are Free, which has no "Sync now"
    assert client.post("/api/github/sync", headers=h("uid-b", "b@x.com")).status_code == 409
    me_a = client.get("/api/auth/me", headers=h("uid-a", "a@x.com")).json()
    assert me_a["github"]["shared_with"] == ["b@x.com"]

    # One disconnecting leaves the other's view (and the data) intact.
    client.delete("/api/github/connect", headers=h("uid-a", "a@x.com"))
    assert [x["name"] for x in client.get("/api/repos", headers=h("uid-b", "b@x.com")).json()["data"]] == ["shared-repo"]
    # Reconnecting finds the same data again.
    _connect(client, "uid-a", "a@x.com")
    assert users.find_one({"firebase_uid": "uid-a"})["github"]["data_id"] == data_id


def test_connecting_to_a_freshly_synced_account_does_not_sync_again(client, monkeypatch, setup):
    stub_viewer(monkeypatch)
    _connect(client, "uid-a", "a@x.com")
    job = database.get_db()["sync_jobs"]
    job.update_many({}, {"$set": {"status": "succeeded"}})
    data_id = database.get_db()["users"].find_one({"firebase_uid": "uid-a"})["github"]["data_id"]
    database.get_db()["meta"].insert_one({"_id": f"sync:{data_id}", "last_sync_at": __import__("datetime").datetime.now(), "last_full_sync_at": __import__("datetime").datetime.now()})
    _connect(client, "uid-b", "b@x.com", "gho_other_token_456")
    assert len(setup) == 1
    assert client.get("/api/auth/me", headers=h("uid-b", "b@x.com")).json()["last_synced_at"]


def test_legacy_connection_keeps_its_data_when_shared(client, monkeypatch, setup):
    """Connected before data ids existed: data is under the first user's id."""
    a = make_connected_user("uid-a", "a@x.com", 42, "alice", plan="pro_max")
    database.get_db()["repo_snapshots"].insert_one({"owner_id": a, "name": "old-repo"})
    stub_viewer(monkeypatch)
    _connect(client, "uid-b", "b@x.com")
    assert [x["name"] for x in client.get("/api/repos", headers=h("uid-b", "b@x.com")).json()["data"]] == ["old-repo"]
    assert [x["name"] for x in client.get("/api/repos", headers=h("uid-a", "a@x.com")).json()["data"]] == ["old-repo"]


def test_switching_github_accounts_does_not_mix_data(client, monkeypatch, setup):
    stub_viewer(monkeypatch, gh_id=1, login="alice")
    _connect(client, "uid-a", "a@x.com")
    first = database.get_db()["users"].find_one({"firebase_uid": "uid-a"})["github"]["data_id"]
    # An admin unlinks them (scripts/link_github.py) so they can link another account.
    database.get_db()["users"].update_one({"firebase_uid": "uid-a"}, {"$unset": {"github_link": "", "github": ""}})
    stub_viewer(monkeypatch, gh_id=2, login="alice-work")
    assert _connect(client, "uid-a", "a@x.com").status_code == 200
    second = database.get_db()["users"].find_one({"firebase_uid": "uid-a"})["github"]["data_id"]
    assert first != second


def test_registry_backfill_is_idempotent():
    a = make_connected_user("uid-a", "a@x.com", 42, "alice", plan="pro_max")
    github_account.register_existing_accounts()
    github_account.register_existing_accounts()
    db = database.get_db()
    assert db["github_accounts"].find_one({"_id": 42})["data_id"] == a
    assert db["users"].find_one({"_id": a})["github"]["data_id"] == a


def test_old_unique_github_index_is_dropped():
    from app.indexes import ensure_user_indexes
    users = database.get_db()["users"]
    users.create_index("github.id", unique=True, partialFilterExpression={"github.id": {"$exists": True}})
    ensure_user_indexes()
    assert not users.index_information()["github.id_1"].get("unique")


def test_only_one_sync_job_at_a_time(client, monkeypatch, setup):
    a = make_connected_user("uid-a", "a@x.com", 1, "alice", plan="pro_max")
    assert client.post("/api/github/sync", headers=h("uid-a", "a@x.com")).status_code == 202
    assert client.post("/api/github/sync", headers=h("uid-a", "a@x.com")).status_code == 409
    assert len(setup) == 1


# ── Legacy data ────────────────────────────────────────────────────────────

def test_legacy_data_goes_to_owner_of_legacy_account():
    db = database.get_db()
    db["repo_snapshots"].insert_one({"name": "old-repo"})
    db["meta"].insert_one({"_id": "sync", "last_sync_at": None})

    owner = tenant.Tenant(ObjectId(), 7, "LegacyUser", "tok")  # GITHUB_USERNAME=legacyuser
    stranger = tenant.Tenant(ObjectId(), 8, "someoneelse", "tok")

    github_account.adopt_legacy_data(stranger)
    assert "owner_id" not in db["repo_snapshots"].find_one({"name": "old-repo"})

    github_account.adopt_legacy_data(owner)
    assert db["repo_snapshots"].find_one({"name": "old-repo"})["owner_id"] == owner.user_id
    assert db["meta"].find_one({"_id": f"sync:{owner.user_id}"})

    # A later account using the same username (e.g. after a rename) gets nothing.
    db["repo_snapshots"].insert_one({"name": "written-by-old-deploy"})
    impostor = tenant.Tenant(ObjectId(), 99, "legacyuser", "tok")
    github_account.adopt_legacy_data(impostor)
    assert "owner_id" not in db["repo_snapshots"].find_one({"name": "written-by-old-deploy"})


# ── Token rejected by GitHub ─────────────────────────────────────────────────


def _unauthorized():
    import requests

    resp = requests.Response()
    resp.status_code = 401
    return requests.HTTPError("401 Client Error: Unauthorized", response=resp)


def test_rejected_token_asks_to_reconnect_and_is_skipped(client, monkeypatch):
    _id = make_connected_user("uid-a", "a@x.com", 42, "alice", plan="pro_max")
    t = github_account.tenant_for(database.get_db()["users"].find_one({"_id": _id}))

    def boom():
        raise _unauthorized()

    monkeypatch.setattr(sync_runner, "_run_full_sync", lambda progress: boom())
    with tenant.use(t), pytest.raises(Exception):
        sync_runner.run_full_sync()

    me = client.get("/api/auth/me", headers=h("uid-a", "a@x.com")).json()
    assert me["github"]["needs_reconnect"] is True
    assert list(github_account.iter_tenants()) == []  # scheduled syncs skip it
    # GitHub data routes send the app to the reconnect screen... until they reconnect.
    stub_viewer(monkeypatch)
    client.post("/api/github/connect", json={"access_token": "gho_new_token_456"}, headers=h("uid-a", "a@x.com"))
    me = client.get("/api/auth/me", headers=h("uid-a", "a@x.com")).json()
    assert me["github"]["needs_reconnect"] is False
    assert [x.github_login for x in github_account.iter_tenants()] == ["alice"]


def test_cron_does_not_fail_for_a_rejected_token(monkeypatch):
    from app import cron

    make_connected_user("uid-a", "a@x.com", 42, "alice", plan="pro_max")
    monkeypatch.setattr(cron, "ensure_indexes", lambda: None)
    monkeypatch.setattr(cron, "run_full_sync", lambda: (_ for _ in ()).throw(_unauthorized()))
    monkeypatch.setenv("MONGODB_URI", "mongodb://x")
    cron.main()  # no SystemExit: a user needing to reconnect isn't a broken sync


def test_sync_button_reports_reconnect_and_data_routes_follow(client, monkeypatch):
    make_connected_user("uid-a", "a@x.com", 42, "alice", plan="pro_max")
    monkeypatch.setattr(sync_runner, "_run_full_sync", lambda progress: (_ for _ in ()).throw(_unauthorized()))

    r = client.post("/api/sync", headers=h("uid-a", "a@x.com"))
    assert r.status_code == 409 and r.json()["detail"]["code"] == "github_reconnect_required"
    r = client.get("/api/repos", headers=h("uid-a", "a@x.com"))
    assert r.status_code == 409 and r.json()["detail"]["code"] == "github_reconnect_required"
    assert client.get("/api/auth/me", headers=h("uid-a", "a@x.com")).json()["github"]["needs_reconnect"] is True


def test_revoked_token_falls_back_to_another_shared_token(monkeypatch):
    a = make_connected_user("uid-a", "a@x.com", 42, "alice", plan="pro_max")
    b = make_connected_user("uid-b", "b@x.com", 42, "alice", plan="pro_max")
    github_account.register_existing_accounts()
    tried = []

    def fake(progress):
        tok = tenant.current().github_token
        tried.append(tok)
        if tok == "tok-alice" and len(tried) == 1:
            raise _unauthorized()
        return {"ok": True}

    monkeypatch.setattr(sync_runner, "_run", _real_run)
    monkeypatch.setattr(sync_runner, "_run_full_sync", fake)
    database.get_db()["sync_jobs"].insert_one({"_id": a, "status": "running"})
    sync_runner.run_job(a, prefer=a)
    assert len(tried) == 2
    users = database.get_db()["users"]
    assert users.find_one({"_id": a})["github"].get("token_revoked_at")
    assert not users.find_one({"_id": b})["github"].get("token_revoked_at")
    assert sync_runner.job_status(a)["status"] == "done"


def test_cron_syncs_a_shared_account_once(monkeypatch, setup):
    from app import cron
    monkeypatch.setattr(cron, "ensure_indexes", lambda: None)
    make_connected_user("uid-a", "a@x.com", 42, "alice", plan="pro_max")
    make_connected_user("uid-b", "b@x.com", 42, "alice", plan="pro_max")
    github_account.register_existing_accounts()
    assert cron.dispatch()["started"] == 1
    assert len(setup) == 1


def test_reconnecting_after_a_failed_sync_retries_it(client, monkeypatch, setup):
    stub_viewer(monkeypatch)
    _connect(client, "uid-a", "a@x.com")
    data_id = database.get_db()["users"].find_one({"firebase_uid": "uid-a"})["github"]["data_id"]
    import datetime as dt
    database.get_db()["meta"].insert_one({"_id": f"sync:{data_id}", "last_sync_at": dt.datetime.now(), "last_full_sync_at": dt.datetime.now()})
    database.get_db()["sync_jobs"].update_one({"_id": data_id}, {"$set": {
        "status": "failed", "error_code": "github_reconnect_required"}})
    _connect(client, "uid-a", "a@x.com")
    assert len(setup) == 2


def test_removed_members_are_not_synced(monkeypatch, setup):
    from app import access, cron
    monkeypatch.setattr(cron, "ensure_indexes", lambda: None)
    monkeypatch.setattr(access, "ACCESS_MODE", "admins")  # dev copy: only admins are synced
    make_connected_user("uid-a", "gone@x.com", 1, "alice", plan="pro_max")
    assert cron.dispatch()["started"] == 0
    assert setup == []


# ── Linking a GitHub account to a login ──────────────────────────────────────

def test_first_connect_needs_confirmation_and_preview_saves_nothing(client, monkeypatch, setup):
    stub_viewer(monkeypatch)
    r = client.post("/api/github/preview", json={"access_token": "gho_secret_token_123"}, headers=h("uid-a", "a@x.com"))
    assert r.status_code == 200, r.text
    assert r.json()["login"] == "alice" and r.json()["email"] == "a@x.com" and not r.json()["already_linked"]
    assert not database.get_db()["users"].find_one({"firebase_uid": "uid-a"}).get("github")

    r = client.post("/api/github/connect", json={"access_token": "gho_secret_token_123"}, headers=h("uid-a", "a@x.com"))
    assert r.status_code == 400 and r.json()["detail"]["code"] == "confirmation_required"
    assert not setup

    assert _connect(client, "uid-a", "a@x.com").status_code == 200
    link = database.get_db()["users"].find_one({"firebase_uid": "uid-a"})["github_link"]
    assert link["id"] == 42 and link["login"] == "alice"


def test_linked_login_cannot_switch_github_account_even_after_disconnecting(client, monkeypatch, setup):
    stub_viewer(monkeypatch)
    _connect(client, "uid-a", "a@x.com")
    client.post("/api/github/disconnect", headers=h("uid-a", "a@x.com"))
    me = client.get("/api/auth/me", headers=h("uid-a", "a@x.com")).json()
    assert me["github"] == {"connected": False, "linked_login": "alice"}

    stub_viewer(monkeypatch, gh_id=99, login="mallory")
    for path in ("/api/github/preview", "/api/github/connect"):
        r = client.post(path, json={"access_token": "gho_other_token_456", "confirmed": True},
                        headers=h("uid-a", "a@x.com"))
        assert r.status_code == 409 and r.json()["detail"]["code"] == "github_account_locked", path

    # The linked account reconnects without asking again.
    stub_viewer(monkeypatch)
    r = client.post("/api/github/preview", json={"access_token": "gho_secret_token_123"}, headers=h("uid-a", "a@x.com"))
    assert r.json()["already_linked"]
    r = client.post("/api/github/connect", json={"access_token": "gho_secret_token_123"}, headers=h("uid-a", "a@x.com"))
    assert r.status_code == 200 and r.json()["github"]["login"] == "alice"


def test_connection_from_before_linking_counts_as_linked(client, monkeypatch, setup):
    make_connected_user("uid-a", "a@x.com", 42, "alice", plan="pro_max")
    stub_viewer(monkeypatch, gh_id=99, login="mallory")
    r = client.post("/api/github/connect", json={"access_token": "gho_other_token_456", "confirmed": True},
                    headers=h("uid-a", "a@x.com"))
    assert r.status_code == 409


# ── Stuck syncs ──────────────────────────────────────────────────────────────

def _job(data_id, **fields):
    database.get_db()["sync_jobs"].update_one({"_id": data_id}, {"$set": fields}, upsert=True)
    return database.get_db()["sync_jobs"].find_one({"_id": data_id})


def test_sync_without_progress_is_stopped_but_a_long_moving_one_is_not(client, monkeypatch, setup):
    import datetime as dt
    stub_viewer(monkeypatch)
    _connect(client, "uid-a", "a@x.com")
    data_id = database.get_db()["users"].find_one({"firebase_uid": "uid-a"})["github"]["data_id"]
    now = dt.datetime.now(dt.timezone.utc)

    # Running for 40 minutes, but made progress a minute ago: left alone.
    _job(data_id, status="running", started_at=now - dt.timedelta(minutes=40),
         progress_at=now - dt.timedelta(minutes=1))
    st = client.get("/api/sync-status", headers=h("uid-a", "a@x.com")).json()
    assert st["job"]["status"] == "running"
    _grant("uid-a")
    assert client.post("/api/github/sync", headers=h("uid-a", "a@x.com")).status_code == 409

    # No progress for 11 minutes: stopped, reported, and a new sync may start.
    _job(data_id, progress_at=now - dt.timedelta(minutes=11))
    st = client.get("/api/sync-status", headers=h("uid-a", "a@x.com")).json()
    assert st["job"]["status"] == "failed" and st["job"]["error_code"] == "sync_stalled"
    assert client.post("/api/github/sync", headers=h("uid-a", "a@x.com")).status_code == 202


def test_github_requests_count_as_progress(monkeypatch, setup):
    import datetime as dt
    from app.services import github_service
    _id = make_connected_user("uid-a", "a@x.com", 42, "alice", plan="pro_max")
    t = github_account.tenant_for(database.get_db()["users"].find_one({"_id": _id}))
    old = dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=9)
    _job(t.user_id, status="running", started_at=old, progress_at=old)

    def fake_sync(progress):
        with tenant.use(t):
            github_service._headers()  # what every GitHub request does
        return {"total_followers": 0}

    monkeypatch.setattr(sync_runner, "run_full_sync", fake_sync)
    seen = []
    monkeypatch.setattr(sync_runner, "_finish",
                        lambda *a, **k: seen.append(database.get_db()["sync_jobs"].find_one({"_id": t.user_id})))
    _real_run(t)
    progressed = seen[0]["progress_at"].replace(tzinfo=dt.timezone.utc)
    assert progressed > old + dt.timedelta(minutes=8)


def test_stopped_run_waking_up_does_not_overwrite_a_newer_job(monkeypatch, setup):
    import datetime as dt
    _id = make_connected_user("uid-a", "a@x.com", 42, "alice", plan="pro_max")
    t = github_account.tenant_for(database.get_db()["users"].find_one({"_id": _id}))
    first = dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc)

    def slow_sync(progress):
        # Meanwhile it was stopped as stalled and a new job started.
        _job(t.user_id, status="running", started_at=first + dt.timedelta(hours=1))
        return {"total_followers": 0}

    _job(t.user_id, status="running", started_at=first, progress_at=first)
    monkeypatch.setattr(sync_runner, "run_full_sync", slow_sync)
    _real_run(t)
    assert database.get_db()["sync_jobs"].find_one({"_id": t.user_id})["status"] == "running"


def test_sync_reports_which_repository_it_is_on(monkeypatch, setup):
    _id = make_connected_user("uid-a", "a@x.com", 42, "alice", plan="pro_max")
    t = github_account.tenant_for(database.get_db()["users"].find_one({"_id": _id}))
    seen = []

    def fake_sync(progress):
        progress("repos", {"done": 3, "total": 85, "item": "my-repo"})
        seen.append(sync_runner.job_status(t.user_id))
        return {"total_followers": 0}

    database.get_db()["sync_jobs"].update_one({"_id": t.user_id}, {"$set": {"status": "running"}}, upsert=True)
    monkeypatch.setattr(sync_runner, "run_full_sync", fake_sync)
    _real_run(t)
    assert seen[0]["step"] == "repos"
    assert seen[0]["detail"] == {"done": 3, "total": 85, "item": "my-repo"}
    assert sync_runner.job_status(t.user_id)["detail"] is None  # finished


def test_forks_are_left_out_of_commit_totals(setup):
    from app.services import repo_service
    _id = make_connected_user("uid-a", "a@x.com", 42, "alice", plan="pro_max")
    t = github_account.tenant_for(database.get_db()["users"].find_one({"_id": _id}))
    with tenant.use(t):
        col = repo_service.get_db()["repo_snapshots"]
        col.insert_one({"name": "mine", "is_fork": False, "is_private": False, "stars": 1, "forks": 0,
                        "commits_last_year": 30, "commits_total": 50, "languages": {}})
        col.insert_one({"name": "copied", "is_fork": True, "is_private": False, "stars": 0, "forks": 0,
                        "commits_last_year": 4000, "commits_total": 4400, "languages": {}})
        o = repo_service.get_overview()
    assert (o["total_commits_year"], o["total_commits"], o["total_repos"]) == (30, 50, 2)


def test_one_off_401_does_not_ask_for_reconnect(client, monkeypatch):
    """GitHub sometimes answers 401 by mistake: if the token still works when
    re-checked, the sync just fails, and nobody has to reconnect."""
    from app.services import github_service

    make_connected_user("uid-a", "a@x.com", 42, "alice", plan="pro_max")
    monkeypatch.setattr(github_service, "token_rejected", lambda token: False)
    monkeypatch.setattr(sync_runner, "_run", _real_run)
    monkeypatch.setattr(sync_runner, "_run_full_sync", lambda progress: (_ for _ in ()).throw(_unauthorized()))

    r = client.post("/api/sync", headers=h("uid-a", "a@x.com"))
    assert r.status_code != 409
    me = client.get("/api/auth/me", headers=h("uid-a", "a@x.com")).json()
    assert me["github"]["needs_reconnect"] is False


def test_unreachable_github_on_recheck_does_not_flag(monkeypatch):
    from app.services import github_service

    uid = make_connected_user("uid-a", "a@x.com", 42, "alice", plan="pro_max")
    monkeypatch.setattr(github_service, "token_rejected", lambda token: None)
    t = github_account.tenant_for(database.get_db()["users"].find_one({"_id": uid}))
    assert github_account.mark_token_revoked(t, _unauthorized()) is False
    assert not database.get_db()["users"].find_one({"_id": uid})["github"].get("token_revoked_at")


def test_refused_token_is_flagged_with_a_reason(monkeypatch):
    uid = make_connected_user("uid-a", "a@x.com", 42, "alice", plan="pro_max")
    t = github_account.tenant_for(database.get_db()["users"].find_one({"_id": uid}))
    assert github_account.mark_token_revoked(t, _unauthorized()) is True
    gh = database.get_db()["users"].find_one({"_id": uid})["github"]
    assert gh["token_revoked_at"] and gh["token_revoked_reason"]["detail"]
