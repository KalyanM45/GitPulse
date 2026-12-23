"""Admins kept on the user row: owners from the setting, the rest added in the console."""

import pytest
from fastapi.testclient import TestClient

from app import access, database
from app.main import app
from tests.test_access import ADMIN, h, setup  # noqa: F401  (setup is the autouse fixture)

BOB = "bob@example.com"


@pytest.fixture
def client():
    return TestClient(app)


def console(client, email):
    head = h(email)
    r = client.post("/api/admin/session", headers=head)
    return head, r


def set_role(client, head, email, role):
    return client.put(f"/api/admin/members/{email}/role", json={"role": role}, headers=head)


def role(email):
    return (database.get_db()["users"].find_one({"email": email}) or {}).get("role")


def test_every_user_row_says_what_they_are(client):
    for e in (ADMIN, BOB):
        client.get("/api/auth/me", headers=h(e))
    assert role(ADMIN) == "owner" and role(BOB) == "member"
    # A row from before roles is filled in at the next request.
    database.get_db()["users"].update_one({"email": BOB}, {"$unset": {"role": ""}})
    client.get("/api/auth/me", headers=h(BOB))
    assert role(BOB) == "member"


def test_an_owner_adds_and_removes_an_admin_at_once(client):
    head, r = console(client, ADMIN)
    assert r.json()["owner"] is True
    bob = h(BOB)
    assert client.get("/api/auth/me", headers=bob).json()["is_admin"] is False
    assert client.post("/api/admin/session", headers=bob).status_code == 403

    assert set_role(client, head, BOB, "admin").json() == {"changed": True}
    assert set_role(client, head, BOB, "admin").json() == {"changed": False}
    assert client.get("/api/auth/me", headers=bob).json()["is_admin"] is True
    assert client.post("/api/admin/session", headers=bob).json()["owner"] is False
    row = next(m for m in client.get("/api/admin/members", headers=bob).json() if m["email"] == BOB)
    assert (row["role"], row["owner"], row["plan"]) == ("admin", False, "pro_max")

    # Out of the console from the very next request, though it was open.
    assert set_role(client, head, BOB, "member").json() == {"changed": True}
    assert client.get("/api/admin/members", headers=bob).status_code == 403
    assert client.get("/api/auth/me", headers=bob).json()["is_admin"] is False
    done = [a["action"] for a in client.get("/api/admin/activity", headers=head).json()["items"]]
    assert done.count("admin_added") == 1 and done.count("admin_removed") == 1


def test_only_owners_choose_admins_and_owners_stay(client):
    head, _ = console(client, ADMIN)
    set_role(client, head, BOB, "admin")
    bob, _ = console(client, BOB)
    assert set_role(client, bob, "eve@example.com", "admin").json()["detail"]["code"] == "not_owner"
    assert set_role(client, head, ADMIN, "member").json()["detail"]["code"] == "owner"
    assert set_role(client, h("eve@example.com"), "eve@example.com", "admin").status_code == 403
    assert set_role(client, head, "not-an-email", "admin").status_code == 422
    assert not access.is_admin("eve@example.com")


def test_an_admin_added_before_signing_up(client, monkeypatch):
    monkeypatch.setattr(access, "ACCESS_MODE", "admins")
    assert client.get("/api/auth/me", headers=h(BOB)).status_code == 403
    head, _ = console(client, ADMIN)
    set_role(client, head, "Bob@Example.com", "admin")
    waiting = next(m for m in client.get("/api/admin/members", headers=head).json() if m["email"] == BOB)
    assert waiting["role"] == "admin" and waiting["signed_up"] is False
    assert client.get("/api/auth/me", headers=h(BOB)).json()["is_admin"] is True
    assert role(BOB) == "admin" and database.get_db()["admin_invites"].count_documents({}) == 0
    set_role(client, head, BOB, "member")
    assert client.get("/api/auth/me", headers=h(BOB)).status_code == 403


def test_a_removed_owner_is_not_left_an_admin(client, monkeypatch):
    client.get("/api/auth/me", headers=h(ADMIN))
    monkeypatch.setattr(access, "ADMIN_EMAILS", {"someone@example.com"})
    assert client.get("/api/auth/me", headers=h(ADMIN)).json()["is_admin"] is False
    assert role(ADMIN) == "member"
