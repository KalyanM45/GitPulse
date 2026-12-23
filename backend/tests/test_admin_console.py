"""The admin console: its own sign-in, the Errors page, the activity log and a
member's page."""

import time
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app import audit, config, database, errors
from app.auth import sessions
from app.main import app
from app.services import sync_log

from test_security import _admin_routes
from test_sessions import ADMIN, MEMBER, client, setup, token  # noqa: F401  (fixtures)
from test_tenancy import make_connected_user

SITE = "https://admin.example.com"


def now() -> int:
    return int(time.time())


# ── Signing in to the console ────────────────────────────────────────────────

@pytest.mark.console_sign_in
def test_an_admins_app_session_cannot_use_any_admin_route(client):
    app_session = token(ADMIN, now() - 60)
    assert client.get("/api/auth/me", headers=app_session).status_code == 200
    for method, path in _admin_routes():
        if (method, path) == ("POST", "/api/admin/session"):
            continue
        r = client.request(method, path, headers=app_session, json={})
        assert r.status_code == 403 and r.json()["detail"]["code"] == "admin_session_required", (method, path)


@pytest.mark.console_sign_in
def test_console_opens_for_that_sign_in_only(client):
    t = now() - 30
    console, other = token(ADMIN, t), token(ADMIN, t - 30)
    r = client.post("/api/admin/session", headers=console)
    assert r.status_code == 200 and r.json()["email"] == ADMIN
    assert client.get("/api/admin/members", headers=console).status_code == 200
    # A refreshed token of the same sign-in carries on; another sign-in doesn't.
    assert client.get("/api/admin/session", headers=token(ADMIN, t, refreshed=now() - 1)).status_code == 200
    assert client.get("/api/admin/members", headers=other).status_code == 403
    assert [a["action"] for a in audit.recent()["items"]] == ["console_opened"]


@pytest.mark.console_sign_in
def test_console_needs_a_recent_sign_in_an_admin_and_runs_out(client):
    r = client.post("/api/admin/session", headers=token(ADMIN, now() - 3600))
    assert r.status_code == 403 and r.json()["detail"]["code"] == "sign_in_again"
    r = client.post("/api/admin/session", headers=token(MEMBER, now() - 5))
    assert r.status_code == 403 and r.json()["detail"]["code"] == "not_admin"

    me = token(ADMIN, now() - 5)
    assert client.post("/api/admin/session", headers=me).status_code == 200
    database.get_db()["sessions"].update_many({}, {"$set": {"console_until": datetime.now(timezone.utc) - timedelta(seconds=1)}})
    assert client.get("/api/admin/members", headers=me).json()["detail"]["code"] == "admin_session_required"


@pytest.mark.console_sign_in
def test_signing_out_closes_the_console(client):
    me = token(ADMIN, now() - 5)
    client.post("/api/admin/session", headers=me)
    client.post("/api/auth/signout", headers=me)
    assert client.get("/api/admin/members", headers=me).status_code == 401


@pytest.mark.console_sign_in
@pytest.mark.parametrize("origin,ok", [(SITE, True), ("https://app.example.com", False), (None, False)])
def test_console_opens_only_from_its_own_site(client, monkeypatch, origin, ok):
    monkeypatch.setattr(config, "ADMIN_APP_URL", SITE + "/gitpulse")
    h = {**token(ADMIN, now() - 5), **({"Origin": origin} if origin else {})}
    r = client.post("/api/admin/session", headers=h)
    assert (r.status_code == 200) is ok
    assert ok or r.json()["detail"]["code"] == "wrong_site"


# ── Errors ───────────────────────────────────────────────────────────────────

def _report(client, headers=None, **body):
    return client.post("/api/errors", headers=headers or {}, json={"source": "signin", **body})


