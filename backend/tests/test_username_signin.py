"""Signing in with a GitHub username, and skipping the add-a-password step."""

from test_tenancy import client, h, make_connected_user, setup  # noqa: F401 (fixtures)

from app import access, database
from app.auth import firebase_admin


def _passwords(monkeypatch, known: dict):
    monkeypatch.setattr(firebase_admin, "check_password", lambda email, pw: known.get(email) == pw)


def test_username_and_password_give_the_email(client, monkeypatch):
    make_connected_user("uid-a", "a@x.com", 1, "Octo")
    _passwords(monkeypatch, {"a@x.com": "right-pass"})
    r = client.post("/api/auth/username", json={"login": "@octo", "password": "right-pass"})
    assert r.status_code == 200 and r.json() == {"email": "a@x.com"}


def test_wrong_password_or_unknown_user_reveal_nothing(client, monkeypatch):
    make_connected_user("uid-a", "a@x.com", 1, "Octo")
    _passwords(monkeypatch, {"a@x.com": "right-pass"})
    wrong = client.post("/api/auth/username", json={"login": "octo", "password": "nope"})
    unknown = client.post("/api/auth/username", json={"login": "ghost", "password": "nope"})
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json() and "a@x.com" not in wrong.text
    # A regex in the username is taken literally.
    assert client.post("/api/auth/username", json={"login": "oc.*", "password": "right-pass"}).status_code == 401


def test_username_guesses_are_limited(client, monkeypatch):
    make_connected_user("uid-a", "a@x.com", 1, "Octo")
    _passwords(monkeypatch, {"a@x.com": "right-pass"})
    for _ in range(10):
        client.post("/api/auth/username", json={"login": "octo", "password": "nope"})
    r = client.post("/api/auth/username", json={"login": "octo", "password": "right-pass"})
    assert r.status_code == 429


def test_skip_password_is_remembered(client):
    make_connected_user("uid-a", "a@x.com", 1, "Octo")
    assert client.get("/api/auth/me", headers=h("uid-a", "a@x.com")).json()["password_skipped"] is False
    assert client.post("/api/auth/password/skip", headers=h("uid-a", "a@x.com")).status_code == 200
    assert client.get("/api/auth/me", headers=h("uid-a", "a@x.com")).json()["password_skipped"] is True
    assert database.get_db()["users"].find_one({"email": "a@x.com"})["password_skipped_at"]


def test_one_visitor_guessing_many_usernames_is_limited(client, monkeypatch):
    make_connected_user("uid-a", "a@x.com", 1, "Octo")
    _passwords(monkeypatch, {"a@x.com": "right-pass"})
    now = access._now()  # guesses are counted per 15 minutes of the clock: don't cross into the next
    monkeypatch.setattr(access, "_now", lambda: now)
    for i in range(20):
        client.post("/api/auth/username", json={"login": f"user{i}", "password": "nope"})
    r = client.post("/api/auth/username", json={"login": "octo", "password": "right-pass"})
    assert r.status_code == 429


def test_overall_cap_holds_across_visitors(client, monkeypatch):
    from app.routes import auth as auth_routes

    make_connected_user("uid-a", "a@x.com", 1, "Octo")
    _passwords(monkeypatch, {"a@x.com": "right-pass"})
    monkeypatch.setattr(auth_routes, "_IN_ALL", 5)
    for i in range(5):
        client.post("/api/auth/username", json={"login": f"user{i}", "password": "nope"},
                    headers={"X-Forwarded-For": f"10.0.0.{i}"})
    r = client.post("/api/auth/username", json={"login": "octo", "password": "right-pass"},
                    headers={"X-Forwarded-For": "10.0.1.1"})
    assert r.status_code == 429
