"""The GitHub client: pagination, rate-limit retries, and how much of the
contribution history a sync fetches again."""

from datetime import datetime, timedelta, timezone

import mongomock
import pytest
from bson import ObjectId

from app import database, tenant
from app.services import contributions_service, github_service


class Resp:
    def __init__(self, status=200, body=None, headers=None):
        self.status_code, self._body, self.headers = status, body, headers or {}
        self.content = b"x" if body is not None else b""
        self.ok = status < 400

    def json(self):
        return self._body

    def raise_for_status(self):
        if not self.ok:
            raise RuntimeError(self.status_code)


@pytest.fixture
def me():
    t = tenant.Tenant(user_id=ObjectId(), github_id=1, github_login="alice", github_token="tok")
    with tenant.use(t):
        yield t


def test_paginate_stops_at_a_short_page(monkeypatch, me):
    calls = []

    def fake(method, url, **kw):
        calls.append(kw["params"]["page"])
        return Resp(body=[{"i": n} for n in range(100 if kw["params"]["page"] == 1 else 7)])
    monkeypatch.setattr(github_service._session, "request", fake)
    assert len(github_service._paginate("https://api.github.com/x")) == 107
    assert calls == [1, 2]  # no third request for an empty page


def test_short_rate_limits_are_waited_out(monkeypatch, me):
    replies = [Resp(429, {}, {"Retry-After": "2"}), Resp(200, {"login": "alice"})]
    waits = []
    monkeypatch.setattr(github_service._session, "request", lambda *a, **k: replies.pop(0))
    monkeypatch.setattr(github_service.time, "sleep", waits.append)
    assert github_service.fetch_my_profile()["login"] == "alice"
    assert waits == [2.0]


def test_real_403s_and_long_limits_are_not_retried(monkeypatch):
    assert github_service._rate_limit_wait(Resp(403, {})) is None  # no permission
    assert github_service._rate_limit_wait(Resp(404, {})) is None
    assert github_service._rate_limit_wait(Resp(403, {}, {"Retry-After": "3600"})) is None  # too long
    assert github_service._rate_limit_wait(Resp(403, {}, {"X-RateLimit-Remaining": "0"})) is None


def test_contributions_refresh_only_recent_years_until_a_week_passes(monkeypatch, me):
    database._client = mongomock.MongoClient()
    try:
        year = datetime.now(timezone.utc).year
        fetched = []

        def fake(username, y):
            fetched.append(y)
            if y == year - 3:
                raise RuntimeError("GitHub hiccup")
            return {"total_contributions": 10, "total_commits": 1, "total_issues": 0,
                    "total_prs": 0, "total_reviews": 0, "weeks": []}
        monkeypatch.setattr(contributions_service, "fetch_user_created_year", lambda: year - 4)
        monkeypatch.setattr(contributions_service, "fetch_contributions_graphql", fake)
        monkeypatch.setattr(contributions_service, "fetch_contributions_by_repository", lambda u: [])

        first = contributions_service.sync_contributions()
        assert sorted(fetched) == list(range(year - 4, year + 1))
        assert first["years_synced"] == 4 and first["total_all_time"] == 40

        fetched.clear()
        contributions_service.sync_contributions()
        # This year and last, plus the year that failed (still missing).
        assert sorted(fetched) == [year - 3, year - 1, year]

        col = tenant.tenant_db()["contributions"]
        col.update_many({}, {"$set": {"synced_at": datetime.now(timezone.utc) - timedelta(days=8)}})
        fetched.clear()
        contributions_service.sync_contributions()
        assert sorted(fetched) == list(range(year - 4, year + 1))
    finally:
        database._client = None
