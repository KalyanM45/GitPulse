"""Plans, payment-gateway signatures and webhooks, the Free plan's sync limits,
and the Lambda worker's scheduled dispatch.

The gateways are never called: each test stubs the module's `_call`.
"""

import hashlib
import hmac
import json
import time
from datetime import datetime, timedelta, timezone

import pytest

from app import config, cron, database
from app.billing import plans, service
from app.billing import razorpay as rzp
from app.billing import stripe as stp
from app.services import sync_runner

from test_tenancy import client, h, make_connected_user, setup  # noqa: F401  (fixtures)

NOW = datetime.now(timezone.utc)


@pytest.fixture(autouse=True)
def billing_on(monkeypatch):
    monkeypatch.setattr(config, "BILLING_ENABLED", True)
    monkeypatch.setattr(config, "STRIPE_SECRET_KEY", "sk_test")
    monkeypatch.setattr(config, "STRIPE_PRICE_ID", "price_1")
    monkeypatch.setattr(config, "STRIPE_WEBHOOK_SECRET", "whsec_1")
    monkeypatch.setattr(config, "RAZORPAY_KEY_ID", "rzp_key")
    monkeypatch.setattr(config, "RAZORPAY_KEY_SECRET", "rzp_secret")
    monkeypatch.setattr(config, "RAZORPAY_PLAN_ID", "plan_1")
    monkeypatch.setattr(config, "STRIPE_PRICE_ID_PRO_MAX", "price_max")
    monkeypatch.setattr(config, "RAZORPAY_PLAN_ID_PRO_MAX", "plan_max")
    monkeypatch.setattr(config, "RAZORPAY_WEBHOOK_SECRET", "rzp_whsec")


def users():
    return database.get_db()["users"]


def synced(user_id, ago: timedelta):
    database.get_db()["meta"].update_one({"_id": f"sync:{user_id}"},
                                        {"$set": {"last_sync_at": NOW - ago, "last_full_sync_at": NOW - ago}}, upsert=True)


# ── Plans ─────────────────────────────────────────────────────────────────────

def test_who_is_pro(monkeypatch):
    free = {"email": "a@x.com"}
    assert not plans.is_pro(free)
    assert plans.is_pro({"email": "admin@example.com"})
    assert plans.is_pro({"email": "a@x.com", "billing": {"status": "active"}})
    assert plans.is_pro({"email": "a@x.com", "billing": {"status": "past_due"}})
    assert plans.is_pro({"email": "a@x.com", "billing": {"status": "canceled",
                                                         "current_period_end": NOW + timedelta(days=3)}})
    assert not plans.is_pro({"email": "a@x.com", "billing": {"status": "canceled",
                                                             "current_period_end": NOW - timedelta(days=1)}})
    assert not plans.is_pro({"email": "a@x.com", "billing": {"status": "incomplete"}})
    # Billing off: nothing can be bought, but plans still apply. New people are
    # Free; only an admin's grant (or being an admin) gives a paid plan.
    monkeypatch.setattr(config, "BILLING_ENABLED", False)
    assert not plans.is_pro(free)
    assert plans.plan_of({"email": "a@x.com", "pro_granted": True, "granted_plan": "pro_max"}) == plans.PRO_MAX
    assert plans.plan_of({"email": "admin@example.com"}) == plans.PRO_MAX


def at(y, mo, d, hh=0, mm=0):
    return datetime(y, mo, d, hh, mm, tzinfo=timezone.utc)


def synced_at(user_id, when: datetime):
    database.get_db()["meta"].update_one({"_id": f"sync:{user_id}"},
                                        {"$set": {"last_sync_at": when, "last_full_sync_at": when}}, upsert=True)


