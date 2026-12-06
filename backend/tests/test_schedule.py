"""Each account's own sync time, the dispatcher, the activity log and Settings."""

from datetime import datetime, timedelta, timezone

import pytest

from app import database, schedule
from app.services import sync_runner

from test_tenancy import client, h, make_connected_user, setup  # noqa: F401  (fixtures)

IST = schedule.IST
REAL_CHECK = sync_runner.run_audience_check  # before the fixture below replaces it
NOW = datetime(2026, 12, 6, 10, 0, tzinfo=timezone.utc)  # 15:30 IST


def col():
    return database.get_db()["sync_schedule"]


def synced(data_id, when):
    database.get_db()["meta"].update_one({"_id": f"sync:{data_id}"},
                                        {"$set": {"last_sync_at": when, "last_full_sync_at": when}}, upsert=True)


def ist(y, mo, d, hh=0, mm=0):
    return datetime(y, mo, d, hh, mm, tzinfo=IST).astimezone(timezone.utc)


@pytest.fixture(autouse=True)
def checks(monkeypatch):
    """The followers & following checks the dispatcher ran (GitHub not called)."""
    ran = []
    monkeypatch.setattr(sync_runner, "run_audience_check", lambda: ran.append(1) or {})
    return ran


# ── The cycle ────────────────────────────────────────────────────────────────

def test_places_start_at_midnight_ist():
    assert schedule.places("free") == 576 and schedule.places("pro") == 288 and schedule.places("pro_max") == 288
    A = schedule.AUDIENCE
    assert (schedule.places("free", A), schedule.places("pro", A), schedule.places("pro_max", A)) == (288, 144, 36)
    # Free's place 0 comes round every 48 hours from 00:00 IST, 1 Jan 2026.
    assert schedule.occurrence_after("free", 0, ist(2026, 1, 1, 0, 1)) == ist(2026, 1, 3)
    # Strictly after: exactly on the place gives the next one.
    assert schedule.occurrence_after("pro", 1, ist(2026, 12, 6, 0, 5)) == ist(2026, 12, 7, 0, 5)
    # Pro Max repositories: daily, like Pro. Its followers & following: every 3 hours.
    assert schedule.describe("pro_max", 12) == "daily at 01:00 IST"
    assert schedule.occurrence_after("pro_max", 12, ist(2026, 12, 6, 8), A) == ist(2026, 12, 6, 10)
    assert schedule.describe("pro_max", 12, A) == "01:00, 04:00, 07:00, 10:00, 13:00, 16:00, 19:00, 22:00 IST"
    assert schedule.describe("pro", 1, A) == "00:05, 12:05 IST"
    assert schedule.describe("free", 1, A) == "daily at 00:05 IST"
    assert schedule.describe("pro", 1) == "daily at 00:05 IST"


def test_48_hours_holds_across_month_ends():
    a = schedule.occurrence_after("free", 0, ist(2026, 12, 30, 1))
    b = schedule.occurrence_after("free", 0, a)
    assert b - a == timedelta(hours=48)


def test_each_account_gets_the_least_used_place():
    ids = [make_connected_user(f"u{i}", f"u{i}@x.com", i, f"user{i}") for i in range(3)]
    for i in ids:
        synced(i, NOW)  # fresh: placed, not due at once
    offsets = [schedule.ensure(i, "free", NOW)["offset"] for i in ids]
    assert offsets == [0, 1, 2]  # 00:00, 00:05, 00:10 IST
    col().delete_one({"_id": ids[1]})  # someone left: their place is reused first
    newcomer = make_connected_user("u9", "u9@x.com", 9, "user9")
    synced(newcomer, NOW)
    assert schedule.ensure(newcomer, "free", NOW)["offset"] == 1


