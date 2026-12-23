"""/api/billing/* — the user's plan, upgrading to Pro or Pro Max, switching tier, cancelling, and the
gateways' webhooks."""

import json
import logging
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from .. import access, config, metrics
from ..auth.deps import require_user
from ..billing import BillingError, plans
from ..billing import razorpay as razorpay_gw
from ..billing import stripe as stripe_gw
from ..billing.service import public_billing

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/billing", tags=["billing"])

_GATEWAYS = {"razorpay": razorpay_gw, "stripe": stripe_gw}


def _raise(e: BillingError):
    raise HTTPException(e.status, {"code": e.code, "message": e.message})


def _require_enabled():
    if not config.BILLING_ENABLED:
        raise HTTPException(404, {"code": "billing_disabled", "message": "Billing isn't enabled."})


# Each of these calls the gateway (and checkout creates a subscription or
# session there), so one account can't run them in a loop.
_LIMITS = {"checkout": 10, "change-plan": 5, "cancel": 5, "portal": 20, "verify": 20}


def _throttle(user: dict, action: str) -> None:
    if not access.allow(f"billing-{action}:{user['_id']}", _LIMITS[action], 3600):
        raise HTTPException(429, {"code": "rate_limited",
                                  "message": "Too many attempts. Please wait a while and try again."})


def _reload(user: dict) -> dict:
    from .. import database

    return database.get_db()["users"].find_one({"_id": user["_id"]}) or user


@router.get("")
def billing(user: dict = Depends(require_user)):
    return public_billing(user)


class CheckoutBody(BaseModel):
    provider: Literal["razorpay", "stripe"]
    plan: Literal["pro", "pro_max"] = "pro"


def _sells(provider: str, plan: str) -> bool:
    return any(p["id"] == provider and p["plans"][plan]["available"] for p in public_billing({})["providers"])


@router.post("/checkout")
def checkout(body: CheckoutBody, user: dict = Depends(require_user)):
    _require_enabled()
    if plans.billing_grants_pro(user.get("billing")):
        raise HTTPException(409, {"code": "already_subscribed",
                                  "message": "You already have a subscription. Switch plans from the billing page."})
    if user.get("deletion"):
        raise HTTPException(409, {"code": "deletion_pending",
                                  "message": "Your account is set to be deleted. To keep it, open Settings."})
    if not _sells(body.provider, body.plan):
        raise HTTPException(400, {"code": "provider_unavailable", "message": "That payment method isn't available."})
    _throttle(user, "checkout")
    try:
        return _GATEWAYS[body.provider].start_checkout(user, body.plan)
    except BillingError as e:
        _raise(e)


class ChangePlanBody(BaseModel):
    plan: Literal["pro", "pro_max"]


@router.post("/change-plan")
def change_plan(body: ChangePlanBody, user: dict = Depends(require_user)):
    """Switch an active subscription between Pro and Pro Max, with the gateway it
    was bought through."""
    _require_enabled()
    b = user.get("billing") or {}
    if b.get("status") not in plans.PRO_STATUSES or b.get("provider") not in _GATEWAYS:
        raise HTTPException(409, {"code": "no_subscription", "message": "There's no active subscription to change."})
    if plans.billing_plan(b) == body.plan:
        raise HTTPException(409, {"code": "same_plan", "message": "You're already on that plan."})
    if not _sells(b["provider"], body.plan):
        raise HTTPException(400, {"code": "provider_unavailable", "message": "That plan isn't available yet."})
    _throttle(user, "change-plan")
    try:
        _GATEWAYS[b["provider"]].change_plan(user, body.plan)
    except BillingError as e:
        _raise(e)
    return public_billing(_reload(user))


class RazorpayVerifyBody(BaseModel):
    razorpay_payment_id: str = Field(max_length=100, pattern=r"^pay_[A-Za-z0-9]+$")
    razorpay_subscription_id: str = Field(max_length=100, pattern=r"^sub_[A-Za-z0-9]+$")
    razorpay_signature: str = Field(max_length=200, pattern=r"^[a-f0-9]{64}$")


@router.post("/razorpay/verify")
def razorpay_verify(body: RazorpayVerifyBody, user: dict = Depends(require_user)):
    """Razorpay Checkout's success reply: activate Pro straight away instead of
    waiting for the webhook."""
    _require_enabled()
    _throttle(user, "verify")
    try:
        razorpay_gw.verify_checkout(user, body.razorpay_payment_id, body.razorpay_subscription_id,
                                    body.razorpay_signature)
    except BillingError as e:
        _raise(e)
    return public_billing(_reload(user))


@router.post("/cancel")
def cancel(user: dict = Depends(require_user)):
    """Cancel at the end of the paid period, with either gateway."""
    _require_enabled()
    b = user.get("billing") or {}
    if b.get("status") not in plans.PRO_STATUSES or b.get("provider") not in _GATEWAYS:
        raise HTTPException(409, {"code": "no_subscription", "message": "There's no active subscription to cancel."})
    _throttle(user, "cancel")
    try:
        _GATEWAYS[b["provider"]].cancel(user)
    except BillingError as e:
        _raise(e)
    return public_billing(_reload(user))


@router.post("/portal")
def portal(user: dict = Depends(require_user)):
    """Stripe's Billing Portal: update the card, see invoices."""
    _require_enabled()
    _throttle(user, "portal")
    try:
        return stripe_gw.portal(user)
    except BillingError as e:
        _raise(e)


# ── Webhooks (public; authenticated by the gateway's signature) ──────────────

async def _webhook(request: Request, provider: str, verified: bool, handle) -> dict:
    if not verified:
        log.warning("Rejected a %s webhook with a bad signature.", provider)
        raise HTTPException(400, "Invalid signature")
    try:
        event = json.loads(await request.body())
        # Off the event loop: handling calls the gateway's API and MongoDB.
        await run_in_threadpool(handle, event)
    except Exception:
        # Non-2xx makes the gateway retry later, which is what we want for a
        # transient failure (gateway API or MongoDB unreachable).
        metrics.emit(BillingWebhookFailed=1)
        log.exception("Couldn't apply a %s webhook.", provider)
        raise HTTPException(500, "Webhook not applied")
    return {"received": True}


@router.post("/webhooks/stripe")
async def stripe_webhook(request: Request):
    payload = await request.body()
    ok = stripe_gw.verify_signature(payload, request.headers.get("stripe-signature", ""),
                                    config.STRIPE_WEBHOOK_SECRET)
    return await _webhook(request, "Stripe", ok, stripe_gw.handle_event)


@router.post("/webhooks/razorpay")
async def razorpay_webhook(request: Request):
    payload = await request.body()
    ok = razorpay_gw.verify_signature(payload, request.headers.get("x-razorpay-signature", ""),
                                      config.RAZORPAY_WEBHOOK_SECRET)
    return await _webhook(request, "Razorpay", ok, razorpay_gw.handle_event)
