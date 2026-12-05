"""Stripe: Checkout for new subscriptions, the Billing Portal, and webhooks.

Talks to Stripe's REST API with `requests` rather than the stripe SDK: four calls
and one signature check don't justify another dependency in the Lambda package.

Stripe setup (Dashboard):
  1. Product catalogue → a product per tier, each with a recurring Price →
     STRIPE_PRICE_ID (Pro) and STRIPE_PRICE_ID_PRO_MAX (Pro Max)
  2. Developers → API keys → secret key → STRIPE_SECRET_KEY
  3. Developers → Webhooks → endpoint <API>/api/billing/webhooks/stripe, events
     checkout.session.completed and customer.subscription.created / .updated /
     .deleted → its signing secret → STRIPE_WEBHOOK_SECRET
  4. Settings → Billing → Customer portal → activate (for "Manage payment")

Switching tier changes the existing subscription's price in place, prorated, so
nobody pays twice for the same months.
"""

import hashlib
import hmac
import logging
import time

import requests

from .. import config
from . import BillingError
from .service import apply_subscription, from_timestamp, to_object_id, user_for_stripe_customer

log = logging.getLogger(__name__)

API = "https://api.stripe.com/v1"
# How old a signed webhook may be (Stripe's own default).
_TOLERANCE_SECONDS = 300

_STATUS = {
    "active": "active",
    "trialing": "active",
    "past_due": "past_due",
    "unpaid": "canceled",
    "canceled": "canceled",
    "incomplete": "incomplete",
    "incomplete_expired": "canceled",
    "paused": "canceled",
}


def _call(method: str, path: str, data: dict | None = None) -> dict:
    if not config.STRIPE_SECRET_KEY:
        raise BillingError(400, "provider_unavailable", "Card payments through Stripe aren't set up.")
    try:
        r = requests.request(method, f"{API}{path}", data=data, auth=(config.STRIPE_SECRET_KEY, ""), timeout=15)
    except requests.RequestException:
        raise BillingError(503, "provider_unreachable", "Couldn't reach Stripe. Please try again.")
    if r.status_code >= 400:
        log.error("Stripe %s %s failed: %s %s", method, path, r.status_code, r.text[:500])
        raise BillingError(502, "provider_error", "Stripe couldn't process that. Please try again.")
    return r.json()


def price_for(plan: str) -> str:
    return config.STRIPE_PRICE_ID_PRO_MAX if plan == "pro_max" else config.STRIPE_PRICE_ID


def plan_for(price_id: str | None) -> str:
    if price_id and price_id == config.STRIPE_PRICE_ID_PRO_MAX:
        return "pro_max"
    return "pro"


def start_checkout(user: dict, plan: str = "pro") -> dict:
    """A Stripe-hosted Checkout page for a Pro or Pro Max subscription."""
    price = price_for(plan)
    if not price:
        raise BillingError(400, "provider_unavailable", "Card payments through Stripe aren't set up.")
    uid = str(user["_id"])
    data = {
        "mode": "subscription",
        "line_items[0][price]": price,
        "line_items[0][quantity]": 1,
        "client_reference_id": uid,
        "metadata[user_id]": uid,
        # Carried onto the subscription, so every later event names its user.
        "subscription_data[metadata][user_id]": uid,
        "allow_promotion_codes": "true",
        "success_url": f"{config.APP_URL}/billing?checkout=success",
        "cancel_url": f"{config.APP_URL}/billing?checkout=canceled",
    }
    customer = ((user.get("billing") or {}).get("customer_id")
                if (user.get("billing") or {}).get("provider") == "stripe" else None)
    if customer:
        data["customer"] = customer
    elif user.get("email"):
        data["customer_email"] = user["email"]
    session = _call("POST", "/checkout/sessions", data)
    return {"provider": "stripe", "url": session["url"]}