def test_never_synced_or_stale_is_due_at_once():
    new = make_connected_user("u1", "a@x.com", 1, "alice")
    assert schedule.ensure(new, "free", NOW)["next_at"] == NOW
    old = make_connected_user("u2", "b@x.com", 2, "bob")
    synced(old, NOW - timedelta(hours=25))
    assert schedule.ensure(old, "pro_max", NOW)["next_at"] == NOW  # older than 24 hours
    fresh = make_connected_user("u3", "c@x.com", 3, "carol")
    synced(fresh, NOW - timedelta(hours=1))
    assert schedule.ensure(fresh, "pro_max", NOW)["next_at"] > NOW


def test_upgrading_moves_the_account_to_the_new_cycle():
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    synced(uid, NOW - timedelta(hours=20))
    assert schedule.ensure(uid, "free", NOW)["next_at"] > NOW  # 20 h < 48 h
    database.get_db()["users"].update_one({"_id": uid}, {"$set": {"pro_granted": True, "granted_plan": "pro"}})
    schedule.reconcile(NOW)
    doc = col().find_one({"_id": uid})
    assert doc["plan"] == "pro" and doc["next_at"] > NOW.replace(tzinfo=None) - timedelta(seconds=1)
    database.get_db()["users"].update_one({"_id": uid}, {"$set": {"granted_plan": "pro_max"}})
    schedule.reconcile(NOW)
    doc = col().find_one({"_id": uid})
    assert doc["plan"] == "pro_max" and doc["next_at"].replace(tzinfo=timezone.utc) > NOW  # 20 h < 24 h
    # ...but followers & following now come every 3 hours.
    assert NOW < doc["a_next_at"].replace(tzinfo=timezone.utc) <= NOW + timedelta(hours=3)


def test_people_who_leave_are_dropped(monkeypatch):
    from app import access
    uid = make_connected_user("u1", "gone@x.com", 1, "alice")
    schedule.reconcile(NOW)
    assert col().find_one({"_id": uid})
    monkeypatch.setattr(access, "ACCESS_MODE", "admins")
    assert schedule.reconcile(NOW)["dropped"] == 1


# ── Dispatch ─────────────────────────────────────────────────────────────────

def test_paid_plans_first_and_never_more_than_the_cap(monkeypatch, setup):
    monkeypatch.setattr(schedule, "MAX_RUNNING", 2)
    free = make_connected_user("u1", "a@x.com", 1, "free1")
    pro = make_connected_user("u2", "b@x.com", 2, "pro1", plan="pro")
    pmax = make_connected_user("u3", "c@x.com", 3, "max1", plan="pro_max")
    result = schedule.dispatch(NOW)
    assert result["started"] == 2 and result["waiting"] == 1
    assert {t.user_id for t in setup} == {pro, pmax}
    # Free stays due and starts once there's room.
    database.get_db()["sync_jobs"].update_many({}, {"$set": {"status": "done"}})
    assert schedule.dispatch(NOW + timedelta(minutes=5))["started"] == 1
    assert setup[-1].user_id == free