def test_a_failed_sign_in_is_recorded_without_trusting_the_browser(client):
    assert _report(client, code="auth/popup-blocked", message="Blocked", email=MEMBER).status_code == 202
    (e,) = database.get_db()["error_events"].find()
    assert e["email"] == MEMBER and e["email_verified"] is False and e["uid"] is None
    # So it isn't shown as something that member ran into.
    assert errors.of_person(None, MEMBER) == []
    # Signed in, the token says who it is, whatever the body claims.
    _report(client, token(MEMBER, now() - 5), source="connect", code="x", email="someone@else.com")
    (e,) = errors.of_person(f"uid-{MEMBER}", MEMBER)
    assert e["email"] == MEMBER and e["email_verified"]


def test_reports_are_limited_and_checked(client):
    assert client.post("/api/errors", json={"source": "sync"}).status_code == 422  # server-side only
    for _ in range(25):
        assert _report(client, code="c").status_code == 202
    assert database.get_db()["error_events"].count_documents({}) == 20


def test_daily_cap(client, monkeypatch):
    monkeypatch.setattr(errors, "_DAILY_CAP", 2)
    assert [errors.record("api", code="x") for _ in range(3)] == [True, True, False]
    assert errors.record("page", code="x")  # the browser's share is its own


@pytest.mark.parametrize("raw,secret", [
    ("bad token gho_abcDEF123456 here", "gho_abcDEF123456"),
    ("github_pat_11AAA_bbb failed", "11AAA_bbb"),
    ("mongodb+srv://user:hunter2@cluster.x.net/db", "hunter2"),
    ("Authorization: Bearer abcdefghijklmnop1234", "abcdefghijklmnop1234"),
    ("GET https://x.dev/shared#t=SECRETTOKEN&c=CODE1234", "CODE1234"),
    ("https://api.x/y?access_token=zzz9 (404)", "zzz9"),
    ("eyJhbGciOi.eyJzdWIiOiJ4.sig-part", "eyJzdWIiOiJ4"),
])
def test_secrets_are_never_stored(raw, secret):
    assert secret not in errors.scrub(raw)


def test_unhandled_error_and_chosen_5xx_are_recorded(client, monkeypatch):
    from app.routes import auth as auth_routes

    def boom(*a):
        raise ValueError("broke on gho_secret123")
    monkeypatch.setattr(auth_routes, "_last_synced_at", boom)
    r = TestClient(app, raise_server_exceptions=False).get("/api/auth/me", headers=token(MEMBER, now() - 5))
    assert r.status_code == 500
    (e,) = database.get_db()["error_events"].find()
    assert e["source"] == "api" and e["code"] == "ValueError" and e["where"] == "GET /api/auth/me"
    assert e["email"] == MEMBER and "secret123" not in e["message"]
    assert any("routes/auth.py" in line for line in e["trace"])

    monkeypatch.setattr("app.routes.auth.fetch_viewer", lambda t: (_ for _ in ()).throw(auth_routes.requests.ConnectionError()))
    r = client.post("/api/github/preview", headers=token(MEMBER, now() - 5), json={"access_token": "t" * 20})
    assert r.status_code == 503 and r.json()["detail"]["code"] == "github_unreachable"
    assert database.get_db()["error_events"].find_one({"code": "github_unreachable"})["status"] == 503
    # A refusal that isn't our fault (4xx) isn't an error.
    client.get("/api/admin/members", headers=token(MEMBER, now() - 5))
    assert database.get_db()["error_events"].count_documents({}) == 2


def test_failed_sync_is_recorded_for_its_owner(client):
    uid = make_connected_user(f"uid-{MEMBER}", MEMBER, 7, "octo")
    ok, bad = sync_log.start(uid, "manual", started_by=uid), sync_log.start(uid, "scheduled")
    sync_log.finish(ok, failed=False)
    sync_log.finish(bad, failed=True, error="GitHub took too long.", code="sync_stalled")
    sync_log.finish(bad, failed=True, error="again", code="sync_stalled")  # already closed
    (e,) = database.get_db()["error_events"].find()
    assert (e["source"], e["code"], e["email"], e["login"]) == ("sync", "sync_stalled", MEMBER, "octo")


