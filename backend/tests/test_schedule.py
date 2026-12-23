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


class _InlineThread:
    """Runs a sync "thread" at once, so a test reads what it started without racing it."""

    def __init__(self, target, args=(), **_):
        self.target, self.args = target, args

    def start(self):
        self.target(*self.args)


@pytest.fixture(autouse=True)
def inline_syncs(monkeypatch):
    monkeypatch.setattr(sync_runner.threading, "Thread", _InlineThread)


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


def test_activity_pages_by_number(client, setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice", plan="pro_max")
    from app.services import sync_log
    for _ in range(5):
        sync_log.finish(sync_log.start(uid, "scheduled"), failed=False)
    get = lambda q: client.get(f"/api/settings/activity{q}", headers=h("u1", "a@x.com")).json()
    first, last = get("?limit=2&page=1"), get("?limit=2&page=3")
    assert first["total"] == 5 and len(first["runs"]) == 2 and len(last["runs"]) == 1
    every = [r["id"] for p in (1, 2, 3) for r in get(f"?limit=2&page={p}")["runs"]]
    assert len(set(every)) == 5
    assert get("?limit=2&page=4")["runs"] == []
    assert get("?limit=2&source=you")["total"] == 0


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
    monkeypatch.setattr(follower_service, "refresh_follower_cards", lambda: {})
    from bson import ObjectId

    from app.tenant import Tenant, use

    with use(Tenant(user_id=ObjectId(), github_id=1, github_login="alice", github_token="t")):
        assert REAL_CHECK() == {"total_followers": 5, "total_following": 7}
    assert calls == ["followers", "following", ("marked", False)]  # not a full sync


@pytest.mark.parametrize("zone,abbr", [("America/New_York", "EST"), ("Asia/Kolkata", "IST"), ("Europe/London", "GMT")])
def test_sync_now_message_uses_their_time_zone(client, zone, abbr):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    from app.billing import plans
    # A Free account that has used this week's on-demand syncs: the reset time is in their zone.
    database.get_db()["users"].update_one({"_id": uid}, {"$set": {
        "timezone": zone, "manual_syncs": {"period": plans._period("week", None), "count": 5}}})
    r = client.post("/api/github/sync", headers=h("u1", "a@x.com"))
    assert r.status_code == 429 and abbr in r.json()["detail"]["message"]


def test_daylight_saving_is_handled():
    from app.billing import plans
    user = {"timezone": "America/New_York"}
    assert plans.local_time(user, datetime(2026, 7, 1, 16, 0, tzinfo=timezone.utc)) == "Jul 1, 12:00 PM EDT"
    assert plans.local_time(user, datetime(2026, 12, 1, 17, 0, tzinfo=timezone.utc)) == "Dec 1, 12:00 PM EST"


# ── The line ─────────────────────────────────────────────────────────────────

def _tenant(uid):
    from app.github_account import tenants_for_account
    return tenants_for_account(uid)[0]


def _job(uid):
    return database.get_db()["sync_jobs"].find_one({"_id": uid})


def test_syncs_past_the_cap_wait_in_line_and_start_in_order(monkeypatch, setup):
    monkeypatch.setattr(schedule, "MAX_RUNNING", 1)
    a, b, c = (make_connected_user(f"u{i}", f"{i}@x.com", i, f"user{i}") for i in (1, 2, 3))
    assert sync_runner.start_job(_tenant(a), trigger="connect")
    assert sync_runner.start_job(_tenant(b), trigger="connect")
    assert sync_runner.start_job(_tenant(c), trigger="connect")
    assert [_job(u)["status"] for u in (a, b, c)] == ["running", "queued", "queued"]
    assert [t.user_id for t in setup] == [a]
    # Nothing is logged for a sync until it starts, so its duration excludes the wait.
    assert database.get_db()["sync_runs"].count_documents({}) == 1

    places = [sync_runner.job_status(u)["queue"] for u in (b, c)]
    assert [(p["position"], p["ahead"]) for p in places] == [(1, 0), (2, 1)]
    assert places[0]["estimated_start_at"] < places[1]["estimated_start_at"]
    assert sync_runner.job_status(a)["queue"] is None

    # Already waiting: a second start is refused, and its place kept.
    assert not sync_runner.start_job(_tenant(b), trigger="manual")
    # A sync ending frees its slot for the next in line, first come first served.
    sync_runner._finish(a, failed=False)
    assert _job(b)["status"] == "running" and _job(c)["status"] == "queued"
    assert sync_runner.job_status(c)["queue"]["position"] == 1
    run = database.get_db()["sync_runs"].find_one({"account": b})
    assert run["trigger"] == "connect" and run["status"] == "running"
    sync_runner._finish(b, failed=True, message="boom")
    assert _job(c)["status"] == "running"
    assert [t.user_id for t in setup] == [a, b, c]


def test_the_estimate_follows_the_typical_sync(monkeypatch, setup):
    monkeypatch.setattr(schedule, "MAX_RUNNING", 2)
    database.get_db()["sync_runs"].insert_many([
        {"kind": "full", "status": "done", "duration_s": d, "finished_at": NOW} for d in (100, 600, 600)])
    users = [make_connected_user(f"u{i}", f"{i}@x.com", i, f"user{i}") for i in range(5)]
    for u in users:
        sync_runner.start_job(_tenant(u), trigger="connect")
    now = datetime.now(timezone.utc)
    starts = [datetime.fromisoformat(sync_runner.job_status(u)["queue"]["estimated_start_at"]) - now
              for u in users[2:]]
    # Two running, typical 600 s: the first two in line start as they end, the third a round later.
    assert [round(s.total_seconds() / 60) for s in starts] == [10, 10, 20]


def test_the_line_goes_before_scheduled_syncs(monkeypatch, setup):
    monkeypatch.setattr(schedule, "MAX_RUNNING", 1)
    busy = make_connected_user("u1", "a@x.com", 1, "busy", plan="pro_max")
    waiting = make_connected_user("u2", "b@x.com", 2, "waiting")
    due = make_connected_user("u3", "c@x.com", 3, "due", plan="pro_max")
    sync_runner.start_job(_tenant(busy), trigger="manual")
    sync_runner.start_job(_tenant(waiting), trigger="connect")
    schedule.reconcile(NOW)
    database.get_db()["sync_jobs"].update_one({"_id": busy}, {"$set": {"status": "done"}})
    result = schedule.dispatch(NOW + timedelta(minutes=5))
    assert result["queued_started"] == 1 and result["started"] == 0
    assert _job(waiting)["status"] == "running" and _job(due) is None


def test_sync_now_while_waiting_keeps_the_place(client, monkeypatch, setup):
    monkeypatch.setattr(schedule, "MAX_RUNNING", 1)
    other = make_connected_user("u9", "z@x.com", 9, "other")
    sync_runner.start_job(_tenant(other), trigger="connect")
    make_connected_user("u1", "a@x.com", 1, "alice", plan="pro_max")
    first = client.post("/api/github/sync", headers=h("u1", "a@x.com"))
    assert first.status_code == 202 and first.json()["status"] == "queued"
    assert first.json()["queue"]["position"] == 1
    again = client.post("/api/github/sync", headers=h("u1", "a@x.com"))
    assert again.status_code == 409 and again.json()["detail"]["code"] == "sync_running"


# ── The line: where it could break ───────────────────────────────────────────

def _queue(*uids):
    for u in uids:
        assert sync_runner.start_job(_tenant(u), trigger="connect")


def test_the_cap_holds_when_two_starts_race(monkeypatch, setup):
    """Both read "a slot is free", both claim: the second one joins the line."""
    monkeypatch.setattr(schedule, "MAX_RUNNING", 1)
    a, b = (make_connected_user(f"u{i}", f"{i}@x.com", i, f"user{i}") for i in (1, 2))
    _queue(a)
    real = sync_runner._running
    reads = [0]  # b's first count misses a; later ones see the truth
    monkeypatch.setattr(sync_runner, "_running", lambda: reads.pop() if reads else real())
    _queue(b)
    assert _job(b)["status"] == "queued" and _job(b)["queued_at"] is not None
    assert [t.user_id for t in setup] == [a]
    assert database.get_db()["sync_runs"].count_documents({"account": b}) == 0


def test_the_cap_holds_when_two_lines_move_at_once(monkeypatch, setup):
    monkeypatch.setattr(schedule, "MAX_RUNNING", 1)
    a, b = (make_connected_user(f"u{i}", f"{i}@x.com", i, f"user{i}") for i in (1, 2))
    _queue(a, b)
    queued_at = _job(b)["queued_at"]
    # Another line already took the slot a's end freed: this one sees room, then
    # finds the cap passed once it has claimed b, and gives b back.
    database.get_db()["sync_jobs"].update_one({"_id": a}, {"$set": {"status": "done"}})
    real = sync_runner._running
    first = [True]

    def racing():
        if first[0]:
            first[0] = False
            return 0
        return real() + 1  # the other line's start

    monkeypatch.setattr(sync_runner, "_running", racing)
    assert sync_runner.start_queued() == 0
    job = _job(b)
    assert job["status"] == "queued" and job["queued_at"] == queued_at and job.get("started_at") is None
    monkeypatch.setattr(sync_runner, "_running", real)
    assert sync_runner.start_queued() == 1 and _job(b)["status"] == "running"


def test_a_stalled_sync_frees_its_slot_for_the_line(monkeypatch, setup):
    monkeypatch.setattr(schedule, "MAX_RUNNING", 1)
    a, b = (make_connected_user(f"u{i}", f"{i}@x.com", i, f"user{i}") for i in (1, 2))
    _queue(a, b)
    old = datetime.now(timezone.utc) - timedelta(minutes=11)
    database.get_db()["sync_jobs"].update_one({"_id": a}, {"$set": {"progress_at": old, "started_at": old}})
    # Its own tab polling (or the schedule run) stops the stalled one; its slot goes to the line.
    sync_runner.job_status(a)
    assert _job(a)["status"] == "failed" and _job(a)["error_code"] == "sync_stalled"
    assert _job(b)["status"] == "running"


def test_the_schedule_run_clears_a_stalled_sync_and_starts_the_line(monkeypatch, setup):
    monkeypatch.setattr(schedule, "MAX_RUNNING", 1)
    a, b = (make_connected_user(f"u{i}", f"{i}@x.com", i, f"user{i}") for i in (1, 2))
    _queue(a, b)
    old = datetime.now(timezone.utc) - timedelta(minutes=11)
    database.get_db()["sync_jobs"].update_one({"_id": a}, {"$set": {"progress_at": old, "started_at": old}})
    schedule.dispatch()
    assert _job(a)["status"] == "failed" and _job(b)["status"] == "running"


def test_someone_who_disconnects_while_waiting_doesnt_block_the_line(monkeypatch, setup):
    monkeypatch.setattr(schedule, "MAX_RUNNING", 1)
    a, b, c = (make_connected_user(f"u{i}", f"{i}@x.com", i, f"user{i}") for i in (1, 2, 3))
    _queue(a, b, c)
    database.get_db()["users"].update_one({"_id": b}, {"$unset": {"github": ""}})
    sync_runner._finish(a, failed=False)
    assert _job(b)["status"] == "failed" and _job(b)["error_code"] == "github_reconnect_required"
    assert _job(c)["status"] == "running"


def test_a_failed_handoff_to_the_worker_moves_the_line_on(monkeypatch, setup):
    monkeypatch.setattr(schedule, "MAX_RUNNING", 1)
    users = [make_connected_user(f"u{i}", f"{i}@x.com", i, f"user{i}") for i in range(4)]
    _queue(*users)
    monkeypatch.setattr(sync_runner, "SYNC_WORKER_FUNCTION", "worker")
    handed = []

    def invoke(tenant):
        handed.append(tenant.user_id)
        if tenant.user_id == users[1]:
            raise RuntimeError("Lambda refused")

    monkeypatch.setattr(sync_runner, "_invoke_worker", invoke)
    sync_runner._finish(users[0], failed=False)
    # users[1] couldn't be handed over: it fails (with a message), users[2] goes next.
    assert _job(users[1])["status"] == "failed" and "try again" in _job(users[1])["error"].lower()
    assert [_job(u)["status"] for u in users[2:]] == ["running", "queued"]
    assert handed == [users[1], users[2]]
    assert database.get_db()["sync_jobs"].count_documents({"status": "running"}) == 1


def test_a_long_line_never_passes_the_cap_and_keeps_its_order(monkeypatch, setup):
    monkeypatch.setattr(schedule, "MAX_RUNNING", 3)
    users = [make_connected_user(f"u{i}", f"{i}@x.com", i, f"user{i}") for i in range(25)]
    _queue(*users)
    jobs = database.get_db()["sync_jobs"]
    assert jobs.count_documents({"status": "running"}) == 3
    assert [sync_runner.job_status(u)["queue"]["position"] for u in users[3:]] == list(range(1, 23))
    order = [t.user_id for t in setup]
    while jobs.count_documents({"status": {"$in": ["running", "queued"]}}):
        assert jobs.count_documents({"status": "running"}) <= 3
        oldest = jobs.find_one({"status": "running"}, sort=[("started_at", 1)])
        sync_runner._finish(oldest["_id"], failed=False)
        order = [t.user_id for t in setup]
    assert order == users  # first come, first served


def test_scheduled_syncs_wait_while_people_are_in_line(monkeypatch, setup):
    monkeypatch.setattr(schedule, "MAX_RUNNING", 1)
    a, b, c = (make_connected_user(f"u{i}", f"{i}@x.com", i, f"user{i}") for i in (1, 2, 3))
    _queue(a, b, c)
    database.get_db()["sync_jobs"].update_one({"_id": a}, {"$set": {"status": "done"}})
    due = make_connected_user("u9", "z@x.com", 9, "due", plan="pro_max")
    result = schedule.dispatch(NOW)
    # b takes the slot; c is still waiting, so the scheduled one isn't claimed and stays due.
    assert result["queued_started"] == 1 and result["started"] == 0 and result["waiting"] >= 1
    assert _job(due) is None and col().find_one({"_id": due})["next_at"] is not None


def test_reconnecting_while_waiting_keeps_the_place(monkeypatch, setup):
    monkeypatch.setattr(schedule, "MAX_RUNNING", 1)
    a, b, c = (make_connected_user(f"u{i}", f"{i}@x.com", i, f"user{i}") for i in (1, 2, 3))
    _queue(a, b, c)
    before = _job(b)["queued_at"]
    assert not sync_runner.start_job(_tenant(b), trigger="connect")
    assert _job(b)["queued_at"] == before and sync_runner.job_status(b)["queue"]["position"] == 1


def test_a_press_refused_while_waiting_isnt_counted(client, monkeypatch, setup):
    monkeypatch.setattr(schedule, "MAX_RUNNING", 1)
    other = make_connected_user("u9", "z@x.com", 9, "other")
    _queue(other)
    uid = make_connected_user("u1", "a@x.com", 1, "alice", plan="pro")
    assert client.post("/api/github/sync", headers=h("u1", "a@x.com")).status_code == 202
    used = database.get_db()["users"].find_one({"_id": uid})["manual_syncs"]["count"]
    assert client.post("/api/github/sync", headers=h("u1", "a@x.com")).status_code == 409
    assert database.get_db()["users"].find_one({"_id": uid})["manual_syncs"]["count"] == used == 1


def test_the_estimate_handles_dates_stored_without_a_zone(monkeypatch, setup):
    """pymongo hands dates back without a time zone; the estimate mustn't trip on them."""
    monkeypatch.setattr(schedule, "MAX_RUNNING", 1)
    a, b = (make_connected_user(f"u{i}", f"{i}@x.com", i, f"user{i}") for i in (1, 2))
    _queue(a, b)
    naive_old = (datetime.now(timezone.utc) - timedelta(hours=1)).replace(tzinfo=None)
    jobs = database.get_db()["sync_jobs"]
    jobs.update_one({"_id": a}, {"$set": {"started_at": naive_old, "progress_at": datetime.now(timezone.utc).replace(tzinfo=None)}})
    jobs.update_one({"_id": b}, {"$set": {"queued_at": naive_old}})
    place = sync_runner.job_status(b)["queue"]
    start = datetime.fromisoformat(place["estimated_start_at"])
    # a ran past the typical time: it's about to end, never "in the past".
    assert start > datetime.now(timezone.utc)
    assert place["queued_at"].endswith("+00:00")


def test_no_line_when_slots_are_free(monkeypatch, setup):
    monkeypatch.setattr(schedule, "MAX_RUNNING", 3)
    users = [make_connected_user(f"u{i}", f"{i}@x.com", i, f"user{i}") for i in range(3)]
    _queue(*users)
    assert all(_job(u)["status"] == "running" and sync_runner.job_status(u)["queue"] is None for u in users)


def test_a_worker_outage_fails_the_whole_line_cleanly(monkeypatch, setup):
    """If every handoff fails (say, Lambda is throttled), each job fails with a
    message: none stays waiting forever, and nothing recurses out of control."""
    monkeypatch.setattr(schedule, "MAX_RUNNING", 1)
    users = [make_connected_user(f"u{i}", f"{i}@x.com", i, f"user{i}") for i in range(300)]
    _queue(*users)
    monkeypatch.setattr(sync_runner, "SYNC_WORKER_FUNCTION", "worker")

    def refuse(tenant):
        raise RuntimeError("Rate exceeded")

    monkeypatch.setattr(sync_runner, "_invoke_worker", refuse)
    sync_runner._finish(users[0], failed=False)
    jobs = database.get_db()["sync_jobs"]
    assert jobs.count_documents({"status": "queued"}) == 0
    assert jobs.count_documents({"status": "failed"}) == 299