def portal(user: dict) -> dict:
    b = user.get("billing") or {}
    if b.get("provider") != "stripe" or not b.get("customer_id"):
        raise BillingError(400, "no_stripe_customer", "There's no Stripe subscription to manage.")
    session = _call("POST", "/billing_portal/sessions", {
        "customer": b["customer_id"],
        "return_url": f"{config.APP_URL}/billing",
    })
    return {"url": session["url"]}


def change_plan(user: dict, plan: str) -> None:
    """Move the subscription to the other tier now, prorated."""
    b = user.get("billing") or {}
    price = price_for(plan)
    if not price:
        raise BillingError(400, "provider_unavailable", "That plan isn't available through Stripe yet.")
    sub = _call("GET", f"/subscriptions/{b['subscription_id']}")
    item = ((sub.get("items") or {}).get("data") or [{}])[0]
    sub = _call("POST", f"/subscriptions/{b['subscription_id']}", {
        "items[0][id]": item.get("id"),
        "items[0][price]": price,
        "proration_behavior": "create_prorations",
        # Switching tier also takes back a scheduled cancellation.
        "cancel_at_period_end": "false",
    })
    _apply(sub, user["_id"])


def cancel(user: dict) -> None:
    """Cancel at the end of the paid period (Pro until then)."""
    b = user.get("billing") or {}
    sub = _call("POST", f"/subscriptions/{b['subscription_id']}", {"cancel_at_period_end": "true"})
    _apply(sub, user["_id"])


# ── Webhooks ─────────────────────────────────────────────────────────────────

def verify_signature(payload: bytes, header: str, secret: str, now: float | None = None) -> bool:
    """Stripe-Signature: t=<unix time>,v1=<hex HMAC-SHA256 of "<t>.<payload>">[,v1=...]"""
    if not secret or not header:
        return False
    parts = [p.split("=", 1) for p in header.split(",") if "=" in p]
    stamps = [v for k, v in parts if k == "t"]
    sigs = [v for k, v in parts if k == "v1"]
    if not stamps or not sigs or not stamps[0].isdigit():
        return False
    if abs((now or time.time()) - int(stamps[0])) > _TOLERANCE_SECONDS:
        return False
    expected = hmac.new(secret.encode(), stamps[0].encode() + b"." + payload, hashlib.sha256).hexdigest()
    return any(hmac.compare_digest(expected, s) for s in sigs)


def handle_event(event: dict) -> None:
    kind = event.get("type", "")
    obj = (event.get("data") or {}).get("object") or {}

    if kind == "checkout.session.completed":
        if obj.get("mode") != "subscription" or not obj.get("subscription"):
            return
        user_id = to_object_id(obj.get("client_reference_id"))
        _apply(_call("GET", f"/subscriptions/{obj['subscription']}"), user_id)
    elif kind.startswith("customer.subscription."):
        # Re-read: events arrive in no guaranteed order, the API is always current.
        _apply(_call("GET", f"/subscriptions/{obj['id']}"))


def _apply(sub: dict, user_id=None) -> None:
    user_id = (user_id or to_object_id((sub.get("metadata") or {}).get("user_id"))
               or user_for_stripe_customer(sub.get("customer")))
    if user_id is None:
        log.warning("Stripe subscription %s names no GitPulse user; ignored.", sub.get("id"))
        return
    items = ((sub.get("items") or {}).get("data") or [{}])
    # Newer Stripe API versions moved the period from the subscription to its items.
    period_end = sub.get("current_period_end") or items[0].get("current_period_end")
    apply_subscription(user_id, {
        "provider": "stripe",
        "subscription_id": sub["id"],
        "customer_id": sub.get("customer"),
        "status": _STATUS.get(sub.get("status"), "incomplete"),
        "provider_status": sub.get("status"),
        "current_period_end": from_timestamp(period_end),
        "cancel_at_period_end": bool(sub.get("cancel_at_period_end")),
        "plan": plan_for((items[0].get("price") or {}).get("id")),
    })