def test_problems_group_fix_and_come_back(client):
    me = token(ADMIN, now() - 5)
    for n in (31, 32):
        errors.record("page", message=f"timeout after {n}s", where="/dashboard", email=MEMBER)
    errors.record("signin", code="auth/popup-blocked")
    rows = client.get("/api/admin/errors", headers=me).json()["problems"]
    crash = next(r for r in rows if r["source"] == "page")
    assert len(rows) == 2 and crash["count"] == 2 and crash["people"] == 1 and crash["message"] == "timeout after 32s"
    assert client.get("/api/admin/overview", headers=me).json()["open_problems"] == 2

    url = f"/api/admin/errors/{crash['id']}"
    assert client.get(url, headers=me).json()["total"] == 2
    assert client.put(url, headers=me, json={"fixed": True}).status_code == 200
    rows = client.get("/api/admin/errors", headers=me).json()["problems"]
    assert [r["status"] for r in rows] == ["open", "fixed"] and rows[1]["fixed_by"] == ADMIN
    assert len(client.get("/api/admin/errors?source=page", headers=me).json()["problems"]) == 1

    time.sleep(0.01)
    errors.record("page", message="timeout after 9s", where="/dashboard")
    crash = client.get("/api/admin/errors?source=page", headers=me).json()["problems"][0]
    assert crash["status"] == "open" and crash["came_back"] and crash["count"] == 3
    assert client.put("/api/admin/errors/nope", headers=me, json={"fixed": True}).status_code == 404


# ── Activity ─────────────────────────────────────────────────────────────────

def test_every_change_an_admin_makes_is_logged(client):
    me = token(ADMIN, now() - 5)
    member = token(MEMBER, now() - 50)
    client.get("/api/auth/me", headers=member)
    sid = next(s["id"] for s in client.get("/api/admin/sessions", headers=me).json() if s["email"] == MEMBER)
    client.put(f"/api/admin/members/{MEMBER}/plan", headers=me, json={"plan": "pro_max"})
    client.post(f"/api/admin/members/{MEMBER}/reset-sent", headers=me)
    client.post(f"/api/admin/sessions/{sid}/end", headers=me)
    client.post(f"/api/admin/members/{MEMBER}/sign-out", headers=me)
    # A refused change isn't one.
    assert client.put(f"/api/admin/members/{ADMIN}/plan", headers=me, json={"plan": "free"}).status_code == 400

    log = client.get("/api/admin/activity", headers=me).json()
    assert log["total"] == 4
    assert [a["action"] for a in log["items"]] == ["signed_out_everywhere", "session_ended", "password_reset_sent", "plan_changed"]
    assert all(a["admin"] == ADMIN and a["target"] == MEMBER for a in log["items"])
    assert log["items"][-1]["detail"] == "Pro Max"


# ── A member's page ──────────────────────────────────────────────────────────

def test_member_who_never_connected(client):
    client.get("/api/auth/me", headers=token(MEMBER, now() - 50))
    _report(client, token(MEMBER, now() - 50), source="connect", code="auth/popup-closed-by-user")
    m = client.get(f"/api/admin/members/{MEMBER}", headers=token(ADMIN, now() - 5)).json()
    assert m["next_step"] == "connect" and m["github"] is None and m["syncs"] == []
    assert [p["code"] for p in m["problems"]] == ["auth/popup-closed-by-user"]
    assert {t["kind"] for t in m["timeline"]} == {"joined", "visited", "problem"}
    assert len(m["sessions"]) == 1


def test_connected_member_shows_health_but_no_dashboard_content(client):
    uid = make_connected_user(f"uid-{MEMBER}", MEMBER, 7, "octo")
    db = database.get_db()
    db["repo_snapshots"].insert_one({"owner_id": uid, "name": "secret-project", "is_private": True})
    db["meta"].insert_one({"_id": f"sync:{uid}", "last_sync_at": datetime.now(timezone.utc)})
    sync_log.finish(sync_log.start(uid, "connect", started_by=uid), failed=False)
    r = client.get(f"/api/admin/members/{MEMBER}", headers=token(ADMIN, now() - 5))
    m = r.json()
    assert m["next_step"] == "done" and m["github"]["login"] == "octo" and m["github"]["repositories"] == 1
    assert [s["status"] for s in m["syncs"]] == ["done"]
    assert "secret-project" not in r.text and "token_enc" not in r.text
    assert client.get("/api/admin/members/nobody@x.com", headers=token(ADMIN, now() - 5)).status_code == 404


