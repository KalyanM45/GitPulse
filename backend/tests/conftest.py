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


# pymongo 4.11+ passes `sort` to the bulk builder for UpdateOne; mongomock's
# builder predates it. Tests never use a sorted bulk update, so drop it.
import mongomock.collection as _mm  # noqa: E402

_add_update = _mm.BulkOperationBuilder.add_update


def _add_update_ignoring_sort(self, *args, sort=None, **kwargs):
    return _add_update(self, *args, **kwargs)


_mm.BulkOperationBuilder.add_update = _add_update_ignoring_sort
