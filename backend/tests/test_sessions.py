"""Sign-in sessions: signing out, admins ending sessions, and the admin overview."""

import time

import jwt
import mongomock
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from app import access, database
from app.auth import firebase, firebase_admin
from app.main import app

KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
ADMIN = "admin@example.com"
MEMBER = "member@example.com"


class FakeJwks:
    def get_signing_key_from_jwt(self, token):
        return type("K", (), {"key": KEY.public_key()})()


def token(email: str, signed_in: int, refreshed: int | None = None, device: str | None = None) -> dict:
    """A token from the sign-in at `signed_in`, issued (refreshed) at `refreshed`."""
    iat = refreshed or signed_in
    t = jwt.encode(
        {
            "iss": "https://securetoken.google.com/test-project", "aud": "test-project",
            "auth_time": signed_in, "sub": f"uid-{email}", "iat": iat, "exp": iat + 3600,
            "email": email, "email_verified": True,
        },
        KEY, algorithm="RS256", headers={"kid": "t"},
    )
    h = {"Authorization": f"Bearer {t}", "User-Agent":
         "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"}
    if device:
        h["X-Device-Id"] = device
    return h


@pytest.fixture(autouse=True)
def setup(monkeypatch):
    monkeypatch.setattr(firebase, "_jwks", FakeJwks())
    monkeypatch.setattr(access, "ACCESS_MODE", "open")
    monkeypatch.setattr(access, "ADMIN_EMAILS", {ADMIN})
    revoked = []
    monkeypatch.setattr(firebase_admin, "revoke_refresh_tokens", lambda uid: revoked.append(uid) or True)
    database._client = mongomock.MongoClient()
    yield revoked
    database._client = None


@pytest.fixture
def client():
    return TestClient(app)


NOW = int(time.time())


def test_signing_out_stops_that_sign_ins_tokens_only(client):
    laptop, phone = token(MEMBER, NOW - 600), token(MEMBER, NOW - 300)
    assert client.get("/api/auth/me", headers=laptop).status_code == 200
    assert client.get("/api/auth/me", headers=phone).status_code == 200

    assert client.post("/api/auth/signout", headers=laptop).status_code == 200
    # A copy of the laptop's token, or one refreshed from the same sign-in, is refused.
    r = client.get("/api/auth/me", headers=laptop)
    assert r.status_code == 401 and r.json()["detail"]["code"] == "session_ended"
    assert client.get("/api/auth/me", headers=token(MEMBER, NOW - 600, refreshed=NOW - 10)).status_code == 401
    # The phone is a different sign-in and carries on.
    assert client.get("/api/auth/me", headers=phone).status_code == 200
    # Signing in again starts a new session.
    assert client.get("/api/auth/me", headers=token(MEMBER, NOW - 5)).status_code == 200


def test_admin_sees_and_ends_one_session(client):
    me = token(ADMIN, NOW - 100)
    member = token(MEMBER, NOW - 200)
    client.get("/api/auth/me", headers=member)

    rows = client.get("/api/admin/sessions", headers=me).json()
    assert {r["email"] for r in rows} == {ADMIN, MEMBER}
    mine = next(r for r in rows if r["email"] == ADMIN)
    theirs = next(r for r in rows if r["email"] == MEMBER)
    assert mine["current"] and not theirs["current"]
    assert theirs["browser"] == "Chrome" and theirs["os"] == "Windows" and theirs["active"]

    assert client.post(f"/api/admin/sessions/{theirs['id']}/end", headers=me).status_code == 200
    assert client.get("/api/auth/me", headers=member).status_code == 401
    assert client.post(f"/api/admin/sessions/{theirs['id']}/end", headers=me).status_code == 404
    # Ended sessions are kept (so the token stays refused) but not listed.
    assert [r["email"] for r in client.get("/api/admin/sessions", headers=me).json()] == [ADMIN]
    assert client.get("/api/admin/sessions?status=ended", headers=me).status_code == 422


def test_sign_out_everywhere_includes_unseen_sign_ins(client, setup):
    client.get("/api/auth/me", headers=token(MEMBER, NOW - 500))
    r = client.post(f"/api/admin/members/{MEMBER}/sign-out", headers=token(ADMIN, NOW - 100))
    assert r.status_code == 200 and r.json()["ended"] == 1
    assert setup == [f"uid-{MEMBER}"]  # Firebase told to stop refreshing them too
    # A sign-in from before the cutoff the server had never seen is refused as well.
    assert client.get("/api/auth/me", headers=token(MEMBER, NOW - 400)).status_code == 401
    # Signing in afresh works.
    assert client.get("/api/auth/me", headers=token(MEMBER, int(time.time()) + 1)).status_code == 200


