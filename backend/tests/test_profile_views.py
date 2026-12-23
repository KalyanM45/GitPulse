"""Profile views from the README's komarev counter: read once a day, our own read
taken off each day's gain, and never read without the badge."""

from datetime import datetime, timedelta, timezone

import mongomock
import pytest
from bson import ObjectId

from app import database, tenant
from app.services import insights_service, profile_views_service as pv

README = 'Hi ![](https://komarev.com/ghpvc/?username=alice&amp;label=Profile%20views&color=0e75b6)'


@pytest.fixture
def me():
    database._client = mongomock.MongoClient()
    t = tenant.Tenant(user_id=ObjectId(), github_id=1, github_login="alice", github_token="tok")
    try:
        with tenant.use(t):
            yield t
    finally:
        database._client = None


def test_badge_is_found_only_when_present():
    assert pv.counter_username(README) == "alice"
    assert pv.counter_username("![](https://komarev.com/ghpvc?username=Bob-2&style=flat)") == "Bob-2"
    assert pv.counter_username("no counter here") is None
    assert pv.counter_username(None) is None
    assert pv.counter_username("komarev.com/ghpvc/?username=x$(rm)") is None


def test_read_once_a_day_and_own_read_taken_off(monkeypatch, me):
    reads = []
    monkeypatch.setattr(pv, "fetch_profile_readme", lambda login: README)
    monkeypatch.setattr(pv, "read_counter", lambda u: reads.append(u) or 100 + 10 * len(reads))
    assert pv.sync_profile_views() == {"profile_views": 110}
    assert pv.sync_profile_views() == {}  # same day: not read again
    assert reads == ["alice"]

    col = tenant.tenant_db()["profile_views"]
    yesterday = (datetime.now(timezone.utc).date() - timedelta(days=1)).isoformat()
    col.update_one({}, {"$set": {"date": yesterday}})
    pv.sync_profile_views()
    today = col.find_one({"date": datetime.now(timezone.utc).date().isoformat()})
    assert today["count"] == 120 and today["gained"] == 9  # 10 more, one of them ours

    section = insights_service.get_insights(7)["profile_views"]
    assert section["enabled"] and section["total"] == 120 and section["gained"] == 9


def test_sync_someone_started_reads_again_and_takes_off_every_own_read(monkeypatch, me):
    counts = iter([100, 150, 160, 175])
    monkeypatch.setattr(pv, "fetch_profile_readme", lambda login: README)
    monkeypatch.setattr(pv, "read_counter", lambda u: next(counts))
    col = tenant.tenant_db()["profile_views"]
    yesterday = (datetime.now(timezone.utc).date() - timedelta(days=1)).isoformat()
    col.insert_one({"date": yesterday, "count": 100, "gained": None})  # an old row: no "reads"
    next(counts)

    assert pv.sync_profile_views() == {"profile_views": 150}  # scheduled: first read today
    assert pv.sync_profile_views() == {}                      # scheduled: not again
    with pv.read_again_today():
        assert pv.sync_profile_views() == {"profile_views": 160}
        assert pv.sync_profile_views() == {"profile_views": 175}
    today = col.find_one({"date": datetime.now(timezone.utc).date().isoformat()})
    # 75 more since yesterday's read, 3 of them ours today.
    assert today["count"] == 175 and today["reads"] == 3 and today["gained"] == 72
    assert col.count_documents({}) == 2


def test_manual_job_reads_again(monkeypatch, me):
    from app.services import sync_runner
    seen = []
    monkeypatch.setattr(sync_runner, "run_full_sync", lambda progress: seen.append(pv._read_again.get()) or {})
    monkeypatch.setattr(sync_runner, "_finish", lambda *a, **k: None)
    for trigger in ("manual", "scheduled"):
        database.get_db()["sync_jobs"].replace_one({"_id": me.user_id}, {"_id": me.user_id, "trigger": trigger},
                                                   upsert=True)
        sync_runner._run(me)
    assert seen == [True, False]


def test_no_badge_means_no_read(monkeypatch, me):
    monkeypatch.setattr(pv, "fetch_profile_readme", lambda login: None)
    monkeypatch.setattr(pv, "read_counter", lambda u: pytest.fail("read without a badge"))
    assert pv.sync_profile_views() == {}
    assert insights_service.get_insights(30)["profile_views"]["enabled"] is False
