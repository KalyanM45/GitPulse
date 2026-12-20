"""Calling the API directly, as someone who knows the URLs: admin routes, plan
limits, removed endpoints, input formats and error messages. Plus the admin
Metrics tab's all-time counting."""

import time
from datetime import datetime, timedelta, timezone

import pytest

from app import access, config, database
from app.auth import firebase_admin
from app.auth import sessions as s
from app.main import app
from app.services import repo_service

from test_sessions import ADMIN, MEMBER, client, setup, token  # noqa: F401  (fixtures)

ADMIN2 = "second-admin@example.com"


def _admin_routes():
    # From the OpenAPI schema: FastAPI keeps included routers nested, so
    # app.routes doesn't list every route.
    for raw, ops in app.openapi()["paths"].items():
        if raw.startswith("/api/admin"):
            path = (raw.replace("{email}", MEMBER).replace("{request_id}", "0" * 24)
                    .replace("{sid}", "x:1").replace("{profile_id}", "0" * 24))
            for method in ops:
                yield method.upper(), path


def test_every_admin_route_refuses_members_and_anonymous_callers(client):
    routes = list(_admin_routes())
    assert ("GET", "/api/admin/metrics") in routes
    member = token(MEMBER, int(time.time()) - 10)
    for method, path in routes:
        assert client.request(method, path, json={}).status_code == 401, (method, path)
        r = client.request(method, path, headers=member, json={})
        assert r.status_code == 403 and r.json()["detail"]["code"] == "not_admin", (method, path)


def test_admin_route_with_a_forged_email_claim_is_refused(client):
    """A token signed by anyone but Firebase is refused, whatever email it names."""
    from cryptography.hazmat.primitives.asymmetric import rsa
    import jwt
    other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    now = int(time.time())
    forged = jwt.encode({"iss": "https://securetoken.google.com/test-project", "aud": "test-project",
                         "auth_time": now, "sub": "uid-x", "iat": now, "exp": now + 3600,
                         "email": ADMIN, "email_verified": True}, other, algorithm="RS256", headers={"kid": "t"})
    assert client.get("/api/admin/metrics", headers={"Authorization": f"Bearer {forged}"}).status_code == 401


def test_unverified_email_is_not_an_admin(client):
    now = int(time.time())
    import jwt
    from test_sessions import KEY
    t = jwt.encode({"iss": "https://securetoken.google.com/test-project", "aud": "test-project",
                    "auth_time": now, "sub": "uid-y", "iat": now, "exp": now + 3600,
                    "email": ADMIN, "email_verified": False}, KEY, algorithm="RS256", headers={"kid": "t"})
    assert client.get("/api/admin/metrics", headers={"Authorization": f"Bearer {t}"}).status_code in (401, 403)


def test_removed_unmetered_sync_endpoints_are_gone(client):
    member = token(MEMBER, int(time.time()) - 10)
    for path in ("/api/repos/sync", "/api/contributions/sync"):
        assert client.post(path, headers=member).status_code in (404, 405), path


@pytest.mark.parametrize("billing", [True, False])
def test_inline_sync_uses_the_callers_plan(client, monkeypatch, billing):
    monkeypatch.setattr(config, "BILLING_ENABLED", billing)
    from test_tenancy import make_connected_user
    from app.billing import plans
    uid = make_connected_user(f"uid-{MEMBER}", MEMBER, 7, "member", plan="free")
    # This week's Free allowance is used up.
    database.get_db()["users"].update_one(
        {"_id": uid}, {"$set": {"manual_syncs": {"period": plans._period("week", None), "count": 5}}})
    r = client.post("/api/sync", headers=token(MEMBER, int(time.time()) - 10))
    assert r.status_code == 429 and r.json()["detail"]["code"] == "sync_limit"


def test_admin_cannot_reset_another_admins_password(client, monkeypatch):
    monkeypatch.setattr(access, "ADMIN_EMAILS", {ADMIN, ADMIN2})
    database.get_db()["users"].insert_one({"email": ADMIN2, "firebase_uid": "uid-2"})
    database.get_db()["users"].insert_one({"email": MEMBER, "firebase_uid": f"uid-{MEMBER}"})
    calls = []
    monkeypatch.setattr(firebase_admin, "set_password", lambda uid, pw: calls.append(uid))
    h = token(ADMIN, int(time.time()) - 10)
    r = client.put(f"/api/admin/members/{ADMIN2}/password", headers=h, json={"password": "a-long-password-1"})
    assert r.status_code == 403 and calls == []
    r = client.put(f"/api/admin/members/{MEMBER.upper()}/password", headers=h, json={"password": "a-long-password-1"})
    assert r.status_code == 200 and calls == [f"uid-{MEMBER}"]


def test_razorpay_verify_rejects_malformed_ids(client, monkeypatch):
    monkeypatch.setattr(config, "BILLING_ENABLED", True)
    h = token(MEMBER, int(time.time()) - 10)
    r = client.post("/api/billing/razorpay/verify", headers=h, json={
        "razorpay_payment_id": "pay_1\"}{$ne", "razorpay_subscription_id": "sub_1", "razorpay_signature": "0" * 64})
    assert r.status_code == 422


