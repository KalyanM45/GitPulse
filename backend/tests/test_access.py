"""Open sign-up: anyone verified gets in; admin-only member tools (plans, passwords)."""

import time

import jwt
import mongomock
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from app import access, database
from app.auth import firebase
from app.main import app

KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
ADMIN = "admin@example.com"


class FakeJwks:
    def get_signing_key_from_jwt(self, token):
        return type("K", (), {"key": KEY.public_key()})()


def h(email: str, uid: str | None = None) -> dict:
    now = int(time.time())
    token = jwt.encode(
        {
            "iss": "https://securetoken.google.com/test-project", "aud": "test-project",
            "auth_time": now - 5, "sub": uid or f"uid-{email}", "iat": now - 5, "exp": now + 3600,
            "email": email, "email_verified": True,
        },
        KEY, algorithm="RS256", headers={"kid": "t"},
    )
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(autouse=True)
def setup(monkeypatch):
    monkeypatch.setattr(firebase, "_jwks", FakeJwks())
    monkeypatch.setattr(access, "ACCESS_MODE", "open")
    monkeypatch.setattr(access, "ADMIN_EMAILS", {ADMIN})
    database._client = mongomock.MongoClient()
    yield
    database._client = None


@pytest.fixture
def client():
    return TestClient(app)


def test_anyone_with_a_verified_email_gets_in(client):
    guest = "guest@example.com"
    me = client.get("/api/auth/me", headers=h(guest))
    assert me.status_code == 200 and me.json()["is_admin"] is False
    assert client.get("/api/access/status", headers=h(guest)).json() == {
        "email": guest, "has_access": True, "mode": "open",
    }


def test_admin_always_has_access_and_flag(client):
    me = client.get("/api/auth/me", headers=h(ADMIN))
    assert me.status_code == 200 and me.json()["is_admin"] is True


def test_request_and_invite_endpoints_are_gone(client):
    for method, path in [("post", "/api/access/request"), ("get", "/api/admin/requests"),
                         ("post", "/api/admin/requests/0/approve"), ("post", "/api/admin/invites"),
                         ("delete", "/api/admin/invites/x@y.com")]:
        r = getattr(client, method)(path, headers=h(ADMIN), **({"json": {}} if method == "post" else {}))
        assert r.status_code in (404, 405), path


def test_admin_routes_are_admin_only(client):
    for method, path in [("get", "/api/admin/members"), ("put", "/api/admin/members/x@y.com/plan")]:
        r = getattr(client, method)(path, headers=h("friend@example.com"), **({"json": {"plan": "pro"}} if method == "put" else {}))
        assert r.status_code == 403, path
    assert client.get("/api/admin/members").status_code == 401


def test_members_lists_everyone_who_signed_up(client):
    for e in ("a@example.com", "b@example.com"):
        client.get("/api/auth/me", headers=h(e))
    rows = client.get("/api/admin/members", headers=h(ADMIN)).json()
    assert [r["email"] for r in rows][0] == ADMIN  # admins first
    assert {r["email"] for r in rows} == {ADMIN, "a@example.com", "b@example.com"}
    assert {r["role"] for r in rows if r["email"] != ADMIN} == {"member"}
    assert all("request" not in r and "invited_at" not in r for r in rows)


def test_people_let_in_before_open_sign_up_are_members(client):
    db = database.get_db()
    db["invites"].insert_one({"_id": "Invited@Example.com"})
    db["access_requests"].insert_many([
        {"email": "asked@example.com", "name": "Asker", "status": "pending"},
        {"email": "ok@example.com", "status": "approved"},
        {"email": "no@example.com", "status": "rejected"},
    ])
    rows = {r["email"]: r for r in client.get("/api/admin/members", headers=h(ADMIN)).json()}
    assert {"invited@example.com", "asked@example.com", "ok@example.com"} <= set(rows)
    assert "no@example.com" not in rows
    asked = rows["asked@example.com"]
    assert asked["plan"] == "free" and not asked["signed_up"] and asked["name"] == "Asker"

    # Their first sign-in is an ordinary one: a Free account, no duplicate row.
    me = client.get("/api/auth/me", headers=h("asked@example.com"))
    assert me.status_code == 200
    rows = client.get("/api/admin/members", headers=h(ADMIN)).json()
    assert [r["email"] for r in rows].count("asked@example.com") == 1
    assert next(r for r in rows if r["email"] == "asked@example.com")["signed_up"]


