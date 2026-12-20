"""Tracked profiles: admins add a GitHub user, GitPulse syncs their public data
with the admin's token, and a link + access code opens a read-only shared page."""

from datetime import date, datetime, timedelta, timezone

import pytest
from test_tenancy import client, h, make_connected_user, setup  # noqa: F401 (fixtures)

from app import access, database, tracked
from app import github_account
from app.services import github_service, insights_service, repo_service, sync_runner
from app.tenant import Tenant, use

ADMIN = "admin@x.com"


@pytest.fixture(autouse=True)
def admin(monkeypatch, setup):
    monkeypatch.setattr(access, "ADMIN_EMAILS", {ADMIN})
    # Record the started syncs here (start_job hands them to a thread).
    monkeypatch.setattr(sync_runner, "start_job",
                        lambda t, trigger="manual", started_by=None: setup.append(t) or True)
    monkeypatch.setattr(github_service, "fetch_user_by_login", lambda login: {
        "id": 777, "login": "Octo", "name": "Octo Cat", "avatar_url": "https://a/x", "type": "User",
    } if login.lower() == "octo" else None)
    return make_connected_user("uid-admin", ADMIN, 1, "boss")


def _add(client):
    r = client.post("/api/admin/tracked", json={"login": "@octo"}, headers=h("uid-admin", ADMIN))
    assert r.status_code == 200, r.text
    return r.json()


def test_admin_adds_profile_and_sync_uses_public_tenant(client, setup):
    body = _add(client)
    assert len(body["code"]) == tracked.CODE_LENGTH
    p = body["profile"]
    assert p["login"] == "Octo" and p["share_token"] and not p["claimed"]
    doc = database.get_db()["tracked_profiles"].find_one({})
    assert "code" not in doc and doc["code_hash"]
    # Registered, so a later sign-up with this GitHub account keeps the history.
    assert database.get_db()["github_accounts"].find_one({"_id": 777})["data_id"] == doc["data_id"]
    # Nothing is synced until the link is opened.
    assert setup == [] and doc["next_sync_at"] is None and p["status"] == "not_opened"
    assert tracked.dispatch()["started"] == 0
    r = client.post("/api/share/open", json={"token": doc["share_token"], "code": body["code"]})
    assert r.status_code == 200 and "job" in r.json()
    # The first visit started the first sync: public-only, the tracked login, the admin's token.
    (t,) = setup
    assert t.public_only and t.github_login == "Octo" and t.user_id == doc["data_id"]
    assert t.github_token == "tok-boss" and t.token_owner == admin_id()
    # The worker finds the same tenant for the account (nobody has connected it).
    (w,) = github_account.tenants_for_account(doc["data_id"])
    assert w.public_only and w.github_login == "Octo" and w.github_token == "tok-boss"


def admin_id():
    return database.get_db()["users"].find_one({"email": ADMIN})["_id"]


def test_only_admins_add(client):
    make_connected_user("uid-m", "m@x.com", 2, "member")
    r = client.post("/api/admin/tracked", json={"login": "octo"}, headers=h("uid-m", "m@x.com"))
    assert r.status_code == 403


def test_refuses_members_and_duplicates(client):
    make_connected_user("uid-o", "o@x.com", 777, "Octo")
    r = client.post("/api/admin/tracked", json={"login": "octo"}, headers=h("uid-admin", ADMIN))
    assert r.json()["detail"]["code"] == "already_member"


def test_refuses_account_with_earlier_private_data(client):
    database.get_db()["github_accounts"].insert_one({"_id": 777, "data_id": "x", "login": "Octo"})
    r = client.post("/api/admin/tracked", json={"login": "octo"}, headers=h("uid-admin", ADMIN))
    assert r.json()["detail"]["code"] == "has_private_data"


def test_unknown_user(client):
    r = client.post("/api/admin/tracked", json={"login": "nobody"}, headers=h("uid-admin", ADMIN))
    assert r.status_code == 404


def test_public_only_fetchers_use_login(monkeypatch):
    seen = []
    monkeypatch.setattr(github_service, "_paginate", lambda url, params=None: seen.append(url) or [])

    class R:
        status_code = 200
        def raise_for_status(self): pass
        def json(self): return {"login": "Octo"}
    monkeypatch.setattr(github_service, "_get", lambda url, **kw: seen.append(url) or R())
    t = Tenant(user_id="d", github_id=777, github_login="Octo", github_token="t", public_only=True)
    with use(t):
        github_service.fetch_all_following()
        github_service.fetch_all_repos()
        github_service.fetch_my_profile()
    assert seen == ["https://api.github.com/users/Octo/following", "https://api.github.com/users/Octo/repos",
                    "https://api.github.com/users/Octo"]