def test_a_due_sync_is_claimed_once(setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    schedule.reconcile(NOW)
    doc = col().find_one({"_id": uid})
    # Another run claims it between our read and our claim.
    col().update_one({"_id": uid}, {"$set": {"next_at": NOW + timedelta(days=2)}})
    claimed = col().update_one({"_id": uid, "next_at": doc["next_at"], "retry_at": None},
                               {"$set": {"next_at": NOW}}).modified_count
    assert claimed == 0
    assert schedule.dispatch(NOW)["started"] == 0 and setup == []


def test_next_time_follows_the_cycle_not_the_finish_time(setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    synced(uid, NOW - timedelta(hours=1))
    doc = schedule.ensure(uid, "pro", NOW)
    place = doc["next_at"]
    schedule.dispatch(place + timedelta(minutes=12))  # the run came late (busy)
    nxt = col().find_one({"_id": uid})["next_at"].replace(tzinfo=timezone.utc)
    assert nxt == place + timedelta(hours=24)
    assert len(setup) == 1


def test_a_recent_sync_now_counts_for_the_place(setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice", plan="pro")
    synced(uid, NOW - timedelta(hours=2))
    place = schedule.ensure(uid, "pro", NOW)["next_at"]
    synced(uid, place - timedelta(minutes=10))  # pressed Sync now just before
    assert schedule.dispatch(place + timedelta(minutes=1))["fresh"] == 1
    assert setup == []


def test_a_failed_scheduled_sync_is_retried_once(setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    assert schedule.dispatch()["started"] == 1  # never synced: due now
    sync_runner._finish(uid, failed=True, message="boom")
    retry_at = col().find_one({"_id": uid})["retry_at"].replace(tzinfo=timezone.utc)
    assert retry_at > datetime.now(timezone.utc)
    later = retry_at + timedelta(minutes=1)
    assert schedule.dispatch(later)["started"] == 1
    job = database.get_db()["sync_jobs"].find_one({"_id": uid})
    assert job["trigger"] == "retry"
    sync_runner._finish(uid, failed=True, message="boom again")
    assert "retry_at" not in col().find_one({"_id": uid})  # once only


def test_a_revoked_token_is_not_retried(setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    schedule.dispatch()
    sync_runner._finish(uid, failed=True, message="revoked", code="github_reconnect_required")
    assert "retry_at" not in col().find_one({"_id": uid})


# ── Activity log ─────────────────────────────────────────────────────────────

def test_activity_says_who_started_each_sync(client, setup):
    a = make_connected_user("u1", "a@x.com", 7, "shared", plan="pro_max")
    from app import github_account
    database.get_db()["users"].insert_one({
        "firebase_uid": "u2", "email": "b@x.com", "name": "Bea", "created_at": None,
        "pro_granted": True, "granted_plan": "pro_max",
        "github": {**database.get_db()["users"].find_one({"_id": a})["github"]},
    })
    github_account.register_existing_accounts()
    data_id = database.get_db()["users"].find_one({"_id": a})["github"]["data_id"]

    assert client.post("/api/github/sync", headers=h("u1", "a@x.com")).status_code == 202
    sync_runner._finish(data_id, failed=False, result={"total_repos": 12})
    assert client.post("/api/github/sync", headers=h("u2", "b@x.com")).status_code == 202
    sync_runner._finish(data_id, failed=True, message="GitHub had a brief problem.")

    runs = client.get("/api/settings/activity", headers=h("u1", "a@x.com")).json()["runs"]
    assert [(r["trigger"], r["started_by"], r["status"]) for r in runs] == [
        ("manual", "member", "failed"), ("manual", "you", "done")]
    assert runs[1]["repos"] == 12 and runs[0]["error"] == "GitHub had a brief problem."
    assert "b@x.com" not in str(runs) and "Bea" not in str(runs)
    seen_by_b = client.get("/api/settings/activity", headers=h("u2", "b@x.com")).json()["runs"]
    assert [r["started_by"] for r in seen_by_b] == ["you", "member"]


def test_activity_filters_by_source(client, setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice", plan="pro_max")
    schedule.dispatch()  # never synced: a scheduled run
    sync_runner._finish(uid, failed=False)
    assert client.post("/api/github/sync", headers=h("u1", "a@x.com")).status_code == 202
    get = lambda q: client.get(f"/api/settings/activity{q}", headers=h("u1", "a@x.com"))
    assert [r["trigger"] for r in get("?source=scheduled").json()["runs"]] == ["scheduled"]
    assert [r["trigger"] for r in get("?source=you").json()["runs"]] == ["manual"]
    assert len(get("").json()["runs"]) == 2
    # Someone else sharing the account: shown under All, not under "Started by you".
    from app import github_account
    sync_runner._finish(uid, failed=False)
    database.get_db()["users"].insert_one({
        "firebase_uid": "u2", "email": "b@x.com", "created_at": None,
        "pro_granted": True, "granted_plan": "pro_max",
        "github": {**database.get_db()["users"].find_one({"_id": uid})["github"]},
    })
    github_account.register_existing_accounts()
    assert client.post("/api/github/sync", headers=h("u2", "b@x.com")).status_code == 202
    assert len(get("?source=you").json()["runs"]) == 1 and len(get("").json()["runs"]) == 3
    assert get("?source=bogus").status_code == 422


def test_activity_is_only_your_own_account(client, setup):
    make_connected_user("u1", "a@x.com", 1, "alice")
    make_connected_user("u2", "b@x.com", 2, "bob")
    schedule.dispatch()
    assert len(client.get("/api/settings/activity", headers=h("u1", "a@x.com")).json()["runs"]) == 1
    assert client.get("/api/settings/activity").status_code == 401


def test_scheduled_runs_are_logged_without_a_person(client, setup):
    make_connected_user("u1", "a@x.com", 1, "alice")
    schedule.dispatch()
    run = client.get("/api/settings/activity", headers=h("u1", "a@x.com")).json()["runs"][0]
    assert run["trigger"] == "scheduled" and run["started_by"] is None and run["status"] == "running"


def test_stalled_jobs_close_their_log_entry(setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    schedule.dispatch()
    database.get_db()["sync_jobs"].update_one({"_id": uid}, {"$set": {
        "progress_at": datetime.now(timezone.utc) - timedelta(minutes=30)}})
    sync_runner.reap_stalled_jobs()
    run = database.get_db()["sync_runs"].find_one({"account": uid})
    assert run["status"] == "failed" and run["error_code"] == "sync_stalled"


# ── Settings ─────────────────────────────────────────────────────────────────

def test_time_zone_is_saved_and_checked(client):
    make_connected_user("u1", "a@x.com", 1, "alice")
    hdr = h("u1", "a@x.com")
    assert client.get("/api/settings", headers=hdr).json()["timezone"] is None
    r = client.put("/api/settings", json={"timezone": "America/New_York"}, headers=hdr)
    assert r.status_code == 200 and r.json()["timezone"] == "America/New_York"
    assert client.get("/api/auth/me", headers=hdr).json()["timezone"] == "America/New_York"
    assert client.put("/api/settings", json={"timezone": "Mars/Olympus"}, headers=hdr).status_code == 422
    assert client.put("/api/settings", json={"timezone": "x" * 100}, headers=hdr).status_code == 422
    assert client.put("/api/settings", json={"timezone": None}, headers=hdr).json()["timezone"] is None


def test_settings_show_the_schedule(client):
    make_connected_user("u1", "a@x.com", 1, "alice", plan="pro")
    s = client.get("/api/settings", headers=h("u1", "a@x.com")).json()["schedule"]
    assert s["plan"] == "pro" and s["every_hours"] == 24 and s["place"].startswith("daily at ")
    assert datetime.fromisoformat(s["next_at"])
    assert s["audience"]["every_hours"] == 12 and datetime.fromisoformat(s["audience"]["next_at"])


# ── Followers & following checks ─────────────────────────────────────────────

def _due_check(plan="pro_max"):
    uid = make_connected_user("u1", "a@x.com", 1, "alice", plan=plan)
    synced(uid, NOW - timedelta(hours=1))
    doc = schedule.ensure(uid, plan, NOW)
    return uid, doc["a_next_at"]


def test_followers_and_following_are_checked_at_their_own_time(setup, checks):
    uid, at = _due_check()
    assert schedule.dispatch(at - timedelta(minutes=1))["audience"]["done"] == 0
    r = schedule.dispatch(at + timedelta(minutes=2))
    assert r["started"] == 0 and r["audience"]["done"] == 1 and len(checks) == 1
    assert setup == []  # no full sync for it
    nxt = col().find_one({"_id": uid})["a_next_at"].replace(tzinfo=timezone.utc)
    assert nxt == at + timedelta(hours=3)  # Pro Max: every 3 hours, on the cycle
    run = database.get_db()["sync_runs"].find_one({"account": uid})
    assert (run["kind"], run["trigger"], run["status"]) == ("followers", "scheduled", "done")
    assert schedule.dispatch(at + timedelta(minutes=3))["audience"]["done"] == 0  # claimed once


def test_a_check_right_after_a_full_sync_is_skipped(setup, checks):
    uid, at = _due_check()
    synced(uid, at - timedelta(minutes=10))  # a full sync covered followers & following
    assert schedule.dispatch(at + timedelta(minutes=1))["audience"]["skipped"] == 1 and checks == []


def test_a_check_waits_while_a_full_sync_runs(setup, checks):
    uid, at = _due_check()
    database.get_db()["sync_jobs"].insert_one({"_id": uid, "status": "running"})
    assert schedule.dispatch(at + timedelta(minutes=1))["audience"]["skipped"] == 1 and checks == []


def test_checks_stop_when_the_run_is_short_of_time(setup, checks):
    uid, at = _due_check()
    r = schedule.dispatch(at + timedelta(minutes=1), remaining_ms=lambda: 30_000)
    assert r["audience"]["waiting"] == 1 and checks == []
    assert col().find_one({"_id": uid})["a_next_at"] == at.replace(tzinfo=None)  # still due


def test_a_failed_check_is_logged_and_waits_for_its_next_time(setup, monkeypatch):
    uid, at = _due_check()
    def boom():
        raise RuntimeError("GitHub down")
    monkeypatch.setattr(sync_runner, "run_audience_check", boom)
    assert schedule.dispatch(at + timedelta(minutes=1))["audience"]["failed"] == 1
    run = database.get_db()["sync_runs"].find_one({"account": uid})
    assert run["status"] == "failed" and "next time" in run["error"]


def test_older_schedules_get_a_check_time(setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice", plan="pro")
    synced(uid, NOW - timedelta(hours=1))
    schedule.ensure(uid, "pro", NOW)
    col().update_one({"_id": uid}, {"$unset": {"a_offset": "", "a_next_at": ""}})
    doc = schedule.ensure(uid, "pro", NOW)
    assert NOW < doc["a_next_at"] <= NOW + timedelta(hours=12) and "a_offset" in col().find_one({"_id": uid})


def test_the_check_covers_followers_and_following_together(monkeypatch):
    from app.services import follower_service, following_service, sync_state
    calls = []
    monkeypatch.setattr(follower_service, "sync_followers", lambda: calls.append("followers") or {"total_followers": 5})
    monkeypatch.setattr(following_service, "sync_following", lambda: calls.append("following") or 7)
    monkeypatch.setattr(sync_state, "mark_synced", lambda full=False: calls.append(("marked", full)))
    assert REAL_CHECK() == {"total_followers": 5, "total_following": 7}
    assert calls == ["followers", "following", ("marked", False)]  # not a full sync


@pytest.mark.parametrize("zone,abbr", [("America/New_York", "EST"), ("Asia/Kolkata", "IST"), ("Europe/London", "GMT")])
def test_sync_now_message_uses_their_time_zone(client, zone, abbr):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    database.get_db()["users"].update_one({"_id": uid}, {"$set": {"timezone": zone}})
    r = client.post("/api/github/sync", headers=h("u1", "a@x.com"))
    assert r.status_code == 429 and abbr in r.json()["detail"]["message"]


def test_daylight_saving_is_handled():
    from app.billing import plans
    user = {"timezone": "America/New_York"}
    assert plans.local_time(user, datetime(2026, 7, 1, 16, 0, tzinfo=timezone.utc)) == "Jul 1, 12:00 PM EDT"
    assert plans.local_time(user, datetime(2026, 12, 1, 17, 0, tzinfo=timezone.utc)) == "Dec 1, 12:00 PM EST"