def test_console_time_limit_is_twelve_hours():
    assert sessions.CONSOLE_FOR == timedelta(hours=12)


def test_an_error_before_sign_in_names_who_used_that_browser(client):
    from app import account_deletion

    db, at = database.get_db(), datetime.now(timezone.utc)
    mine, other = "a" * 32, "b" * 32

    def fail(device, code):
        client.post("/api/errors", headers={"X-Device-Id": device}, json={"source": "signin", "code": code, "where": "/signup"})

    def session(email, device, start, end):
        db["sessions"].insert_one({"uid": f"uid-{email}", "email": email, "device_id": device, "signed_in_at": at + start, "last_seen_at": at + end})

    fail(mine, "auth/network-request-failed")
    fail(other, "auth/popup-blocked")
    for e in ("near@example.com", "far@example.com"):
        db["users"].insert_one({"email": e, "firebase_uid": f"uid-{e}"})
    session("far@example.com", mine, -timedelta(days=3), -timedelta(days=2))
    session("near@example.com", mine, timedelta(seconds=22), timedelta(minutes=5))
    session("gone@example.com", other, timedelta(0), timedelta(0))  # has no account any more
    got = {p["code"]: p for p in client.get("/api/admin/errors", headers=token(ADMIN, now() - 5)).json()["problems"]}
    p = got["auth/network-request-failed"]
    assert p["who"] == {"email": "near@example.com", "sure": False} and p["people"] == 1
    assert got["auth/popup-blocked"]["who"] is None and got["auth/popup-blocked"]["people"] == 0
    e = client.get(f"/api/admin/errors/{p['id']}", headers=token(ADMIN, now() - 5)).json()["items"][0]
    assert e["likely_email"] == "near@example.com" and e["email"] is None and "device_id" not in e
    # Goes with their account.
    account_deletion.firebase_admin.delete_user, keep = lambda uid: None, account_deletion.firebase_admin.delete_user
    try:
        account_deletion._erase(db["users"].find_one({"email": "near@example.com"}))
    finally:
        account_deletion.firebase_admin.delete_user = keep
    assert db["error_events"].count_documents({"device_id": mine}) == 0


def test_errors_are_kept_for_good_fixed_or_not(client):
    from app import indexes

    db, me = database.get_db(), token(ADMIN, now() - 5)
    db["error_events"].create_index("expires_at", expireAfterSeconds=0)  # the old deletion index
    indexes.ensure_indexes()
    assert "expires_at_1" not in db["error_events"].index_information()
    errors.record("page", message="old one", where="/a", email=MEMBER)
    errors.record("page", message="new one", where="/b", email=MEMBER)
    assert "expires_at" not in db["error_events"].find_one()
    db["error_events"].update_one({"message": "old one"}, {"$set": {"at": datetime.now(timezone.utc) - timedelta(days=400)}})
    rows = client.get("/api/admin/errors", headers=me).json()["problems"]
    assert [r["message"] for r in rows] == ["new one", "old one"]
    assert [r["message"] for r in client.get("/api/admin/errors?days=90", headers=me).json()["problems"]] == ["new one"]
    assert client.get("/api/admin/overview", headers=me).json()["open_problems"] == 2
    client.put(f"/api/admin/errors/{rows[1]['id']}", headers=me, json={"fixed": True})
    old = client.get("/api/admin/errors", headers=me).json()["problems"][1]
    assert old["status"] == "fixed" and old["fixed_at"] and client.get("/api/admin/overview", headers=me).json()["open_problems"] == 1