def test_public_only_sync_skips_traffic_and_is_not_a_traffic_day(monkeypatch):
    calls = []
    for name in ("fetch_repo_traffic_views", "fetch_repo_traffic_clones", "fetch_repo_referrers",
                 "fetch_repo_popular_paths"):
        monkeypatch.setattr(repo_service, name, lambda full, n=name: calls.append(n))
    for name in ("fetch_repo_languages", "fetch_repo_commit_activity"):
        monkeypatch.setattr(repo_service, name, lambda full: {} if "lang" in name else [])
    monkeypatch.setattr(repo_service, "fetch_repo_commit_count", lambda full: 3)
    monkeypatch.setattr(repo_service, "fetch_repo_branch_count", lambda full: 1)
    monkeypatch.setattr(repo_service, "fetch_repo_subscribers", lambda full: 2)
    monkeypatch.setattr(repo_service, "fetch_all_repos", lambda: [{
        "name": "r", "full_name": "Octo/r", "html_url": "u", "stargazers_count": 4}])

    t = Tenant(user_id="d", github_id=777, github_login="Octo", github_token="t", public_only=True)
    with use(t):
        repo_service.sync_repos()
        db = repo_service.get_db()
        assert calls == []
        assert db["sync_days"].find_one({})["public_only"] is True
        assert db["star_snapshots"].find_one({})["public_only"] is True
        # Not a day with traffic recorded (a gap), but a day followers were checked.
        assert insights_service._sync_days(db) == []
        assert insights_service._sync_days(db, public=True) == [datetime.now(timezone.utc).date()]

    # The person connects; their first full sync that day clears the flag.
    full = Tenant(user_id="d", github_id=777, github_login="Octo", github_token="t")
    with use(full):
        repo_service.record_sync_day(datetime.now(timezone.utc))
        assert "public_only" not in repo_service.get_db()["sync_days"].find_one({})


def _token():
    return database.get_db()["tracked_profiles"].find_one({})["share_token"]


def test_share_link_and_code(client):
    code = _add(client)["code"]
    token = _token()
    r = client.post("/api/share/open", json={"token": token, "code": code.lower()})
    assert r.status_code == 200 and r.json()["login"] == "Octo"
    assert client.post("/api/share/open", json={"token": "nope", "code": code}).status_code == 404
    assert client.post("/api/share/open", json={"token": token, "code": "WRONG123"}).status_code == 401

    # The dashboard's read endpoints, scoped to the tracked account, GET only.
    data_id = database.get_db()["tracked_profiles"].find_one({})["data_id"]
    database.get_db()["repo_snapshots"].insert_one({"owner_id": data_id, "name": "octo-repo", "stars": 4,
                                                    "is_private": False})
    database.get_db()["repo_snapshots"].insert_one({"owner_id": admin_id(), "name": "boss-repo", "stars": 1,
                                                    "is_private": False})
    hdr = {"X-Share-Token": token, "X-Share-Code": code}
    repos = client.get("/shared/api/repos", headers=hdr).json()
    assert [r["name"] for r in repos["data"]] == ["octo-repo"]
    assert client.get("/shared/api/sync-status", headers=hdr).json()["job"] is None
    assert client.get("/shared/api/repos", headers={**hdr, "X-Share-Code": "BAD"}).status_code == 401
    assert client.post("/shared/api/sync", headers=hdr).status_code == 403
    # Year in Pulse is the owner's own: not served on a shared page.
    assert client.get("/shared/api/pulse", headers=hdr).status_code == 404
    assert client.get("/shared/api/pulse/generate", headers=hdr).status_code == 404


def test_wrong_codes_lock_the_link(client):
    code = _add(client)["code"]
    token = _token()
    for _ in range(tracked.MAX_FAILURES):
        assert client.post("/api/share/open", json={"token": token, "code": "XXXXXXXX"}).status_code == 401
    r = client.post("/api/share/open", json={"token": token, "code": code})
    assert r.status_code == 429



def test_parallel_wrong_codes_still_lock_the_link(client, monkeypatch):
    """Guesses sent at once all read the profile before any failure is written:
    each must still count."""
    code = _add(client)["code"]
    token = _token()
    real = tracked._col
    stale = real().find_one({"share_token": token})

    class Stale:
        def __getattr__(self, name):
            return getattr(real(), name)

        def find_one(self, flt, *a, **k):
            return dict(stale) if flt == {"share_token": token} else real().find_one(flt, *a, **k)

    monkeypatch.setattr(tracked, "_col", lambda: Stale())
    for _ in range(tracked.MAX_FAILURES):
        assert client.post("/api/share/open", json={"token": token, "code": "XXXXXXXX"}).status_code == 401
    monkeypatch.setattr(tracked, "_col", real)
    assert client.post("/api/share/open", json={"token": token, "code": code}).status_code == 429

