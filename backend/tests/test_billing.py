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


def test_due_when_older_than_the_plan_interval():
    free = users().find_one({"_id": make_connected_user("u1", "a@x.com", 1, "alice")})
    assert plans.is_due(free, at(2026, 12, 5, 9))  # never synced
    synced_at(free["_id"], at(2026, 12, 4, 0, 0))
    assert not plans.is_due(free, at(2026, 12, 5, 22))
    assert plans.is_due(free, at(2026, 12, 6))      # 48 hours (less the 30-min slack)

    pro_id = make_connected_user("u2", "b@x.com", 2, "bob")
    users().update_one({"_id": pro_id}, {"$set": {"billing": {"status": "active"}}})
    synced_at(pro_id, at(2026, 12, 5, 0, 0))
    assert not plans.is_due(users().find_one({"_id": pro_id}), at(2026, 12, 5, 20))
    assert plans.is_due(users().find_one({"_id": pro_id}), at(2026, 12, 6))

    users().update_one({"_id": pro_id}, {"$set": {"billing.plan": "pro_max"}})
    assert not plans.is_due(users().find_one({"_id": pro_id}), at(2026, 12, 5, 20))  # 24 h, like Pro
    assert plans.is_due(users().find_one({"_id": pro_id}), at(2026, 12, 6))


# ── Sync now: 5 a week on Free, 3 a day on Pro, unlimited on Pro Max ────────

IST = timezone(timedelta(hours=5, minutes=30))


def _jobs_done():
    database.get_db()["sync_jobs"].update_many({}, {"$set": {"status": "done"}})


def _sync_info(client):
    return client.get("/api/auth/me", headers=h("u1", "a@x.com")).json()["billing"]["sync"]


