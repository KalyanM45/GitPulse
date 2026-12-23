"""Test settings, applied before the app (and its config) is imported.

Explicit values win over backend/.env (python-dotenv never overrides variables that
are already set), so tests never pick up real secrets or the real database.
"""

import os

os.environ.update(
    {
        "FIREBASE_PROJECT_ID": "test-project",
        # Most tests aren't about the invite program; test_access.py switches it on.
        "ACCESS_MODE": "open",
        "ADMIN_EMAILS": "admin@example.com",
        "TOKEN_ENCRYPTION_KEY": "test-encryption-key",
        "GITHUB_USERNAME": "legacyuser",
        "MONGODB_URI": "mongodb://localhost:1/never-used",
    }
)


import pytest  # noqa: E402


@pytest.fixture(autouse=True)
def _github_recheck_refuses(monkeypatch):
    """Tests never call GitHub. When a 401 makes the app re-check a token, GitHub
    "refuses" it by default; tests about one-off 401s override this."""
    from app.services import github_service

    monkeypatch.setattr(github_service, "token_rejected", lambda token: True)


@pytest.fixture(autouse=True)
def _github_username_unchanged(monkeypatch):
    """Every sync first asks GitHub for the account's current username. By default
    it hasn't changed; tests about renames override this."""
    from app import github_account

    monkeypatch.setattr(github_account, "refresh_identity", lambda tenant: tenant)


@pytest.fixture(autouse=True)
def _console_already_open(request, monkeypatch):
    """Admin routes need the console's own sign-in. Tests about what those routes
    do skip that step; tests marked `console_sign_in` are about the step itself."""
    if "console_sign_in" in request.keywords:
        return
    from datetime import datetime, timedelta, timezone

    from app.auth import sessions

    monkeypatch.setattr(sessions, "console_open", lambda sid: datetime.now(timezone.utc) + timedelta(hours=1))


def pytest_configure(config):
    config.addinivalue_line("markers", "console_sign_in: the admin console's sign-in check is on")


# pymongo 4.11+ passes `sort` to the bulk builder for UpdateOne; mongomock's
# builder predates it. Tests never use a sorted bulk update, so drop it.
import mongomock.collection as _mm  # noqa: E402

_add_update = _mm.BulkOperationBuilder.add_update


def _add_update_ignoring_sort(self, *args, sort=None, **kwargs):
    return _add_update(self, *args, **kwargs)


_mm.BulkOperationBuilder.add_update = _add_update_ignoring_sort