def test_admin_gives_and_takes_back_pro(client, monkeypatch):
    from app import config
    monkeypatch.setattr(config, "BILLING_ENABLED", True)
    pal = "pal@example.com"
    url = f"/api/admin/members/{pal}/plan"

    # Given Pro before signing up: they have it from their first sign-in.
    assert client.put(url, json={"plan": "pro"}, headers=h(ADMIN)).status_code == 200
    members = {m["email"]: m for m in client.get("/api/admin/members", headers=h(ADMIN)).json()}
    assert members[pal]["plan"] == "pro" and members[pal]["granted"] and not members[pal]["signed_up"]
    billing = client.get("/api/billing", headers=h(pal)).json()
    assert billing["plan"] == "pro" and billing["granted"] is True
    members = {m["email"]: m for m in client.get("/api/admin/members", headers=h(ADMIN)).json()}
    assert members[pal]["plan"] == "pro" and members[pal]["granted"] and not members[pal]["paid"]

    assert client.put(url, json={"plan": "free"}, headers=h(ADMIN)).status_code == 200
    assert client.get("/api/billing", headers=h(pal)).json()["plan"] == "free"

    # Only admins may do it, admins can't be made Free, and the email must be one.
    assert client.put(url, json={"plan": "pro"}, headers=h(pal)).status_code == 403
    assert client.put(f"/api/admin/members/{ADMIN}/plan", json={"plan": "free"}, headers=h(ADMIN)).status_code == 400
    assert client.put(url, json={"plan": "gold"}, headers=h(ADMIN)).status_code == 422
    assert client.put("/api/admin/members/not-an-email/plan", json={"plan": "pro"},
                      headers=h(ADMIN)).status_code == 422


# ── Admins setting a member's password ────────────────────────────────────────

def test_admin_sets_a_members_password(client, monkeypatch):
    from app.auth import firebase_admin
    member = "member@example.com"
    client.get("/api/auth/me", headers=h(member, "uid-member"))  # signs up
    client.get("/api/auth/me", headers=h(ADMIN))

    url = f"/api/admin/members/{member}/password"
    # Not switched on: says so, and the member list doesn't offer it.
    monkeypatch.setattr(firebase_admin, "_load_key", lambda: None)
    assert client.put(url, json={"password": "n3w-Passw0rd"}, headers=h(ADMIN)).status_code == 503
    rows = {m["email"]: m for m in client.get("/api/admin/members", headers=h(ADMIN)).json()}
    assert rows[member]["can_set_password"] is False

    calls = []
    monkeypatch.setattr(firebase_admin, "_load_key", lambda: {"client_email": "x", "private_key": "k"})
    monkeypatch.setattr(firebase_admin, "set_password", lambda uid, pw: calls.append((uid, pw)))
    rows = {m["email"]: m for m in client.get("/api/admin/members", headers=h(ADMIN)).json()}
    assert rows[member]["can_set_password"] is True

    # Only admins, only signed-up members, and not too short.
    assert client.put(url, json={"password": "n3w-Passw0rd"}, headers=h(member, "uid-member")).status_code == 403
    assert client.put(url, json={"password": "short"}, headers=h(ADMIN)).status_code == 422
    assert client.put("/api/admin/members/nobody@example.com/password", json={"password": "n3w-Passw0rd"},
                      headers=h(ADMIN)).status_code == 404
    r = client.put(url.replace(member, member.upper()), json={"password": "n3w-Passw0rd"}, headers=h(ADMIN))
    assert r.status_code == 200 and calls == [("uid-member", "n3w-Passw0rd")]


def test_firebase_password_update_request(monkeypatch):
    """The call to Firebase: signed with the service account, errors explained."""
    from app.auth import firebase_admin
    from cryptography.hazmat.primitives import serialization
    pem = KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                            serialization.NoEncryption()).decode()
    monkeypatch.setattr(firebase_admin, "_load_key", lambda: {"client_email": "sa@p.iam", "private_key": pem})
    monkeypatch.setattr(firebase_admin, "_token", None)
    monkeypatch.setattr(firebase_admin.config, "FIREBASE_PROJECT_ID", "proj")
    sent = []

    class R:
        def __init__(self, status, body):
            self.status_code, self._body, self.headers = status, body, {"content-type": "application/json"}
            self.text = str(body)

        def json(self):
            return self._body

    def fake_post(url, data=None, json=None, headers=None, timeout=None):
        sent.append((url, data, json, headers))
        if "oauth2" in url:
            claims = jwt.decode(data["assertion"], KEY.public_key(), algorithms=["RS256"],
                                audience=firebase_admin._TOKEN_URL)
            assert claims["iss"] == "sa@p.iam"
            return R(200, {"access_token": "tok", "expires_in": 3600})
        return R(400, {"error": {"message": "WEAK_PASSWORD : too short"}}) if json["password"] == "weak-one" \
            else R(200, {})

    monkeypatch.setattr(firebase_admin.requests, "post", fake_post)
    firebase_admin.set_password("uid1", "Good-Passw0rd")
    url, _, body, headers = sent[-1]
    assert url.endswith("/projects/proj/accounts:update")
    assert body == {"localId": "uid1", "password": "Good-Passw0rd"} and headers["Authorization"] == "Bearer tok"
    with pytest.raises(firebase_admin.AdminError) as e:
        firebase_admin.set_password("uid1", "weak-one")
    assert e.value.code == "weak_password"
    assert sum("oauth2" in s[0] for s in sent) == 1  # token reused