def test_errors_do_not_leak_internal_details(client, monkeypatch):
    from test_tenancy import make_connected_user
    make_connected_user(f"uid-{MEMBER}", MEMBER, 7, "member")

    def boom():
        raise RuntimeError("mongodb+srv://user:secret@cluster")
    monkeypatch.setattr(repo_service, "get_overview", boom)
    r = client.get("/api/repos/overview", headers=token(MEMBER, int(time.time()) - 10))
    assert r.status_code == 500 and "secret" not in r.text


def test_rate_limit_counts_per_key():
    assert [access.allow("k", 2, 3600) for _ in range(3)] == [True, True, False]
    assert access.allow("other", 2, 3600)


# ── Metrics ───────────────────────────────────────────────────────────────────

def test_metrics_count_sessions_and_time_once_across_devices(client, monkeypatch):
    clock = {"now": datetime(2026, 11, 2, 10, 0, tzinfo=timezone.utc)}
    monkeypatch.setattr(s, "_now", lambda: clock["now"])
    signed = int(clock["now"].timestamp()) - 5
    fresh = int(time.time()) - 10  # issued now (the clock above only moves the server's)
    laptop = token(MEMBER, signed, fresh, device="laptop-0001")
    phone = token(MEMBER, signed + 1, fresh, device="phone-00001")
    for minute in range(0, 10, 1):  # 10 minutes on two devices at once
        clock["now"] = datetime(2026, 11, 2, 10, minute, tzinfo=timezone.utc)
        client.get("/api/auth/me", headers=laptop)
        client.get("/api/auth/me", headers=phone)
    clock["now"] = datetime(2026, 11, 3, 9, 0, tzinfo=timezone.utc)
    client.get("/api/auth/me", headers=laptop)

    m = client.get("/api/admin/metrics", headers=token(ADMIN, int(time.time()) - 10)).json()
    me = next(p for p in m["people"] if p["email"] == MEMBER)
    assert me["sessions"] == 2 and me["minutes"] == 12 and me["active_days"] == 2
    assert m["usage"]["people_used"] == 1  # the admin is left out by default
    assert m["usage"]["minutes"] == 12 and m["usage"]["sessions"] == 2
    assert m["usage"]["avg_session_minutes"] == 6
    assert m["accounts"]["total"] == 1
    with_admins = client.get("/api/admin/metrics?include_admins=true",
                             headers=token(ADMIN, int(time.time()) - 10)).json()
    assert with_admins["usage"]["people_used"] == 2


def test_metrics_backfill_from_stored_activity_and_sessions(client):
    db = database.get_db()
    db["activity"].insert_many([
        {"_id": "u1:2026-06-01", "uid": "u1", "email": "old@example.com", "day": "2026-06-01", "slots": [1, 2, 3]},
        {"_id": "u1:2026-06-02", "uid": "u1", "email": "old@example.com", "day": "2026-06-02", "slots": [5]},
    ])
    db["sessions"].insert_many([
        {"_id": "u1:1", "uid": "u1", "email": "old@example.com", "first_seen_at": datetime(2026, 6, 1, tzinfo=timezone.utc)},
        {"_id": "u1:2", "uid": "u1", "email": "old@example.com", "ended_by": "replaced"},
    ])
    m = client.get("/api/admin/metrics", headers=token(ADMIN, int(time.time()) - 10)).json()
    old = next(p for p in m["people"] if p["email"] == "old@example.com")
    assert (old["minutes"], old["active_days"], old["sessions"], old["has_account"]) == (8, 2, 1, False)
    assert m["counting_since"].startswith("2026-06-01")
    # Runs once: later requests don't add it again.
    m = client.get("/api/admin/metrics", headers=token(ADMIN, int(time.time()) - 10)).json()
    assert next(p for p in m["people"] if p["email"] == "old@example.com")["minutes"] == 8


def _request(headers: dict, peer: str = "203.0.113.9"):
    from starlette.requests import Request

    return Request({"type": "http", "client": (peer, 0),
                    "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()]})


def test_client_ip_trusts_only_the_frontend_when_a_proxy_secret_is_set(monkeypatch):
    monkeypatch.setattr(s, "PROXY_SECRET", "proxy-secret-value")
    via_frontend = {"X-Proxy-Secret": "proxy-secret-value", "X-Client-IP": "198.51.100.7"}
    assert s.client_ip(_request(via_frontend)) == "198.51.100.7"
    # A direct caller can't pick its IP, with a forged header or a wrong secret.
    assert s.client_ip(_request({"X-Forwarded-For": "1.2.3.4"})) == "203.0.113.9"
    assert s.client_ip(_request({"X-Proxy-Secret": "guess", "X-Client-IP": "1.2.3.4"})) == "203.0.113.9"


def test_client_ip_without_a_proxy_secret_reads_forwarded_for(monkeypatch):
    monkeypatch.setattr(s, "PROXY_SECRET", "")
    assert s.client_ip(_request({"X-Forwarded-For": "1.2.3.4, 10.0.0.1"})) == "1.2.3.4"
    assert s.client_ip(_request({})) == "203.0.113.9"
