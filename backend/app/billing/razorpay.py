"""Razorpay: Subscriptions paid through Razorpay Checkout (UPI Autopay, cards,
netbanking), payment verification, and webhooks.

Flow: the API creates a subscription for the plan; the browser opens Razorpay
Checkout with its id; on success Checkout hands the browser a signed reply, which
the API verifies and then reads the subscription back from Razorpay. Webhooks keep
it current afterwards (renewals, failed charges, cancellation).

Razorpay setup (Dashboard):
  1. Account & Settings → API Keys → RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET
  2. Subscriptions → Plans → a monthly plan → RAZORPAY_PLAN_ID
  3. Account & Settings → Webhooks → URL <API>/api/billing/webhooks/razorpay, a
     secret of your choosing → RAZORPAY_WEBHOOK_SECRET, and the subscription.*
     events (activated, charged, pending, halted, cancelled, completed, paused,
     resumed, updated)
"""

import hashlib
import hmac
import logging

import requests

from .. import config
from . import BillingError
from .service import apply_subscription, from_timestamp, to_object_id

log = logging.getLogger(__name__)

API = "https://api.razorpay.com/v1"

_STATUS = {
    "created": "incomplete",
    "authenticated": "active",
    "active": "active",
    "pending": "past_due",
    "halted": "canceled",
    "cancelled": "canceled",
    "completed": "canceled",
    "expired": "canceled",
    "paused": "canceled",
}


def _call(method: str, path: str, json: dict | None = None) -> dict:
    if not (config.RAZORPAY_KEY_ID and config.RAZORPAY_KEY_SECRET):
        raise BillingError(400, "provider_unavailable", "Payments through Razorpay aren't set up.")
    try:
        r = requests.request(method, f"{API}{path}", json=json,
                             auth=(config.RAZORPAY_KEY_ID, config.RAZORPAY_KEY_SECRET), timeout=15)
    except requests.RequestException:
        raise BillingError(503, "provider_unreachable", "Couldn't reach Razorpay. Please try again.")
    if r.status_code >= 400:
        log.error("Razorpay %s %s failed: %s %s", method, path, r.status_code, r.text[:500])
        raise BillingError(502, "provider_error", "Razorpay couldn't process that. Please try again.")
    return r.json()


def start_checkout(user: dict) -> dict:
    """Create a subscription; the browser opens Razorpay Checkout with what's returned."""
    if not config.RAZORPAY_PLAN_ID:
        raise BillingError(400, "provider_unavailable", "Payments through Razorpay aren't set up.")
    sub = _call("POST", "/subscriptions", {
        "plan_id": config.RAZORPAY_PLAN_ID,
        "total_count": config.RAZORPAY_TOTAL_COUNT,
        "customer_notify": 1,
        "notes": {"user_id": str(user["_id"])},
    })
    return {
        "provider": "razorpay",
        "key_id": config.RAZORPAY_KEY_ID,
        "subscription_id": sub["id"],
        "email": user.get("email", ""),
        "name": user.get("name", ""),
    }


def verify_checkout(user: dict, payment_id: str, subscription_id: str, signature: str) -> None:
    """Checkout's success reply is signed with the key secret over
    "<payment id>|<subscription id>"; the subscription must also be this user's."""
    expected = hmac.new(config.RAZORPAY_KEY_SECRET.encode(),
                        f"{payment_id}|{subscription_id}".encode(), hashlib.sha256).hexdigest()
    if not config.RAZORPAY_KEY_SECRET or not hmac.compare_digest(expected, signature or ""):
        raise BillingError(400, "payment_unverified", "We couldn't verify that payment.")
    sub = _call("GET", f"/subscriptions/{subscription_id}")
    if (sub.get("notes") or {}).get("user_id") != str(user["_id"]):
        raise BillingError(403, "not_your_subscription", "That subscription belongs to another account.")
    _apply(sub)


def cancel(user: dict) -> None:
    """Cancel at the end of the current billing cycle (Pro until then)."""
    b = user.get("billing") or {}
    sub = _call("POST", f"/subscriptions/{b['subscription_id']}/cancel", {"cancel_at_cycle_end": 1})
    _apply(sub, cancel_at_period_end=True)


# ── Webhooks ─────────────────────────────────────────────────────────────────

def verify_signature(payload: bytes, signature: str, secret: str) -> bool:
    """X-Razorpay-Signature: hex HMAC-SHA256 of the raw body with the webhook secret."""
    if not secret or not signature:
        return False
    expected = hmac.new(secret.encode(), payload, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)


def handle_event(event: dict) -> None:
    if not str(event.get("event", "")).startswith("subscription."):
        return
    entity = (((event.get("payload") or {}).get("subscription") or {}).get("entity") or {})
    if entity.get("id"):
        # Re-read: events arrive in no guaranteed order, the API is always current.
        _apply(_call("GET", f"/subscriptions/{entity['id']}"))


def _apply(sub: dict, cancel_at_period_end: bool | None = None) -> None:
    user_id = to_object_id((sub.get("notes") or {}).get("user_id"))
    if user_id is None:
        log.warning("Razorpay subscription %s names no GitPulse user; ignored.", sub.get("id"))
        return
    apply_subscription(user_id, {
        "provider": "razorpay",
        "subscription_id": sub["id"],
        "customer_id": sub.get("customer_id"),
        "status": _STATUS.get(sub.get("status"), "incomplete"),
        "provider_status": sub.get("status"),
        "current_period_end": from_timestamp(sub.get("current_end") or sub.get("ended_at")),
        "cancel_at_period_end": cancel_at_period_end,
    })
