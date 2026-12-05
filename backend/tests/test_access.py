"""Invite-only program: requests, approval, admin-only routes, revocation."""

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
    monkeypatch.setattr(access, "ACCESS_MODE", "invite")
    monkeypatch.setattr(access, "ADMIN_EMAILS", {ADMIN})
    database._client = mongomock.MongoClient()
    database.get_db()["access_requests"].create_index("email", unique=True)
    yield
    database._client = None


@pytest.fixture
def client():
    return TestClient(app)


def test_full_invite_flow(client):
    guest = "guest@example.com"
    # Not invited: blocked, but can see their (empty) request status.
    assert client.get("/api/auth/me", headers=h(guest)).status_code == 403
    assert client.get("/api/access/status", headers=h(guest)).json() == {
        "email": guest, "has_access": False, "request": None, "mode": "invite",
    }

    # Request access: signed in, for their own email.
    r = client.post("/api/access/request", json={"name": "Guest", "github": "@octocat", "note": "hi"}, headers=h(guest))
    assert r.status_code == 200
    assert client.get("/api/access/status", headers=h(guest)).json()["request"] == "pending"

    # Admin sees it and approves.
    reqs = client.get("/api/admin/requests?status=pending", headers=h(ADMIN)).json()
    assert [x["email"] for x in reqs] == [guest] and reqs[0]["github"] == "octocat"
    assert client.post(f"/api/admin/requests/{reqs[0]['id']}/approve", headers=h(ADMIN)).status_code == 200

    # Guest is in immediately.
    me = client.get("/api/auth/me", headers=h(guest))
    assert me.status_code == 200 and me.json()["is_admin"] is False
    members = {m["email"]: m for m in client.get("/api/admin/members", headers=h(ADMIN)).json()}
    assert members[guest]["role"] == "invited" and members[guest]["signed_up"] is True

    # Revoked: out again on the next request.
    assert client.delete(f"/api/admin/invites/{guest}", headers=h(ADMIN)).status_code == 200
    assert client.get("/api/auth/me", headers=h(guest)).status_code == 403


def test_admin_always_has_access_and_flag(client):
    me = client.get("/api/auth/me", headers=h(ADMIN))
    assert me.status_code == 200 and me.json()["is_admin"] is True


def test_admin_routes_are_admin_only(client):
    client.post("/api/admin/invites", json={"email": "friend@example.com"}, headers=h(ADMIN))
    # An invited non-admin still can't reach admin routes.
    for method, path in [("get", "/api/admin/requests"), ("get", "/api/admin/members"),
                         ("post", "/api/admin/invites")]:
        r = getattr(client, method)(path, headers=h("friend@example.com"), **({"json": {"email": "x@y.com"}} if method == "post" else {}))
        assert r.status_code == 403, path
    # And nobody without a token.
    assert client.get("/api/admin/requests").status_code == 401


def test_direct_invite_settles_pending_request(client):
    client.post("/api/access/request", json={}, headers=h("pal@example.com"))
    client.post("/api/admin/invites", json={"email": "Pal@Example.com"}, headers=h(ADMIN))
    assert client.get("/api/admin/requests?status=pending", headers=h(ADMIN)).json() == []
    assert client.get("/api/auth/me", headers=h("pal@example.com")).status_code == 200


def test_reject(client):
    client.post("/api/access/request", json={}, headers=h("no@example.com"))
    rid = client.get("/api/admin/requests", headers=h(ADMIN)).json()[0]["id"]
    client.post(f"/api/admin/requests/{rid}/reject", headers=h(ADMIN))
    assert client.get("/api/auth/me", headers=h("no@example.com")).status_code == 403
    assert client.get("/api/access/status", headers=h("no@example.com")).json()["request"] == "rejected"


def test_request_does_not_reveal_membership(client):
    client.post("/api/admin/invites", json={"email": "member@example.com"}, headers=h(ADMIN))
    a = client.post("/api/access/request", json={}, headers=h("member@example.com")).json()
    b = client.post("/api/access/request", json={}, headers=h("stranger@example.com")).json()
    assert a == b


def test_request_needs_sign_in_and_uses_the_account_email(client):
    assert client.post("/api/access/request", json={"note": "hello there"}).status_code == 401
    # An email in the body is ignored: the request is for the signed-in account.
    client.post("/api/access/request", json={"email": "victim@x.com", "note": "hello there"}, headers=h("me@x.com"))
    emails = [r["email"] for r in client.get("/api/admin/requests", headers=h(ADMIN)).json()]
    assert emails == ["me@x.com"]


def test_request_validation_and_rate_limit(client):
    assert client.post("/api/access/request", json={"github": "bad name!"}, headers=h("a@b.com")).status_code == 422
    codes = [client.post("/api/access/request", json={}, headers=h(f"u{i}@x.com")).status_code for i in range(7)]
    assert codes[:5] == [200] * 5 and codes[-1] == 429


def test_admin_cannot_be_revoked(client):
    r = client.delete(f"/api/admin/invites/{ADMIN}", headers=h(ADMIN))
    assert r.status_code == 400


def test_new_request_emails_the_owner_once(client, monkeypatch):
    from app import notify
    sent = []
    monkeypatch.setattr(notify, "access_request_received", lambda email, note: sent.append((email, note)))
    client.post("/api/access/request", json={"note": "Love the traffic history"}, headers=h("Fan@Example.com"))
    client.post("/api/access/request", json={"note": "edited note"}, headers=h("fan@example.com"))  # still pending
    assert sent == [("fan@example.com", "Love the traffic history")]
    # Already-invited people don't trigger an email (and get the same response).
    client.post("/api/admin/invites", json={"email": "member@example.com"}, headers=h(ADMIN))
    client.post("/api/access/request", json={"note": "x"}, headers=h("member@example.com"))
    assert len(sent) == 1


def test_admin_gives_and_takes_back_pro(client, monkeypatch):
    from app import config
    monkeypatch.setattr(config, "BILLING_ENABLED", True)
    pal = "pal@example.com"
    client.post("/api/admin/invites", json={"email": pal}, headers=h(ADMIN))
    url = f"/api/admin/members/{pal}/plan"

    # Strangers can't be given a plan.
    assert client.put("/api/admin/members/nobody@example.com/plan", json={"plan": "pro"},
                      headers=h(ADMIN)).status_code == 404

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

    # Only admins may do it, and admins can't be made Free.
    assert client.put(url, json={"plan": "pro"}, headers=h(pal)).status_code == 403
    assert client.put(f"/api/admin/members/{ADMIN}/plan", json={"plan": "free"}, headers=h(ADMIN)).status_code == 400
    assert client.put(url, json={"plan": "gold"}, headers=h(ADMIN)).status_code == 422


def test_removing_a_member_takes_back_their_pro(client, monkeypatch):
    from app import config
    monkeypatch.setattr(config, "BILLING_ENABLED", True)
    pal = "pal@example.com"
    client.post("/api/admin/invites", json={"email": pal}, headers=h(ADMIN))
    client.put(f"/api/admin/members/{pal}/plan", json={"plan": "pro"}, headers=h(ADMIN))
    assert client.delete(f"/api/admin/invites/{pal}", headers=h(ADMIN)).status_code in (200, 204)
    client.post("/api/admin/invites", json={"email": pal}, headers=h(ADMIN))
    assert client.get("/api/billing", headers=h(pal)).json()["plan"] == "free"


# ── Admins setting a member's password ────────────────────────────────────────

def test_admin_sets_a_members_password(client, monkeypatch):
    from app.auth import firebase_admin
    member = "member@example.com"
    access.invite(member, ADMIN)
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
