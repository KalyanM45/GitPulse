"""Sign-in sessions: signing out, admins ending sessions, and the admin overview."""

import time

import jwt
import mongomock
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from app import access, database
from app.auth import firebase, firebase_admin
from app.main import app

KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
ADMIN = "admin@example.com"
MEMBER = "member@example.com"


class FakeJwks:
    def get_signing_key_from_jwt(self, token):
        return type("K", (), {"key": KEY.public_key()})()


def token(email: str, signed_in: int, refreshed: int | None = None) -> dict:
    """A token from the sign-in at `signed_in`, issued (refreshed) at `refreshed`."""
    iat = refreshed or signed_in
    t = jwt.encode(
        {
            "iss": "https://securetoken.google.com/test-project", "aud": "test-project",
            "auth_time": signed_in, "sub": f"uid-{email}", "iat": iat, "exp": iat + 3600,
            "email": email, "email_verified": True,
        },
        KEY, algorithm="RS256", headers={"kid": "t"},
    )
    return {"Authorization": f"Bearer {t}", "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"}


@pytest.fixture(autouse=True)
def setup(monkeypatch):
    monkeypatch.setattr(firebase, "_jwks", FakeJwks())
    monkeypatch.setattr(access, "ACCESS_MODE", "invite")
    monkeypatch.setattr(access, "ADMIN_EMAILS", {ADMIN})
    monkeypatch.setattr(access, "ALLOWED_EMAILS", {ADMIN, MEMBER})
    revoked = []
    monkeypatch.setattr(firebase_admin, "revoke_refresh_tokens", lambda uid: revoked.append(uid) or True)
    database._client = mongomock.MongoClient()
    yield revoked
    database._client = None


@pytest.fixture
def client():
    return TestClient(app)


NOW = int(time.time())


def test_signing_out_stops_that_sign_ins_tokens_only(client):
    laptop, phone = token(MEMBER, NOW - 600), token(MEMBER, NOW - 300)
    assert client.get("/api/auth/me", headers=laptop).status_code == 200
    assert client.get("/api/auth/me", headers=phone).status_code == 200

    assert client.post("/api/auth/signout", headers=laptop).status_code == 200
    # A copy of the laptop's token, or one refreshed from the same sign-in, is refused.
    r = client.get("/api/auth/me", headers=laptop)
    assert r.status_code == 401 and r.json()["detail"]["code"] == "session_ended"
    assert client.get("/api/auth/me", headers=token(MEMBER, NOW - 600, refreshed=NOW - 10)).status_code == 401
    # The phone is a different sign-in and carries on.
    assert client.get("/api/auth/me", headers=phone).status_code == 200
    # Signing in again starts a new session.
    assert client.get("/api/auth/me", headers=token(MEMBER, NOW - 5)).status_code == 200


def test_admin_sees_and_ends_one_session(client):
    me = token(ADMIN, NOW - 100)
    member = token(MEMBER, NOW - 200)
    client.get("/api/auth/me", headers=member)

    rows = client.get("/api/admin/sessions", headers=me).json()
    assert {r["email"] for r in rows} == {ADMIN, MEMBER}
    mine = next(r for r in rows if r["email"] == ADMIN)
    theirs = next(r for r in rows if r["email"] == MEMBER)
    assert mine["current"] and not theirs["current"]
    assert theirs["browser"] == "Chrome" and theirs["os"] == "Windows" and theirs["active"]

    assert client.post(f"/api/admin/sessions/{theirs['id']}/end", headers=me).status_code == 200
    assert client.get("/api/auth/me", headers=member).status_code == 401
    assert client.post(f"/api/admin/sessions/{theirs['id']}/end", headers=me).status_code == 404
    ended = client.get("/api/admin/sessions?status=ended", headers=me).json()
    assert [r["ended_by"] for r in ended] == [f"admin:{ADMIN}"]


def test_sign_out_everywhere_includes_unseen_sign_ins(client, setup):
    client.get("/api/auth/me", headers=token(MEMBER, NOW - 500))
    r = client.post(f"/api/admin/members/{MEMBER}/sign-out", headers=token(ADMIN, NOW - 100))
    assert r.status_code == 200 and r.json()["ended"] == 1
    assert setup == [f"uid-{MEMBER}"]  # Firebase told to stop refreshing them too
    # A sign-in from before the cutoff the server had never seen is refused as well.
    assert client.get("/api/auth/me", headers=token(MEMBER, NOW - 400)).status_code == 401
    # Signing in afresh works.
    assert client.get("/api/auth/me", headers=token(MEMBER, int(time.time()) + 1)).status_code == 200


def test_admin_routes_are_admin_only(client):
    member = token(MEMBER, NOW - 100)
    for method, url in [("get", "/api/admin/overview"), ("get", "/api/admin/sessions"),
                        ("post", "/api/admin/sessions/x:1/end"), ("post", f"/api/admin/members/{ADMIN}/sign-out")]:
        assert getattr(client, method)(url, headers=member).status_code == 403


def test_overview_counts(client):
    client.get("/api/auth/me", headers=token(MEMBER, NOW - 200))
    database.get_db()["access_requests"].insert_one({"email": "x@y.com", "status": "pending"})
    o = client.get("/api/admin/overview", headers=token(ADMIN, NOW - 100)).json()
    assert o["people"]["members"] == 2 and o["people"]["signed_up"] == 2
    assert o["people"]["pending_requests"] == 1
    assert o["activity"]["active_now"] == 2
    assert len(o["daily"]) == 30 and o["daily"][-1]["sign_ins"] == 2
    assert o["browsers"] == [{"name": "Chrome", "count": 2}]