def test_rotate_code_and_link(client):
    body = _add(client)
    old_code, old_token = body["code"], _token()
    r = client.post(f"/api/admin/tracked/{body['profile']['id']}/code", json={"link": True},
                    headers=h("uid-admin", ADMIN)).json()
    assert r["code"] != old_code and r["profile"]["share_token"] != old_token
    assert client.post("/api/share/open", json={"token": old_token, "code": old_code}).status_code == 404
    assert client.post("/api/share/open", json={"token": _token(), "code": r["code"]}).status_code == 200


def test_claimed_when_person_connects(client):
    code = _add(client)["code"]
    token = _token()
    doc = database.get_db()["tracked_profiles"].find_one({})
    # They sign up with GitHub: same GitHub account, so the same data id.
    database.get_db()["users"].insert_one({"email": "o@x.com", "github": {"id": 777, "login": "Octo",
                                                                          "data_id": doc["data_id"]}})
    assert client.post("/api/share/open", json={"token": token, "code": code}).status_code == 410
    assert tracked.tenant_for_tracked(doc["data_id"]) is None
    listed = client.get("/api/admin/tracked", headers=h("uid-admin", ADMIN)).json()["profiles"]
    assert listed[0]["claimed"]


def test_remove_deletes_collected_data(client):
    body = _add(client)
    doc = database.get_db()["tracked_profiles"].find_one({})
    database.get_db()["follower_snapshots"].insert_one({"owner_id": doc["data_id"], "login": "x"})
    r = client.delete(f"/api/admin/tracked/{body['profile']['id']}", headers=h("uid-admin", ADMIN))
    assert r.status_code == 200
    db = database.get_db()
    assert db["follower_snapshots"].count_documents({}) == 0
    assert db["github_accounts"].count_documents({"_id": 777}) == 0
    assert db["tracked_profiles"].count_documents({}) == 0


def test_dispatch_starts_due_syncs(client, setup):
    _add(client)
    setup.clear()
    database.get_db()["tracked_profiles"].update_one({}, {"$set": {
        "next_sync_at": datetime(2020, 1, 1), "last_viewed_at": datetime.now(timezone.utc)}})
    counts = tracked.dispatch()
    assert counts["started"] == 1 and setup[0].public_only
    assert tracked.dispatch()["started"] == 0  # not due again for a day


def _set(**fields):
    database.get_db()["tracked_profiles"].update_one({}, {"$set": fields})


def _doc():
    return database.get_db()["tracked_profiles"].find_one({})


def test_sync_cadence_follows_visits():
    now = datetime(2026, 6, 1, tzinfo=timezone.utc)
    assert tracked.next_sync(None, now) is None
    assert tracked.next_sync(now - timedelta(days=2), now) == now + tracked.SYNC_EVERY
    assert tracked.next_sync(now - timedelta(days=10), now) == now + tracked.IDLE_EVERY
    assert tracked.next_sync(now - timedelta(days=40), now) is None


def test_unvisited_profiles_slow_down_then_pause(client, setup):
    _add(client)
    now = datetime.now(timezone.utc)
    _set(next_sync_at=now - timedelta(minutes=1), last_viewed_at=now - timedelta(days=10))
    assert tracked.dispatch(now)["started"] == 1
    assert abs(tracked._aware(_doc()["next_sync_at"]) - (now + tracked.IDLE_EVERY)) < timedelta(seconds=1)
    assert tracked.status(_doc(), now) == "idle"
    _set(next_sync_at=now - timedelta(minutes=1), last_viewed_at=now - timedelta(days=31))
    assert tracked.dispatch(now) == {"started": 0, "claimed": 0, "no_token": 0, "busy": 0, "paused": 1}
    assert _doc()["next_sync_at"] is None and tracked.status(_doc(), now) == "paused"


