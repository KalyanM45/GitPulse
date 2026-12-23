"""'Continue with GitHub': one GitHub sign-in creates the account and connects it.

Firebase and GitHub are never called: tokens are signed here, and fetch_viewer,
fetch_verified_emails and the Firebase admin call are stubbed.
"""

import time

import jwt
import pytest

from app import database
from app.auth import crypto, firebase_admin
from app.routes import auth as auth_routes

from test_tenancy import KEY, client, make_connected_user, setup, stub_viewer  # noqa: F401


def gh_token(uid: str, email: str | None, verified: bool = False, gh_ids=("42",)) -> dict:
    now = int(time.time())
    claims = {
        "iss": "https://securetoken.google.com/test-project", "aud": "test-project",
        "auth_time": now - 5, "sub": uid, "iat": now - 5, "exp": now + 3600,
        "email_verified": verified,
        "firebase": {"identities": {"github.com": list(gh_ids)}, "sign_in_provider": "github.com"},
    }
    if email is not None:
        claims["email"] = email
    tok = jwt.encode(claims, KEY, algorithm="RS256", headers={"kid": "t"})
    return {"Authorization": f"Bearer {tok}"}


@pytest.fixture
def verify_calls(monkeypatch):
    calls = []
    monkeypatch.setattr(firebase_admin, "mark_email_verified",
                        lambda uid, email, set_email=False: calls.append((uid, email, set_email)))
    return calls


def stub_emails(monkeypatch, emails):
    monkeypatch.setattr(auth_routes, "fetch_verified_emails", lambda token: list(emails))


def _sign_in(client, headers, token="gho_signin_token_123"):
    return client.post("/api/auth/github", json={"access_token": token}, headers=headers)


def test_github_sign_in_verifies_email_connects_and_syncs(client, monkeypatch, setup, verify_calls):
    stub_viewer(monkeypatch)
    stub_emails(monkeypatch, ["new@x.com"])
    r = _sign_in(client, gh_token("uid-n", "New@x.com"))
    assert r.status_code == 200, r.text
    assert r.json()["github"]["connected"] and r.json()["github"]["login"] == "alice"
    assert verify_calls == [("uid-n", "new@x.com", False)]
    user = database.get_db()["users"].find_one({"firebase_uid": "uid-n"})
    assert user["email"] == "new@x.com"
    assert crypto.decrypt(user["github"]["token_enc"]) == "gho_signin_token_123"
    assert user["github_link"]["id"] == 42  # linked without a separate confirmation
    assert len(setup) == 1


def test_private_github_email_is_taken_from_github(client, monkeypatch, setup, verify_calls):
    stub_viewer(monkeypatch)
    stub_emails(monkeypatch, ["primary@x.com", "other@x.com"])
    r = _sign_in(client, gh_token("uid-n", None))
    assert r.status_code == 200, r.text
    assert verify_calls == [("uid-n", "primary@x.com", True)]
    assert r.json()["email"] == "primary@x.com"


def test_email_github_has_not_verified_is_refused(client, monkeypatch, setup, verify_calls):
    stub_viewer(monkeypatch)
    stub_emails(monkeypatch, ["someone-else@x.com"])
    r = _sign_in(client, gh_token("uid-n", "new@x.com"))
    assert r.status_code == 403 and r.json()["detail"]["code"] == "github_email_unverified"
    assert verify_calls == [] and not setup
    assert database.get_db()["users"].find_one({"firebase_uid": "uid-n"}) is None


def test_token_of_another_github_account_is_refused(client, monkeypatch, setup, verify_calls):
    stub_viewer(monkeypatch, gh_id=99, login="mallory")
    stub_emails(monkeypatch, ["new@x.com"])
    r = _sign_in(client, gh_token("uid-n", "new@x.com", gh_ids=("42",)))
    assert r.status_code == 403 and r.json()["detail"]["code"] == "github_identity_mismatch"
    assert verify_calls == [] and not setup


def test_existing_user_signing_in_with_github_gets_a_fresh_token(client, monkeypatch, setup, verify_calls):
    make_connected_user("uid-a", "a@x.com", 42, "alice")
    stub_viewer(monkeypatch)
    r = _sign_in(client, gh_token("uid-a", "a@x.com", verified=True), token="gho_fresh_token_456")
    assert r.status_code == 200, r.text
    assert verify_calls == []  # already verified: Firebase isn't touched
    user = database.get_db()["users"].find_one({"firebase_uid": "uid-a"})
    assert crypto.decrypt(user["github"]["token_enc"]) == "gho_fresh_token_456"


def test_linked_account_cannot_switch_github_by_signing_in(client, monkeypatch, setup, verify_calls):
    make_connected_user("uid-a", "a@x.com", 7, "bob")
    stub_viewer(monkeypatch)  # signs in as alice (42)
    r = _sign_in(client, gh_token("uid-a", "a@x.com", verified=True))
    assert r.status_code == 409 and r.json()["detail"]["code"] == "github_account_locked"


def test_github_sign_in_without_admin_key_says_unavailable(client, monkeypatch, setup):
    stub_viewer(monkeypatch)
    stub_emails(monkeypatch, ["new@x.com"])
    monkeypatch.setattr(firebase_admin, "_load_key", lambda: None)
    r = _sign_in(client, gh_token("uid-n", "new@x.com"))
    assert r.status_code == 503 and r.json()["detail"]["code"] == "github_signin_unavailable"


def test_needs_a_session(client):
    r = client.post("/api/auth/github", json={"access_token": "gho_signin_token_123"})
    assert r.status_code == 401


def test_adding_a_password_keeps_the_email_verified(client, setup, verify_calls):
    """Firebase forgets it when a password is added to an account made with GitHub."""
    def restore(uid, email, verified=False):
        return client.post("/api/auth/email/restore", headers=gh_token(uid, email, verified=verified)).json()

    make_connected_user("uid-a", "a@x.com", 42, "alice")
    assert restore("uid-a", "A@x.com") == {"verified": True}
    assert verify_calls == [("uid-a", "a@x.com", False)]
    # Never verified here: a new sign-up, someone else's address, a changed one, none.
    assert restore("uid-new", "new@x.com") == {"verified": False}
    assert restore("uid-new", "a@x.com") == {"verified": False}
    assert restore("uid-a", "victim@x.com") == {"verified": False}
    assert restore("uid-a", None) == {"verified": False}
    assert len(verify_calls) == 1
    assert client.post("/api/auth/email/restore").status_code == 401