def test_admin_routes_are_admin_only(client):
    member = token(MEMBER, NOW - 100)
    for method, url in [("get", "/api/admin/overview"), ("get", "/api/admin/sessions"),
                        ("get", "/api/admin/insights"),
                        ("post", "/api/admin/sessions/x:1/end"), ("post", f"/api/admin/members/{ADMIN}/sign-out")]:
        assert getattr(client, method)(url, headers=member).status_code == 403


def test_overview_counts(client):
    client.get("/api/auth/me", headers=token(MEMBER, NOW - 200))
    o = client.get("/api/admin/overview", headers=token(ADMIN, NOW - 100)).json()
    assert o["people"]["members"] == 2 and o["people"]["signed_up"] == 2
    assert "activity" not in o  # usage figures live in /api/admin/insights


def test_new_sign_in_on_the_same_browser_replaces_the_old_session(client):
    """Connecting GitHub re-authenticates in a popup, which is a new Firebase
    sign-in: it must not show up as a second session for the same browser."""
    first = token(ADMIN, NOW - 60, device="browser-aaaa1111")
    assert client.get("/api/auth/me", headers=first).status_code == 200
    popup = token(ADMIN, NOW - 20, device="browser-aaaa1111")
    phone = token(ADMIN, NOW - 10, device="phone-bbbb2222")
    client.get("/api/auth/me", headers=popup)
    client.get("/api/auth/me", headers=phone)

    rows = client.get("/api/admin/sessions", headers=popup).json()
    assert len(rows) == 2  # this browser once, the phone once
    assert client.get("/api/auth/me", headers=first).status_code == 401  # the old one is over
    old = database.get_db()["sessions"].find_one({"_id": f"uid-{ADMIN}:{NOW - 60}"})
    assert old["ended_by"] == "replaced"
    ins = client.get("/api/admin/insights", headers=popup).json()
    assert ins["totals"]["sessions"] == 2  # the replaced one isn't counted


def test_time_spent_counts_two_minute_blocks(client, monkeypatch):
    from datetime import datetime, timedelta, timezone
    from app.auth import sessions as s

    t0 = datetime(2026, 12, 1, 9, 0, 30, tzinfo=timezone.utc)
    clock = {"now": t0}
    monkeypatch.setattr(s, "_now", lambda: clock["now"])
    h = token(MEMBER, NOW - 100, device="laptop-cccc3333")
    for minutes in (0, 0.5, 1, 3, 4, 10):  # blocks 9:00, 9:00, 9:00, 9:02, 9:04, 9:10
        clock["now"] = t0 + timedelta(minutes=minutes)
        assert client.post("/api/auth/ping", headers=h).status_code == 200
    doc = database.get_db()["sessions"].find_one({"uid": f"uid-{MEMBER}"})
    assert doc["active_slots"] == 4
    day = database.get_db()["activity"].find_one({"_id": f"uid-{MEMBER}:2026-12-01"})
    assert len(day["slots"]) == 4 and day["email"] == MEMBER


def test_insights_people_and_admin_filter(client):
    member = token(MEMBER, NOW - 300, device="m-dddd4444")
    me = token(ADMIN, NOW - 100, device="a-eeee5555")
    client.post("/api/auth/ping", headers=member)

    r = client.get("/api/admin/insights?days=7", headers=me)
    assert r.status_code == 200, r.text
    full = r.json()
    assert full["totals"]["sessions"] == 2
    assert full["totals"]["sessions_admins"] == 1 and full["totals"]["sessions_members"] == 1
    assert full["totals"]["online_now"] == 2 and full["totals"]["dau"] == 2
    assert full["totals"]["minutes"] == 4  # one 2-minute block each
    assert len(full["daily"]) == 7 and full["daily"][-1]["people"] == 2
    assert sum(h["minutes"] for h in full["hours"]) == 4
    people = {p["email"]: p for p in full["people"]}
    assert people[ADMIN]["admin"] and not people[MEMBER]["admin"]
    assert people[MEMBER]["online"] and people[MEMBER]["devices"] == 1 and people[MEMBER]["minutes"] == 2
    assert {t["name"] for t in full["tracked"]} >= {"sessions", "activity"}

    members_only = client.get("/api/admin/insights?days=7&include_admins=false", headers=me).json()
    assert [p["email"] for p in members_only["people"]] == [MEMBER]
    assert members_only["totals"]["minutes"] == 2 and members_only["totals"]["online_now"] == 1
    assert members_only["totals"]["sessions_admins"] == 1  # the split is always shown