def test_a_visit_after_a_pause_syncs_at_once(client, setup):
    code = _add(client)["code"]
    token = _token()
    client.post("/api/share/open", json={"token": token, "code": code})
    setup.clear()
    long_ago = datetime.now(timezone.utc) - timedelta(days=40)
    database.get_db()["meta"].update_one({"_id": f"sync:{_doc()['data_id']}"},
                                         {"$set": {"last_sync_at": long_ago}}, upsert=True)
    _set(next_sync_at=None, last_viewed_at=long_ago)
    assert client.post("/api/share/open", json={"token": token, "code": code}).status_code == 200
    assert len(setup) == 1 and tracked.status(_doc()) == "active"
    assert _doc()["next_sync_at"] is not None
    # Looking again soon after doesn't sync again.
    assert client.post("/api/share/open", json={"token": token, "code": code}).status_code == 200
    assert len(setup) == 1


def test_a_recent_sync_is_not_repeated_on_a_visit(client, setup):
    code = _add(client)["code"]
    now = datetime.now(timezone.utc)
    database.get_db()["meta"].update_one({"_id": f"sync:{_doc()['data_id']}"},
                                         {"$set": {"last_sync_at": now - timedelta(hours=2)}}, upsert=True)
    _set(next_sync_at=None, last_viewed_at=now - timedelta(days=40), opened_at=now - timedelta(days=50))
    client.post("/api/share/open", json={"token": _token(), "code": code})
    assert setup == []
    assert tracked._aware(_doc()["next_sync_at"]) <= now + timedelta(hours=22)


def test_a_link_not_opened_in_time_expires_until_renewed(client):
    body = _add(client)
    _set(link_expires_at=datetime.now(timezone.utc) - timedelta(minutes=1))
    r = client.post("/api/share/open", json={"token": _token(), "code": body["code"]})
    assert r.status_code == 410 and r.json()["detail"]["code"] == "share_expired"
    listed = client.get("/api/admin/tracked", headers=h("uid-admin", ADMIN)).json()["profiles"]
    assert listed[0]["status"] == "expired"
    r = client.post(f"/api/admin/tracked/{body['profile']['id']}/code", json={"link": True},
                    headers=h("uid-admin", ADMIN)).json()
    assert r["profile"]["status"] == "not_opened"
    assert client.post("/api/share/open", json={"token": _token(), "code": r["code"]}).status_code == 200


def test_an_opened_link_never_expires(client):
    body = _add(client)
    assert client.post("/api/share/open", json={"token": _token(), "code": body["code"]}).status_code == 200
    _set(link_expires_at=datetime.now(timezone.utc) - timedelta(days=1))
    assert client.post("/api/share/open", json={"token": _token(), "code": body["code"]}).status_code == 200


def test_share_status_for_an_open_page(client):
    body = _add(client)
    hdr = {"X-Share-Token": _token(), "X-Share-Code": body["code"]}
    r = client.get("/api/share/status", headers=hdr)
    assert r.status_code == 200 and r.json()["login"] == "Octo"
    assert client.get("/api/share/status", headers={**hdr, "X-Share-Code": "BAD12345"}).status_code == 401


def test_shared_visits_count_as_sessions_only_with_include_shared(client):
    code = _add(client)["code"]
    hdr = {"X-Share-Token": _token(), "X-Share-Code": code, "X-Device-Id": "browser-one",
           "User-Agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537"}
    assert client.get("/shared/api/ping", headers=hdr).status_code == 200
    assert client.get("/shared/api/repos", headers=hdr).status_code == 200  # same block: one session
    client.get("/shared/api/ping", headers={**hdr, "X-Device-Id": "browser-two"})
    assert database.get_db()["share_sessions"].count_documents({}) == 2

    admin = h("uid-admin", ADMIN)
    plain = client.get("/api/admin/insights?days=7", headers=admin).json()
    assert not any(p["email"] == "@Octo" for p in plain["people"])
    assert plain["totals"]["sessions_shared"] == 0
    both = client.get("/api/admin/insights?days=7&include_shared=true", headers=admin).json()
    (octo,) = [p for p in both["people"] if p["email"] == "@Octo"]
    assert octo["shared"] and octo["online"] and octo["sessions"] == 2 and octo["minutes"] == 2
    assert both["totals"]["sessions_shared"] == 2

    assert all(s["email"] != "@Octo" for s in client.get("/api/admin/sessions", headers=admin).json())
    listed = client.get("/api/admin/sessions?include_shared=true&email=@octo", headers=admin).json()
    assert len(listed) == 2 and all(s["shared"] and s["browser"] == "Chrome" for s in listed)

    # Stopping tracking removes the visits too.
    pid = database.get_db()["tracked_profiles"].find_one({})["_id"]
    client.delete(f"/api/admin/tracked/{pid}", headers=admin)
    assert database.get_db()["share_sessions"].count_documents({}) == 0
    assert database.get_db()["share_activity"].count_documents({}) == 0
