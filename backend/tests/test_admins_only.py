"""ACCESS_MODE=admins (the dev environment): only admins get in, no requests or invites."""

import mongomock
import pytest

from app import access, database


@pytest.fixture(autouse=True)
def admins_only(monkeypatch):
    monkeypatch.setattr(access, "ACCESS_MODE", "admins")
    monkeypatch.setattr(access, "ADMIN_EMAILS", {"admin@example.com"})
    monkeypatch.setattr(access, "ALLOWED_EMAILS", {"listed@example.com"})
    database._client = mongomock.MongoClient()
    yield
    database._client = None


def test_only_admins_get_in():
    database.get_db()["invites"].insert_one({"_id": "invited@example.com"})
    assert access.has_access("admin@example.com")
    assert access.has_access("ADMIN@example.com")
    # Invited or listed people are members of prod, not of dev.
    assert not access.has_access("invited@example.com")
    assert not access.has_access("listed@example.com")


def test_requests_and_invites_are_refused():
    with pytest.raises(access.AccessError) as e:
        access.submit_request("someone@example.com", "", "", "", "1.2.3.4")
    assert e.value.code == "admins_only"
    with pytest.raises(access.AccessError):
        access.invite("someone@example.com", "admin@example.com")
    assert database.get_db()["invites"].count_documents({}) == 0
    assert database.get_db()["access_requests"].count_documents({}) == 0
