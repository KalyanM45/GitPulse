"""Access status for the signed-in user, and the admin's member controls."""

import logging
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from .. import access, audit, unfinished
from ..access import AccessError
from .. import database
from ..auth import firebase_admin, sessions
from ..auth.deps import require_admin, require_identity, require_owner

router = APIRouter(tags=["access"])
log = logging.getLogger(__name__)


def _raise(e: AccessError):
    raise HTTPException(e.status, {"code": e.code, "message": e.message})


@router.get("/api/access/status")
def my_status(claims: dict = Depends(require_identity)):
    """For a signed-in user: can they use GitPulse? Always yes, except on the
    admins-only dev copy."""
    email = (claims.get("email") or "").lower()
    return {
        "email": email,
        "has_access": access.has_access(email),
        "mode": "admins" if access.admins_only() else "open",
    }


# ── Admin ────────────────────────────────────────────────────────────────────

@router.get("/api/admin/members")
def admin_members(admin: dict = Depends(require_admin)):
    return access.list_members(unfinished.people())


PLAN_NAMES = {"free": "Free", "pro": "Pro", "pro_max": "Pro Max"}


class PlanBody(BaseModel):
    plan: Literal["free", "pro", "pro_max"]


@router.put("/api/admin/members/{email}/plan")
def admin_set_plan(email: str, body: PlanBody, request: Request, admin: dict = Depends(require_admin)):
    try:
        access.set_plan(email, body.plan, admin["email"])
    except AccessError as e:
        _raise(e)
    audit.record(request, admin, "plan_changed", access.normalize_email(email), PLAN_NAMES[body.plan])
    return {"status": "ok"}


class RoleBody(BaseModel):
    role: Literal["admin", "member"]


@router.put("/api/admin/members/{email}/role")
def admin_set_role(email: str, body: RoleBody, request: Request, owner: dict = Depends(require_owner)):
    """Make someone an admin, or a member again. Works from their next request."""
    try:
        changed = access.set_admin(email, body.role == "admin", owner["email"])
    except AccessError as e:
        _raise(e)
    if changed:
        audit.record(request, owner, "admin_added" if body.role == "admin" else "admin_removed",
                     access.normalize_email(email))
    return {"changed": changed}


class PasswordBody(BaseModel):
    password: str = Field(min_length=8, max_length=128)


@router.put("/api/admin/members/{email}/password")
def admin_set_password(email: str, body: PasswordBody, request: Request, admin: dict = Depends(require_admin)):
    """Give a member a new password (Firebase never stores one that can be read)."""
    email = access.normalize_email(email)
    if access.is_admin(email) and email != admin.get("email"):
        # One admin's session (or a stolen one) shouldn't be able to take over another admin.
        raise HTTPException(403, {"code": "admin_password",
                                  "message": "Another admin's password can only be changed by them."})
    user = database.get_db()["users"].find_one({"email": email}, {"firebase_uid": 1})
    if not user or not user.get("firebase_uid"):
        raise HTTPException(404, {"code": "not_a_member", "message": "They haven't signed up yet."})
    try:
        firebase_admin.set_password(user["firebase_uid"], body.password)
    except firebase_admin.AdminError as e:
        raise HTTPException(e.status, {"code": e.code, "message": e.message})
    # Firebase stops refreshing their other sign-ins; end ours too, so tokens
    # already handed out stop working now rather than within the hour.
    sessions.end_all(user["firebase_uid"], "password")
    audit.record(request, admin, "password_set", email)
    log.info("Admin %s set a new password for user %s", admin.get("_id"), user["_id"])
    return {"ok": True}


@router.post("/api/admin/members/{email}/reset-sent")
def admin_reset_sent(email: str, request: Request, admin: dict = Depends(require_admin)):
    """The console asked Firebase to email a reset link (the browser does that
    itself): put it in the activity log."""
    try:
        audit.record(request, admin, "password_reset_sent", access.normalize_email(email))
    except AccessError as e:
        _raise(e)
    return {"ok": True}
