"""ACCESS_MODE=admins (the dev environment): only admins get in."""

import mongomock
import pytest

from app import access, database


@pytest.fixture(autouse=True)
def admins_only(monkeypatch):
    monkeypatch.setattr(access, "ACCESS_MODE", "admins")
    monkeypatch.setattr(access, "ADMIN_EMAILS", {"admin@example.com"})
    database._client = mongomock.MongoClient()
    yield
    database._client = None


def test_only_admins_get_in():
    assert access.has_access("admin@example.com")
    assert access.has_access("ADMIN@example.com")
    assert not access.has_access("member@example.com")


def test_everyone_gets_in_when_open(monkeypatch):
    monkeypatch.setattr(access, "ACCESS_MODE", "open")
    assert access.has_access("member@example.com")