def test_all_time_reaches_back_past_90_days_and_nothing_expires(client):
    from datetime import datetime, timedelta, timezone

    from app import indexes

    db = database.get_db()
    db["sessions"].create_index("expires_at", expireAfterSeconds=0)  # the old deletion index
    indexes.ensure_indexes()
    assert "expires_at_1" not in db["sessions"].index_information()

    me = token(ADMIN, NOW - 100, device="a-ffff6666")
    client.post("/api/auth/ping", headers=me)
    doc = db["sessions"].find_one({"email": ADMIN})
    assert "expires_at" not in doc
    old = datetime.now(timezone.utc) - timedelta(days=200)
    db["activity"].insert_one({"_id": "uid-old:x", "uid": "uid-old", "email": "old@x.com",
                               "day": old.date().isoformat(), "slots": [1, 2]})
    assert client.get("/api/admin/insights?days=91", headers=me).status_code == 200
    ins = client.get("/api/admin/insights?days=0", headers=me).json()
    assert ins["all_time"] and ins["days"] >= 200
    assert ins["totals"]["minutes"] >= 4 and ins["totals"]["people_active"] >= 1  # the 200-day-old use counts


def test_requests_at_the_same_moment_count_one_block(client, monkeypatch):
    """A page makes many at once: each can read the session before any has written."""
    from app.auth import sessions

    me = token(MEMBER, NOW - 60)
    client.get("/api/auth/me", headers=me)
    col = database.get_db()["sessions"]
    col.update_one({}, {"$set": {"last_slot": 1}})

    class Stale:
        def find_one(self, *a, **k):
            return {**col.find_one(*a, **k), "last_slot": 1}

        def __getattr__(self, name):
            return getattr(col, name)

    monkeypatch.setattr(sessions, "_col", Stale)
    for _ in range(4):
        client.get("/api/auth/me", headers=me)
    assert col.find_one()["active_slots"] == 2


def test_leaving_admins_out_leaves_their_sessions_out(client):
    client.get("/api/auth/me", headers=token(MEMBER, NOW - 60))
    me = token(ADMIN, NOW - 30)
    for include, n in (("true", 2), ("false", 1)):
        ins = client.get(f"/api/admin/insights?include_admins={include}", headers=me).json()
        assert ins["totals"]["sessions"] == n and sum(d["sessions"] for d in ins["daily"]) == n


def test_metrics_follow_a_person_and_the_viewers_month(client):
    from datetime import datetime, timezone

    db = database.get_db()
    db["meta"].insert_one({"_id": "usage_totals_backfill"})
    client.get("/api/auth/me", headers=token(MEMBER, NOW - 60))
    # The same person, from before they deleted their sign-in and made a new one.
    db["usage_totals"].insert_one({"_id": "uid-old", "email": MEMBER, "minutes": 10, "sessions": 1, "active_days": 1,
                                   "first_at": datetime(2026, 1, 31, tzinfo=timezone.utc), "last_at": datetime(2026, 1, 31, tzinfo=timezone.utc)})
    # 31 January, 23:00 UTC: already February in India.
    db["activity"].insert_one({"_id": "uid-old:2026-01-31", "uid": "uid-old", "email": MEMBER, "day": "2026-01-31", "slots": [690]})
    me = token(ADMIN, NOW - 30)
    for tz, month in ((0, "2026-01"), (330, "2026-02")):
        m = client.get(f"/api/admin/metrics?tz={tz}", headers=me).json()
        assert [x["minutes"] for x in m["monthly"] if x["month"] == month] == [2]
    (p,) = m["people"]
    assert p["has_account"] and p["minutes"] == 12 and p["sessions"] == 2 and p["first_at"].startswith("2026-01-31")
    row = next(x for x in client.get("/api/admin/members", headers=me).json() if x["email"] == MEMBER)
    assert row["minutes"] == 12