def test_plan_tiers():
    assert plans.plan_of({"email": "a@x.com"}) == "free"
    assert plans.plan_of({"email": "admin@example.com"}) == "pro_max"
    assert plans.plan_of({"email": "a@x.com", "billing": {"status": "active"}}) == "pro"
    assert plans.plan_of({"email": "a@x.com", "billing": {"status": "active", "plan": "pro_max"}}) == "pro_max"
    assert plans.plan_of({"email": "a@x.com", "pro_granted": True}) == "pro"
    assert plans.plan_of({"email": "a@x.com", "pro_granted": True, "granted_plan": "pro_max"}) == "pro_max"
    # A grant and a subscription: the better of the two.
    assert plans.plan_of({"email": "a@x.com", "pro_granted": True,
                          "billing": {"status": "active", "plan": "pro_max"}}) == "pro_max"
    # An expired Pro Max subscription gives nothing.
    assert plans.plan_of({"email": "a@x.com", "billing": {"status": "canceled", "plan": "pro_max",
                                                          "current_period_end": NOW - timedelta(days=1)}}) == "free"


def test_schedule_slots():
    # Free: 00:00 UTC on even dates; 30th → 2nd across a 31-day month.
    assert plans.last_slot("free", at(2026, 12, 5, 13)) == at(2026, 12, 4)
    assert plans.next_slot("free", at(2026, 12, 5, 13)) == at(2026, 12, 6)
    assert plans.last_slot("free", at(2026, 12, 6)) == at(2026, 12, 6)
    assert plans.next_slot("free", at(2026, 12, 30, 1)) == at(2027, 1, 2)
    assert plans.last_slot("free", at(2027, 1, 1, 9)) == at(2026, 12, 30)
    # Pro: 00:00 and 12:00 UTC.
    assert plans.last_slot("pro", at(2026, 12, 5, 11, 59)) == at(2026, 12, 5)
    assert plans.last_slot("pro", at(2026, 12, 5, 12)) == at(2026, 12, 5, 12)
    assert plans.next_slot("pro", at(2026, 12, 5, 13)) == at(2026, 12, 6)
    # Pro Max: every 2 hours on the hour.
    assert plans.last_slot("pro_max", at(2026, 12, 5, 13, 40)) == at(2026, 12, 5, 12)
    assert plans.next_slot("pro_max", at(2026, 12, 5, 23, 10)) == at(2026, 12, 6)


def test_scheduled_sync_due_by_plan():
    free = users().find_one({"_id": make_connected_user("u1", "a@x.com", 1, "alice")})
    assert plans.is_due(free, at(2026, 12, 5, 9))  # never synced
    synced_at(free["_id"], at(2026, 12, 4, 0, 8))   # the Dec 4 slot's sync
    assert not plans.is_due(free, at(2026, 12, 5, 22))
    assert plans.is_due(free, at(2026, 12, 6))       # the next even date
    synced_at(free["_id"], at(2026, 12, 5, 23, 45))  # synced just before the slot: counts for it
    assert not plans.is_due(free, at(2026, 12, 6))

    pro_id = make_connected_user("u2", "b@x.com", 2, "bob")
    users().update_one({"_id": pro_id}, {"$set": {"billing": {"status": "active"}}})
    pro = users().find_one({"_id": pro_id})
    synced_at(pro_id, at(2026, 12, 5, 0, 10))
    assert not plans.is_due(pro, at(2026, 12, 5, 10))
    assert plans.is_due(pro, at(2026, 12, 5, 12))

    users().update_one({"_id": pro_id}, {"$set": {"billing.plan": "pro_max"}})
    pmax = users().find_one({"_id": pro_id})
    synced_at(pro_id, at(2026, 12, 5, 12, 5))
    assert not plans.is_due(pmax, at(2026, 12, 5, 13))
    assert plans.is_due(pmax, at(2026, 12, 5, 14))


# ── Sync now: none on Free, 3 a day on Pro, unlimited on Pro Max ─────────────

def _jobs_done():
    database.get_db()["sync_jobs"].update_many({}, {"$set": {"status": "done"}})


