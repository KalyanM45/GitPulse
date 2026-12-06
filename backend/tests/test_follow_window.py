"""GitHub keeps no follow date, so a follow is recorded with the window it happened
in: after the previous check, before the one that noticed it."""

from datetime import datetime, timedelta, timezone

import mongomock
import pytest
from bson import ObjectId

from app import database, tenant
from app.services import follower_service as fs, sync_state


def _user(i: int) -> dict:
    return {"id": i, "login": f"u{i}", "avatar_url": f"https://avatars.githubusercontent.com/u/{i}?v=4",
            "html_url": f"https://github.com/u{i}"}


@pytest.fixture
def me(monkeypatch):
    database._client = mongomock.MongoClient()
    monkeypatch.setattr(fs, "fetch_user_profiles", lambda logins: {})
    t = tenant.Tenant(user_id=ObjectId(), github_id=1, github_login="alice", github_token="tok")
    try:
        with tenant.use(t):
            yield t
    finally:
        database._client = None


def _sync(monkeypatch, ids):
    monkeypatch.setattr(fs, "fetch_all_followers", lambda: [_user(i) for i in ids])
    fs.sync_followers()


def test_new_follow_carries_the_window_since_the_previous_sync(monkeypatch, me):
    _sync(monkeypatch, [1, 2])
    first = fs.get_current_followers()["data"]
    assert all(d["since_at"] is None for d in first)  # first sync: no previous check

    # The previous sync, an hour back: a fixed time keeps this from depending on
    # how fast the two syncs run (both in one millisecond would leave no window).
    tenant.tenant_db()["meta"].update_one(
        {"_id": f"sync:{me.user_id}"},
        {"$set": {"last_sync_at": datetime.now(timezone.utc).replace(microsecond=0) - timedelta(hours=1)}},
        upsert=True)
    prev = sync_state.last_synced_at()
    _sync(monkeypatch, [1, 3])  # u3 followed, u2 left

    new = next(d for d in fs.get_current_followers()["data"] if d["login"] == "u3")
    assert datetime.fromisoformat(new["since_at"]).replace(tzinfo=timezone.utc) == prev
    assert new["since_at"] < new["captured_at"]
    left = fs.get_current_unfollowed()["data"][0]
    assert left["login"] == "u2" and left["since_at"] == new["since_at"]
    assert [e["since_at"] for e in fs.get_follower_history("u3")] == [new["since_at"]]


def test_no_window_when_the_previous_sync_time_is_not_earlier(monkeypatch, me):
    _sync(monkeypatch, [1])
    tenant.tenant_db()["meta"].update_one(
        {"_id": f"sync:{me.user_id}"},
        {"$set": {"last_sync_at": datetime.now(timezone.utc) + timedelta(hours=1)}}, upsert=True)
    _sync(monkeypatch, [1, 2])
    new = next(d for d in fs.get_current_followers()["data"] if d["login"] == "u2")
    assert new["since_at"] is None


def _history(when: dict):
    """Follow events as an earlier tracker recorded them: {github id: [(type, at)]}."""
    from app.models.follower import make_follower_event
    tenant.tenant_db()["follower_events"].insert_many([
        make_follower_event(github_id=g, login=f"u{g}", avatar_url="", html_url="",
                            event_type=t, event_at=at)
        for g, evs in when.items() for t, at in evs])


JUN, AUG, SEP = (datetime(2026, m, d) for m, d in ((6, 24), (8, 7), (9, 12)))


def test_a_rebuilt_list_keeps_the_follow_dates_already_recorded(monkeypatch, me):
    # Tracking began in June (u1 was already there); u2 followed in August; u3
    # followed, left and came back in September.
    _history({1: [("followed", JUN)], 2: [("followed", AUG)],
              3: [("followed", JUN), ("unfollowed", AUG), ("followed", SEP)]})
    _sync(monkeypatch, [1, 2, 3, 4])  # the follower list starts empty: rebuilt

    rows = {d["login"]: d for d in fs.get_current_followers()["data"]}
    assert rows["u1"]["is_initial"] is True
    assert (rows["u2"]["is_initial"], rows["u2"]["captured_at"][:10]) == (False, "2026-08-07")
    assert (rows["u3"]["is_initial"], rows["u3"]["captured_at"][:10]) == (False, "2026-09-12")
    # u4 isn't in the history: a new follow, recorded now like its event.
    assert rows["u4"]["is_initial"] is False and fs.get_follower_history("u4")[0]["event_type"] == "followed"
    # No second "followed" event for people already recorded.
    assert tenant.tenant_db()["follower_events"].count_documents({"github_id": 2}) == 1


def test_followers_wrongly_marked_as_already_there_are_repaired(monkeypatch, me):
    _history({1: [("followed", JUN)], 2: [("followed", AUG)]})
    _sync(monkeypatch, [1, 2])
    snaps = tenant.tenant_db()["follower_snapshots"]
    snaps.update_many({}, {"$set": {"is_initial": True, "captured_at": datetime(2026, 12, 5)}})  # the bad state
    _sync(monkeypatch, [1, 2])
    rows = fs.get_current_followers()["data"]
    assert [r["login"] for r in rows] == ["u2", "u1"]  # newest follow first
    assert (rows[0]["is_initial"], rows[0]["captured_at"][:10]) == (False, "2026-08-07")
    assert (rows[1]["is_initial"], rows[1]["captured_at"][:10]) == (True, "2026-06-24")  # when tracking began
