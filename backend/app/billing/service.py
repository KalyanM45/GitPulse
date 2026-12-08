"""The subscription stored on each user, and applying what the gateways report.

Each user document carries at most one subscription, under `billing`:

    provider               "stripe" | "razorpay"
    plan                   "pro" | "pro_max": the tier the subscription pays for
    subscription_id        the gateway's id
    customer_id            Stripe customer (reused for later checkouts and the portal)
    status                 normalized: active | past_due | canceled | incomplete
    provider_status        the gateway's own word for it, for support
    current_period_end     when the paid period ends
    cancel_at_period_end   cancelled, but Pro until current_period_end
    updated_at

Gateways report state in their own vocabulary and in no guaranteed order, so every
update is the subscription as just read back from the gateway's API (never a
webhook's possibly stale copy), mapped onto the fields above.
"""

import logging
from datetime import datetime, timezone

from bson import ObjectId
from bson.errors import InvalidId

from .. import config, database
from . import plans

log = logging.getLogger(__name__)


def _users():
    return database.get_db()["users"]


def to_object_id(value) -> ObjectId | None:
    try:
        return ObjectId(str(value))
    except (InvalidId, TypeError):
        return None


def from_timestamp(ts) -> datetime | None:
    return datetime.fromtimestamp(int(ts), timezone.utc) if ts else None


def apply_subscription(user_id: ObjectId, sub: dict) -> bool:
    """Store a gateway's subscription on its user. Returns whether it was stored.

    A different subscription never replaces one that still grants Pro with one that
    doesn't: a late event about an old, cancelled subscription (or an abandoned
    checkout) must not take Pro away from someone who has since paid.
    """
    user = _users().find_one({"_id": user_id}, {"billing": 1})
    if user is None:
        log.warning("Billing update for unknown user %s (%s %s); ignored.",
                    user_id, sub["provider"], sub["subscription_id"])
        return False

    current = user.get("billing") or {}
    same = current.get("subscription_id") == sub["subscription_id"]
    if current and not same and plans.billing_grants_pro(current) and not plans.billing_grants_pro(sub):
        log.info("Ignored %s subscription %s (%s): user %s holds an active one.",
                 sub["provider"], sub["subscription_id"], sub["status"], user_id)
        return False

    billing = dict(sub)
    # Razorpay doesn't report a scheduled cancellation; keep what we recorded.
    if billing.get("cancel_at_period_end") is None:
        billing["cancel_at_period_end"] = bool(same and current.get("cancel_at_period_end"))
    if billing["status"] == "canceled":
        billing["cancel_at_period_end"] = False
    if not billing.get("customer_id") and same:
        billing["customer_id"] = current.get("customer_id")
    billing["updated_at"] = datetime.now(timezone.utc)

    _users().update_one({"_id": user_id}, {"$set": {"billing": billing}})
    plans.bind_pro_github(user_id)
    log.info("User %s: %s subscription %s is %s (%s).", user_id, sub["provider"],
             sub["subscription_id"], billing["status"], sub.get("provider_status"))
    return True


def user_for_stripe_customer(customer_id: str) -> ObjectId | None:
    if not customer_id:
        return None
    doc = _users().find_one({"billing.customer_id": customer_id}, {"_id": 1})
    return doc["_id"] if doc else None


# ── What the app shows ───────────────────────────────────────────────────────

def available_providers() -> list[dict]:
    """Both gateways, always: one that isn't configured yet is shown as "coming soon".
    `plans` says which tiers each one can sell, and at what price."""
    rzp_keys = bool(config.RAZORPAY_KEY_ID and config.RAZORPAY_KEY_SECRET)
    stripe_key = bool(config.STRIPE_SECRET_KEY)
    rzp = {
        "pro": {"price": config.RAZORPAY_PRICE_LABEL, "available": rzp_keys and bool(config.RAZORPAY_PLAN_ID)},
        "pro_max": {"price": config.RAZORPAY_PRICE_LABEL_PRO_MAX,
                    "available": rzp_keys and bool(config.RAZORPAY_PLAN_ID_PRO_MAX)},
    }
    stp = {
        "pro": {"price": config.STRIPE_PRICE_LABEL, "available": stripe_key and bool(config.STRIPE_PRICE_ID)},
        "pro_max": {"price": config.STRIPE_PRICE_LABEL_PRO_MAX,
                    "available": stripe_key and bool(config.STRIPE_PRICE_ID_PRO_MAX)},
    }
    return [
        {"id": "razorpay", "label": "UPI, cards & netbanking", "region": "India",
         "price": rzp["pro"]["price"], "available": any(p["available"] for p in rzp.values()), "plans": rzp},
        {"id": "stripe", "label": "International cards", "region": "Outside India",
         "price": stp["pro"]["price"], "available": any(p["available"] for p in stp.values()), "plans": stp},
    ]


def _iso(dt) -> str | None:
    dt = plans._aware(dt)
    return dt.isoformat() if dt else None


def public_billing(user: dict) -> dict:
    b = user.get("billing") or {}
    plan = plans.plan_of(user)
    left = plans.manual_syncs_left(user)
    blocked = plans.sync_now_blocked(user)
    return {
        "enabled": config.BILLING_ENABLED,
        "plan": plan,
        # Given by an admin, without paying, and which tier.
        "granted": bool(user.get("pro_granted")),
        "granted_plan": plans.granted_plan(user) if user.get("pro_granted") else None,
        # The GitHub account their plan is tied to, and whether a different one is
        # connected now (then it's paused until they connect that one again).
        "pro_github_login": user.get("pro_github_login"),
        "pro_on_other_github": plans.pro_on_other_github(user),
        "subscription": {
            "provider": b.get("provider"),
            "plan": b.get("plan") or "pro",
            "status": b.get("status"),
            "current_period_end": _iso(b.get("current_period_end")),
            "cancel_at_period_end": bool(b.get("cancel_at_period_end")),
            "can_manage_payment": b.get("provider") == "stripe" and bool(b.get("customer_id")),
        } if b else None,
        "providers": available_providers() if config.BILLING_ENABLED else [],
        # Where to ask for a paid plan while they aren't on sale.
        "contact_email": None if config.BILLING_ENABLED else (config.CONTACT_EMAIL or None),
        # Every plan's allowance, for the comparison table.
        "plans": {p: plans.limits(p) for p in plans.PLANS},
        "sync": {
            # When this user's plan next syncs on its own.
            "next_scheduled_at": plans.next_scheduled_at(user).isoformat() if user.get("_id") else None,
            # The Sync-now allowance: `manual_limit` presses per `manual_window`
            # ("day" or "week"), `manual_left` of them left until `manual_resets_at`.
            "manual_limit": plans.limits(plan)["manual_syncs"],
            "manual_window": plans.limits(plan)["manual_window"],
            "manual_left": left,
            "manual_resets_at": plans.manual_resets_at(user).isoformat(),
            "manual_blocked": blocked,  # {code, message} or None
        },
    }