def test_free_user_cannot_sync_now(client, setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    synced(uid, timedelta(hours=2))
    r = client.post("/api/github/sync", headers=h("u1", "a@x.com"))
    assert r.status_code == 429 and r.json()["detail"]["code"] == "sync_not_in_plan"
    assert "Upgrade to Pro" in r.json()["detail"]["message"]
    assert setup == []
    me = client.get("/api/auth/me", headers=h("u1", "a@x.com")).json()
    assert me["billing"]["plan"] == "free"
    assert me["billing"]["sync"]["manual_blocked"]["code"] == "sync_not_in_plan"
    assert me["billing"]["sync"]["next_scheduled_at"].endswith("T00:00:00+00:00")


def test_pro_user_gets_three_syncs_a_day(client, setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    users().update_one({"_id": uid}, {"$set": {"billing": {"status": "active"}}})
    for left in (2, 1, 0):
        assert client.post("/api/github/sync", headers=h("u1", "a@x.com")).status_code == 202
        _jobs_done()
        me = client.get("/api/auth/me", headers=h("u1", "a@x.com")).json()
        assert me["billing"]["sync"]["manual_left_today"] == left
    r = client.post("/api/github/sync", headers=h("u1", "a@x.com"))
    assert r.status_code == 429 and r.json()["detail"]["code"] == "sync_limit"
    assert len(setup) == 3

    # A new UTC day starts the count again.
    users().update_one({"_id": uid}, {"$set": {"manual_syncs.day": "2000-01-01"}})
    assert client.post("/api/github/sync", headers=h("u1", "a@x.com")).status_code == 202


def test_pressing_sync_while_one_runs_costs_nothing(client, setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    users().update_one({"_id": uid}, {"$set": {"billing": {"status": "active"}}})
    assert client.post("/api/github/sync", headers=h("u1", "a@x.com")).status_code == 202
    assert client.post("/api/github/sync", headers=h("u1", "a@x.com")).status_code == 409  # still running
    assert users().find_one({"_id": uid})["manual_syncs"]["count"] == 1


def test_pro_max_syncs_without_limit(client, setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    users().update_one({"_id": uid}, {"$set": {"billing": {"status": "active", "plan": "pro_max"}}})
    for _ in range(5):
        assert client.post("/api/github/sync", headers=h("u1", "a@x.com")).status_code == 202
        _jobs_done()
    me = client.get("/api/auth/me", headers=h("u1", "a@x.com")).json()
    assert me["billing"]["sync"]["manual_left_today"] is None


# ── Subscriptions ─────────────────────────────────────────────────────────────

def sub(status, sid="sub_1", **kw):
    return {"provider": "stripe", "subscription_id": sid, "customer_id": "cus_1", "status": status,
            "provider_status": status, "current_period_end": NOW + timedelta(days=30),
            "cancel_at_period_end": False, **kw}


def test_stale_subscription_never_replaces_an_active_one():
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    assert service.apply_subscription(uid, sub("active", "sub_new"))
    # A late "incomplete" event about an abandoned checkout:
    assert not service.apply_subscription(uid, sub("incomplete", "sub_old"))
    assert users().find_one({"_id": uid})["billing"]["subscription_id"] == "sub_new"
    # The same subscription lapsing does apply:
    assert service.apply_subscription(uid, sub("canceled", "sub_new", current_period_end=NOW))
    assert users().find_one({"_id": uid})["billing"]["status"] == "canceled"


# ── Stripe ────────────────────────────────────────────────────────────────────

def stripe_header(payload: bytes, secret="whsec_1", t=None):
    t = t or int(time.time())
    sig = hmac.new(secret.encode(), f"{t}.".encode() + payload, hashlib.sha256).hexdigest()
    return f"t={t},v1={sig}"


def test_stripe_signature():
    body = b'{"x":1}'
    assert stp.verify_signature(body, stripe_header(body), "whsec_1")
    assert not stp.verify_signature(body, stripe_header(body, "other"), "whsec_1")
    assert not stp.verify_signature(b'{"x":2}', stripe_header(body), "whsec_1")
    assert not stp.verify_signature(body, stripe_header(body, t=int(time.time()) - 600), "whsec_1")
    assert not stp.verify_signature(body, "", "whsec_1")


def test_stripe_webhook_activates_pro(client, monkeypatch):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    end = int((NOW + timedelta(days=30)).timestamp())
    monkeypatch.setattr(stp, "_call", lambda m, p, d=None: {
        "id": "sub_9", "customer": "cus_9", "status": "active", "cancel_at_period_end": False,
        "metadata": {"user_id": str(uid)}, "items": {"data": [{"current_period_end": end}]},
    })
    event = json.dumps({"type": "customer.subscription.updated",
                        "data": {"object": {"id": "sub_9"}}}).encode()

    r = client.post("/api/billing/webhooks/stripe", content=event, headers={"stripe-signature": "t=1,v1=bad"})
    assert r.status_code == 400
    r = client.post("/api/billing/webhooks/stripe", content=event,
                    headers={"stripe-signature": stripe_header(event)})
    assert r.status_code == 200
    b = users().find_one({"_id": uid})["billing"]
    assert (b["status"], b["customer_id"]) == ("active", "cus_9")
    assert client.get("/api/billing", headers=h("u1", "a@x.com")).json()["plan"] == "pro"


def test_webhook_failure_asks_for_a_retry(client, monkeypatch):
    def down(*a, **k):
        raise RuntimeError("gateway down")
    monkeypatch.setattr(stp, "_call", down)
    event = json.dumps({"type": "customer.subscription.updated", "data": {"object": {"id": "s"}}}).encode()
    r = client.post("/api/billing/webhooks/stripe", content=event,
                    headers={"stripe-signature": stripe_header(event)})
    assert r.status_code == 500


def test_stripe_checkout(client, monkeypatch):
    make_connected_user("u1", "a@x.com", 1, "alice")
    sent = {}

    def fake(method, path, data=None):
        sent.update(data or {})
        return {"url": "https://checkout.stripe.com/c/1"}
    monkeypatch.setattr(stp, "_call", fake)
    r = client.post("/api/billing/checkout", json={"provider": "stripe"}, headers=h("u1", "a@x.com"))
    assert r.json() == {"provider": "stripe", "url": "https://checkout.stripe.com/c/1"}
    assert sent["line_items[0][price]"] == "price_1" and sent["customer_email"] == "a@x.com"


def test_checkout_refused_when_subscribed_or_disabled(client, monkeypatch):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    users().update_one({"_id": uid}, {"$set": {"billing": {"status": "active"}}})
    r = client.post("/api/billing/checkout", json={"provider": "stripe"}, headers=h("u1", "a@x.com"))
    assert r.status_code == 409
    monkeypatch.setattr(config, "BILLING_ENABLED", False)
    r = client.post("/api/billing/checkout", json={"provider": "stripe"}, headers=h("u1", "a@x.com"))
    assert r.status_code == 404


def test_pro_max_checkout_and_tier_from_price(client, monkeypatch):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    sent = {}

    def fake(method, path, data=None):
        sent.update(data or {})
        return {"url": "https://checkout.stripe.com/c/2"}
    monkeypatch.setattr(stp, "_call", fake)
    r = client.post("/api/billing/checkout", json={"provider": "stripe", "plan": "pro_max"},
                    headers=h("u1", "a@x.com"))
    assert r.status_code == 200 and sent["line_items[0][price]"] == "price_max"

    # The subscription that comes back is Pro Max because of its price.
    stp._apply({"id": "sub_9", "customer": "cus_9", "status": "active", "metadata": {"user_id": str(uid)},
                "items": {"data": [{"price": {"id": "price_max"}, "current_period_end": int(time.time()) + 86400}]}})
    me = client.get("/api/billing", headers=h("u1", "a@x.com")).json()
    assert me["plan"] == "pro_max" and me["subscription"]["plan"] == "pro_max"
    assert me["sync"]["manual_left_today"] is None


def test_switching_tier_with_stripe(client, monkeypatch):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    users().update_one({"_id": uid}, {"$set": {"billing": {
        "provider": "stripe", "subscription_id": "sub_1", "customer_id": "cus_1", "status": "active", "plan": "pro"}}})
    calls = []

    def fake(method, path, data=None):
        calls.append((method, path, data))
        price = (data or {}).get("items[0][price]", "price_1")
        return {"id": "sub_1", "customer": "cus_1", "status": "active", "metadata": {"user_id": str(uid)},
                "items": {"data": [{"id": "si_1", "price": {"id": price}}]}}
    monkeypatch.setattr(stp, "_call", fake)
    r = client.post("/api/billing/change-plan", json={"plan": "pro_max"}, headers=h("u1", "a@x.com"))
    assert r.status_code == 200 and r.json()["plan"] == "pro_max"
    update = calls[-1][2]
    assert update["items[0][id]"] == "si_1" and update["proration_behavior"] == "create_prorations"
    # Already there.
    assert client.post("/api/billing/change-plan", json={"plan": "pro_max"},
                       headers=h("u1", "a@x.com")).status_code == 409


def test_razorpay_tier_switch_refused_for_upi(client, monkeypatch):
    from app.billing import BillingError
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    users().update_one({"_id": uid}, {"$set": {"billing": {
        "provider": "razorpay", "subscription_id": "sub_r", "status": "active", "plan": "pro"}}})

    def refuse(method, path, json=None):
        raise BillingError(502, "provider_error", "nope")
    monkeypatch.setattr(rzp, "_call", refuse)
    r = client.post("/api/billing/change-plan", json={"plan": "pro_max"}, headers=h("u1", "a@x.com"))
    assert r.status_code == 409 and r.json()["detail"]["code"] == "change_not_supported"
    assert rzp.plan_for("plan_max") == "pro_max" and rzp.plan_for("plan_1") == "pro"


def test_admin_can_give_pro_max(client):
    from app import access
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    access.set_plan("a@x.com", "pro_max", "admin@x.com")
    assert plans.plan_of(users().find_one({"_id": uid})) == "pro_max"
    access.set_plan("a@x.com", "pro", "admin@x.com")
    assert plans.plan_of(users().find_one({"_id": uid})) == "pro"
    access.set_plan("a@x.com", "free", "admin@x.com")
    assert plans.plan_of(users().find_one({"_id": uid})) == "free"


# ── Razorpay ──────────────────────────────────────────────────────────────────

def test_razorpay_verify_checks_signature_and_owner(client, monkeypatch):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    other = make_connected_user("u2", "b@x.com", 2, "bob")
    owner = {"id": str(uid)}
    monkeypatch.setattr(rzp, "_call", lambda m, p, j=None: {
        "id": "sub_R", "status": "active", "current_end": int(NOW.timestamp()) + 86400 * 30,
        "notes": {"user_id": owner["id"]},
    })
    sig = hmac.new(b"rzp_secret", b"pay_1|sub_R", hashlib.sha256).hexdigest()
    body = {"razorpay_payment_id": "pay_1", "razorpay_subscription_id": "sub_R", "razorpay_signature": sig}

    bad = dict(body, razorpay_signature="0" * 64)
    assert client.post("/api/billing/razorpay/verify", json=bad, headers=h("u1", "a@x.com")).status_code == 400

    owner["id"] = str(other)  # someone else's subscription
    assert client.post("/api/billing/razorpay/verify", json=body, headers=h("u1", "a@x.com")).status_code == 403

    owner["id"] = str(uid)
    r = client.post("/api/billing/razorpay/verify", json=body, headers=h("u1", "a@x.com"))
    assert r.status_code == 200 and r.json()["plan"] == "pro"


def test_razorpay_webhook_and_cancel(client, monkeypatch):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    state = {"status": "active"}
    monkeypatch.setattr(rzp, "_call", lambda m, p, j=None: {
        "id": "sub_R", "status": state["status"], "current_end": int(NOW.timestamp()) + 86400 * 30,
        "notes": {"user_id": str(uid)},
    })
    event = json.dumps({"event": "subscription.activated",
                        "payload": {"subscription": {"entity": {"id": "sub_R"}}}}).encode()
    sig = hmac.new(b"rzp_whsec", event, hashlib.sha256).hexdigest()
    assert client.post("/api/billing/webhooks/razorpay", content=event,
                       headers={"x-razorpay-signature": "bad"}).status_code == 400
    assert client.post("/api/billing/webhooks/razorpay", content=event,
                       headers={"x-razorpay-signature": sig}).status_code == 200

    r = client.post("/api/billing/cancel", headers=h("u1", "a@x.com")).json()
    # Razorpay still reports "active" until the cycle ends; the cancellation is remembered.
    assert r["plan"] == "pro" and r["subscription"]["cancel_at_period_end"] is True
    assert client.post("/api/billing/webhooks/razorpay", content=event,
                       headers={"x-razorpay-signature": sig}).status_code == 200
    assert users().find_one({"_id": uid})["billing"]["cancel_at_period_end"] is True


# ── Lambda worker ─────────────────────────────────────────────────────────────

def test_dispatch_starts_only_due_syncs(monkeypatch, setup):
    monkeypatch.setattr(cron, "ensure_indexes", lambda: None)
    fresh = make_connected_user("u1", "a@x.com", 1, "alice")
    synced(fresh, timedelta(minutes=5))  # synced just now: not due at any hour
    make_connected_user("u2", "b@x.com", 2, "bob")  # never synced: due
    assert cron.dispatch() == {"started": 1, "not_due": 1, "already_running": 0}
    # Locally the sync runs on a background thread: give it a moment to start.
    import time
    deadline = time.time() + 3
    while not setup and time.time() < deadline:
        time.sleep(0.01)
    assert [t.github_login for t in setup] == ["bob"]


def test_worker_invoked_instead_of_a_thread(monkeypatch):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    sent = []
    monkeypatch.setattr(sync_runner, "SYNC_WORKER_FUNCTION", "gitpulse-worker")
    monkeypatch.setattr(sync_runner, "_invoke_worker", lambda t: sent.append(t.user_id))
    from app.github_account import tenant_for
    assert sync_runner.start_job(tenant_for(users().find_one({"_id": uid})))
    assert sent == [uid]
    assert sync_runner.job_status(uid)["status"] == "running"


def test_unconfigured_gateway_is_listed_as_coming_soon(client, monkeypatch):
    monkeypatch.setattr(config, "STRIPE_SECRET_KEY", "")
    make_connected_user("u1", "a@x.com", 1, "alice")
    providers = {p["id"]: p for p in client.get("/api/billing", headers=h("u1", "a@x.com")).json()["providers"]}
    assert providers["stripe"]["available"] is False and providers["stripe"]["price"]
    assert providers["razorpay"]["available"] is True
    r = client.post("/api/billing/checkout", json={"provider": "stripe"}, headers=h("u1", "a@x.com"))
    assert r.status_code == 400 and r.json()["detail"]["code"] == "provider_unavailable"


# ── Pro belongs to one person and one GitHub account ─────────────────────────

def _connect_as(client, monkeypatch, uid, email, gh_id, login):
    from app.routes import auth as auth_routes
    monkeypatch.setattr(auth_routes, "fetch_viewer",
                        lambda token: ({"id": gh_id, "login": login, "avatar_url": "a"}, {"repo", "read:user"}))
    r = client.post("/api/github/connect", json={"access_token": "gho_token_123456", "confirmed": True}, headers=h(uid, email))
    assert r.status_code == 200, r.text
    return r.json()


def _admin_unlink(email):
    """What scripts/link_github.py unlink does: the only way to switch GitHub accounts."""
    users().update_one({"email": email}, {"$unset": {"github_link": "", "github": ""}})


def test_pro_stays_with_its_github_account(client, monkeypatch, setup):
    from app import access
    _connect_as(client, monkeypatch, "u1", "a@x.com", 1, "alice")
    access.set_plan("a@x.com", "pro", "admin@x.com")
    assert client.get("/api/billing", headers=h("u1", "a@x.com")).json()["plan"] == "pro"

    # Someone else connecting the same GitHub account doesn't get Pro.
    me_b = _connect_as(client, monkeypatch, "u2", "b@x.com", 1, "alice")
    assert me_b["billing"]["plan"] == "free"

    # The Pro user switching (via an admin) to another GitHub account loses it there...
    _admin_unlink("a@x.com")
    me = _connect_as(client, monkeypatch, "u1", "a@x.com", 2, "alice-alt")
    assert me["billing"]["plan"] == "free" and me["billing"]["pro_on_other_github"]
    assert me["billing"]["pro_github_login"] == "alice"
    # ...and gets it back on the original one.
    _admin_unlink("a@x.com")
    assert _connect_as(client, monkeypatch, "u1", "a@x.com", 1, "alice")["billing"]["plan"] == "pro"


def test_pro_given_before_github_is_tied_to_the_first_connected(client, monkeypatch, setup):
    from app import access
    client.get("/api/auth/me", headers=h("u1", "a@x.com"))  # signs up, no GitHub yet
    access.set_plan("a@x.com", "pro", "admin@x.com")
    assert _connect_as(client, monkeypatch, "u1", "a@x.com", 5, "first")["billing"]["plan"] == "pro"
    _admin_unlink("a@x.com")
    assert _connect_as(client, monkeypatch, "u1", "a@x.com", 6, "second")["billing"]["plan"] == "free"


def test_paid_pro_is_tied_to_the_connected_github(client, monkeypatch, setup):
    from app.billing import service
    _connect_as(client, monkeypatch, "u1", "a@x.com", 1, "alice")
    uid = users().find_one({"email": "a@x.com"})["_id"]
    service.apply_subscription(uid, {"provider": "stripe", "subscription_id": "s1", "status": "active"})
    assert users().find_one({"_id": uid})["pro_github_id"] == 1
    _admin_unlink("a@x.com")
    assert _connect_as(client, monkeypatch, "u1", "a@x.com", 2, "other")["billing"]["plan"] == "free"


def test_shared_account_free_user_still_limited(client, monkeypatch, setup):
    from app import access
    _connect_as(client, monkeypatch, "u1", "a@x.com", 1, "alice")
    access.set_plan("a@x.com", "pro", "admin@x.com")
    _connect_as(client, monkeypatch, "u2", "b@x.com", 1, "alice")
    data_id = users().find_one({"email": "b@x.com"})["github"]["data_id"]
    synced(data_id, timedelta(hours=1))
    database_jobs = __import__("app.database", fromlist=["x"]).get_db()["sync_jobs"]
    database_jobs.update_many({}, {"$set": {"status": "done"}})
    assert client.post("/api/github/sync", headers=h("u2", "b@x.com")).status_code == 429
    assert client.post("/api/github/sync", headers=h("u1", "a@x.com")).status_code == 202


def test_follower_only_sync_does_not_delay_the_full_sync():
    pro_id = make_connected_user("u2", "b@x.com", 2, "bob")
    users().update_one({"_id": pro_id}, {"$set": {"billing": {"status": "active"}}})
    # Full sync before the 12:00 slot, follower-only sync just after it.
    database.get_db()["meta"].update_one(
        {"_id": f"sync:{pro_id}"},
        {"$set": {"last_full_sync_at": at(2026, 12, 5, 0, 5), "last_sync_at": at(2026, 12, 5, 12, 5)}}, upsert=True)
    assert plans.is_due(users().find_one({"_id": pro_id}), at(2026, 12, 5, 12, 10))
    synced_at(pro_id, at(2026, 12, 5, 12, 20))
    assert not plans.is_due(users().find_one({"_id": pro_id}), at(2026, 12, 5, 13))