def test_free_user_gets_five_syncs_a_week(client, setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    synced(uid, timedelta(hours=2))
    info = _sync_info(client)
    assert (info["manual_limit"], info["manual_window"], info["manual_left"]) == (5, "week", 5)
    assert info["manual_blocked"] is None
    # Resets next Monday at 00:00 IST.
    reset = datetime.fromisoformat(info["manual_resets_at"]).astimezone(IST)
    assert reset.weekday() == 0 and (reset.hour, reset.minute) == (0, 0)
    assert timedelta(0) < reset - datetime.now(timezone.utc) <= timedelta(days=7)

    for left in (4, 3, 2, 1, 0):
        assert client.post("/api/github/sync", headers=h("u1", "a@x.com")).status_code == 202
        _jobs_done()
        assert _sync_info(client)["manual_left"] == left
    r = client.post("/api/github/sync", headers=h("u1", "a@x.com"))
    assert r.status_code == 429 and r.json()["detail"]["code"] == "sync_limit"
    msg = r.json()["detail"]["message"]
    assert "this week's 5" in msg and "Pro gets 3 a day" in msg
    assert len(setup) == 5
    assert _sync_info(client)["manual_blocked"]["code"] == "sync_limit"
    # The inline endpoint is held to the same count.
    assert client.post("/api/sync", headers=h("u1", "a@x.com")).status_code == 429

    # Last week's count doesn't carry over.
    users().update_one({"_id": uid}, {"$set": {"manual_syncs.period": "week:2000-01-03"}})
    assert client.post("/api/github/sync", headers=h("u1", "a@x.com")).status_code == 202
    assert users().find_one({"_id": uid})["manual_syncs"]["count"] == 1


def test_the_week_runs_monday_to_sunday_in_ist():
    free = {"email": "a@x.com"}
    # Monday 7 Dec 2026 00:00 IST is Sunday 6 Dec 18:30 UTC.
    sun_late = datetime(2026, 12, 6, 18, 29, tzinfo=timezone.utc)   # Sun 23:59 IST
    mon = datetime(2026, 12, 6, 18, 30, tzinfo=timezone.utc)        # Mon 00:00 IST
    next_sun = datetime(2026, 12, 13, 18, 29, tzinfo=timezone.utc)  # Sun 23:59 IST
    next_mon = datetime(2026, 12, 13, 18, 30, tzinfo=timezone.utc)
    assert plans._period("week", sun_late) == "week:2026-11-30"
    assert plans._period("week", mon) == plans._period("week", next_sun) == "week:2026-12-07"
    assert plans._period("week", next_mon) == "week:2026-12-14"
    assert plans.manual_resets_at(free, mon) == plans.manual_resets_at(free, next_sun) == next_mon
    # Across a year end.
    assert plans._period("week", datetime(2027, 1, 2, 12, tzinfo=timezone.utc)) == "week:2026-12-28"
    # A day on Pro.
    pro = {"email": "a@x.com", "billing": {"status": "active"}}
    assert plans._period("day", sun_late) == "2026-12-06"
    assert plans.manual_resets_at(pro, sun_late) == mon


def test_counts_within_the_week_and_from_an_older_record(setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    mon = datetime(2026, 12, 7, 3, tzinfo=timezone.utc)
    user = lambda: users().find_one({"_id": uid})  # noqa: E731
    # A count stored before weekly allowances (keyed by day) is a fresh start.
    users().update_one({"_id": uid}, {"$set": {"manual_syncs": {"day": "2026-12-07", "count": 3}}})
    assert plans.manual_syncs_left(user(), mon) == 5
    for day in range(5):  # one a day, Monday to Friday
        assert plans.count_manual_sync(user(), mon + timedelta(days=day))
    assert plans.manual_syncs_left(user(), mon + timedelta(days=6)) == 0
    assert not plans.count_manual_sync(user(), mon + timedelta(days=6))      # Sunday: none left
    assert plans.sync_now_blocked(user(), mon + timedelta(days=6))["code"] == "sync_limit"
    assert plans.count_manual_sync(user(), mon + timedelta(days=7))          # next Monday
    assert plans.manual_syncs_left(user(), mon + timedelta(days=7)) == 4
    # A refund gives the press back in the same week only.
    plans.refund_manual_sync(user(), mon + timedelta(days=7))
    assert plans.manual_syncs_left(user(), mon + timedelta(days=7)) == 5
    plans.refund_manual_sync(user(), mon + timedelta(days=7))  # never below zero
    assert user()["manual_syncs"]["count"] == 0


def test_presses_at_once_cant_pass_the_weekly_cap(setup):
    from concurrent.futures import ThreadPoolExecutor

    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    user = users().find_one({"_id": uid})
    with ThreadPoolExecutor(max_workers=12) as pool:
        results = list(pool.map(lambda _: plans.count_manual_sync(user), range(12)))
    assert results.count(True) == 5
    assert users().find_one({"_id": uid})["manual_syncs"]["count"] == 5


def test_changing_plan_starts_that_plans_count(setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    now = datetime(2026, 12, 9, 6, tzinfo=timezone.utc)
    for _ in range(5):
        assert plans.count_manual_sync(users().find_one({"_id": uid}), now)
    assert plans.manual_syncs_left(users().find_one({"_id": uid}), now) == 0
    users().update_one({"_id": uid}, {"$set": {"billing": {"status": "active"}}})  # upgrades to Pro
    pro = users().find_one({"_id": uid})
    assert plans.manual_syncs_left(pro, now) == 3
    assert "today's 3" not in (plans.sync_now_blocked(pro, now) or {}).get("message", "")


def test_a_plan_without_sync_now_is_refused(client, setup, monkeypatch):
    monkeypatch.setitem(plans.LIMITS, plans.FREE, {**plans.LIMITS[plans.FREE], "manual_syncs": 0})
    make_connected_user("u1", "a@x.com", 1, "alice")
    r = client.post("/api/github/sync", headers=h("u1", "a@x.com"))
    assert r.status_code == 429 and r.json()["detail"]["code"] == "sync_not_in_plan"
    assert setup == []


def test_pro_user_gets_three_syncs_a_day(client, setup):
    uid = make_connected_user("u1", "a@x.com", 1, "alice")
    users().update_one({"_id": uid}, {"$set": {"billing": {"status": "active"}}})
    info = _sync_info(client)
    assert (info["manual_limit"], info["manual_window"]) == (3, "day")
    for left in (2, 1, 0):
        assert client.post("/api/github/sync", headers=h("u1", "a@x.com")).status_code == 202
        _jobs_done()
        assert _sync_info(client)["manual_left"] == left
    r = client.post("/api/github/sync", headers=h("u1", "a@x.com"))
    assert r.status_code == 429 and r.json()["detail"]["code"] == "sync_limit"
    assert "today's 3" in r.json()["detail"]["message"] and "Pro Max has no limit" in r.json()["detail"]["message"]
    assert len(setup) == 3

    # A new day starts the count again.
    users().update_one({"_id": uid}, {"$set": {"manual_syncs.period": "2000-01-01"}})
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
    assert _sync_info(client)["manual_left"] is None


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
    assert me["sync"]["manual_left"] is None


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
    synced(fresh, timedelta(minutes=5))  # synced just now: waits for its place
    make_connected_user("u2", "b@x.com", 2, "bob")  # never synced: due at once
    result = cron.dispatch()
    assert result["started"] == 1 and result["waiting"] == 0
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
    # The Free member has their own 5 a week, whatever the Pro member has.
    for _ in range(5):
        assert client.post("/api/github/sync", headers=h("u2", "b@x.com")).status_code == 202
        database_jobs.update_many({}, {"$set": {"status": "done"}})
    r = client.post("/api/github/sync", headers=h("u2", "b@x.com"))
    assert r.status_code == 429 and r.json()["detail"]["code"] == "sync_limit"
    assert client.post("/api/github/sync", headers=h("u1", "a@x.com")).status_code == 202


def test_follower_only_sync_does_not_delay_the_full_sync():
    pro_id = make_connected_user("u2", "b@x.com", 2, "bob")
    users().update_one({"_id": pro_id}, {"$set": {"billing": {"status": "active"}}})
    # Full sync a day ago, follower-only sync just now: the full sync is still due.
    database.get_db()["meta"].update_one(
        {"_id": f"sync:{pro_id}"},
        {"$set": {"last_full_sync_at": at(2026, 12, 4, 12), "last_sync_at": at(2026, 12, 5, 12, 5)}}, upsert=True)
    assert plans.is_due(users().find_one({"_id": pro_id}), at(2026, 12, 5, 12, 10))
    synced_at(pro_id, at(2026, 12, 5, 12, 20))
    assert not plans.is_due(users().find_one({"_id": pro_id}), at(2026, 12, 5, 13))