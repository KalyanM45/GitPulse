"""/api/auth/* and /api/github/* — who the user is, and their GitHub connection.

Sign-up, sign-in, verification and password reset happen in Firebase on the client.
"""

import re
from datetime import datetime, timezone

import requests
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from .. import access, account_deletion, database
from ..auth import firebase_admin, sessions, users
from ..auth.crypto import EncryptionUnavailable
from ..auth.deps import require_session, require_user
from ..billing import plans
from ..billing.service import public_billing
from ..config import GITHUB_SCOPES
from ..github_account import (
    ConnectError,
    account_id,
    adopt_legacy_data,
    check_link,
    connect,
    disconnect,
    linked_account,
    public_github,
    tenant_for,
)
from ..services import sync_runner
from ..services.github_service import fetch_verified_emails, fetch_viewer

router = APIRouter(tags=["auth"])


def _last_synced_at(user: dict) -> str | None:
    doc = database.get_db()["meta"].find_one({"_id": f"sync:{account_id(user)}"}, {"last_sync_at": 1})
    at = (doc or {}).get("last_sync_at")
    return at.isoformat() if at else None


def _me(user: dict) -> dict:
    return {
        **users.public_user(user),
        "github": public_github(user),
        "sync": sync_runner.job_status(account_id(user)),
        # Set once any sync has completed: the dashboard has something to show.
        "last_synced_at": _last_synced_at(user),
        "is_admin": access.is_admin_user(user),
        "billing": public_billing(user),
        # Chosen in Settings (an IANA zone such as "America/New_York"); null = the browser's own.
        "timezone": user.get("timezone"),
        # Chose "Later" when asked to add a password after a GitHub sign-up.
        "password_skipped": bool(user.get("password_skipped_at")),
        # Asked for in Settings: when the account will be erased.
        "deletion": account_deletion.public(user),
    }


@router.post("/api/auth/signout")
def sign_out(request: Request, claims: dict = Depends(require_session)):
    """End this device's session before the browser forgets its tokens, so a
    copy of the token stops working too (not just this browser's)."""
    sessions.end(request.state.session_id, "self")
    return {"ok": True}


class UsernameSignInBody(BaseModel):
    login: str = Field(min_length=1, max_length=40)
    password: str = Field(min_length=1, max_length=200)


_WRONG = {"code": "wrong_credentials", "message": "That username or password isn't right."}


# Guesses allowed per 15 minutes: per username, per visitor IP, and in all.
# The overall cap bounds what a spray across many usernames costs (a database
# lookup and a Firebase check each); signing in by email is never limited here.
_PER_LOGIN, _PER_IP, _IN_ALL = 10, 20, 300
_WINDOW = 15 * 60


@router.post("/api/auth/username")
def username_sign_in(body: UsernameSignInBody, request: Request):
    """Sign in with a GitHub username instead of an email: finds the account's
    email and, only if the password is right for it, returns it, so the browser
    can sign in with email and password. Wrong guesses learn nothing."""
    login = body.login.strip().lstrip("@")
    if not (access.allow(f"username-signin:{login.lower()}", _PER_LOGIN, _WINDOW)
            and access.allow(f"username-signin-ip:{sessions.client_ip(request)}", _PER_IP, _WINDOW)
            and access.allow("username-signin-all", _IN_ALL, _WINDOW)):
        raise HTTPException(429, {"code": "too_many_attempts",
                                  "message": "Too many attempts. Wait a few minutes and try again, "
                                             "or sign in with your email."})
    exact = {"$regex": f"^{re.escape(login)}$", "$options": "i"}
    found = database.get_db()["users"].find(
        {"$or": [{"github_link.login": exact}, {"github.login": exact}], "email": {"$exists": True}},
        {"email": 1}).limit(3)
    for u in found:
        try:
            if firebase_admin.check_password(u["email"], body.password):
                return {"email": u["email"]}
        except firebase_admin.AdminError as e:
            raise HTTPException(e.status, {"code": e.code, "message": e.message})
    raise HTTPException(401, _WRONG)


@router.post("/api/auth/password/skip")
def skip_password(user: dict = Depends(require_user)):
    """"Later" on the add-a-password step: don't ask again (Settings can add one)."""
    users_col = database.get_db()["users"]
    users_col.update_one({"_id": user["_id"]}, {"$set": {"password_skipped_at": datetime.now(timezone.utc)}})
    return {"ok": True}


@router.post("/api/auth/ping")
def ping(claims: dict = Depends(require_session)):
    """The browser checks in about once a minute while someone is using the app,
    so "online" and time spent stay accurate between page loads (the session
    check in require_session records it)."""
    return {"ok": True}


@router.get("/api/auth/me")
def me(user: dict = Depends(require_user)):
    return _me(user)


class ConnectBody(BaseModel):
    access_token: str = Field(min_length=10, max_length=500)
    # The user saw which GitHub account and email are being linked, and agreed.
    # Needed the first time only: linking can't be undone by the user.
    confirmed: bool = False


class PreviewBody(BaseModel):
    access_token: str = Field(min_length=10, max_length=500)


def _verified_viewer(token: str) -> tuple[dict, set[str]]:
    """The GitHub account a token from the popup belongs to, with its scopes,
    after checking it is usable here."""
    try:
        viewer, scopes = fetch_viewer(token)
    except requests.HTTPError:
        raise HTTPException(400, {"code": "github_token_invalid", "message": "GitHub didn't accept that sign-in. Please try again."})
    except requests.RequestException:
        raise HTTPException(503, {"code": "github_unreachable", "message": "Couldn't reach GitHub. Please try again."})

    if "repo" in set(GITHUB_SCOPES) - scopes:
        raise HTTPException(400, {
            "code": "github_scope_missing",
            "message": "GitPulse needs the 'repo' permission to read repository traffic. Please approve it on GitHub.",
        })
    return viewer, scopes


@router.post("/api/github/preview")
def preview_github(body: PreviewBody, user: dict = Depends(require_user)):
    """Which GitHub account the popup signed in to, before anything is saved, so
    the user can confirm linking it to their email (or switch GitHub accounts)."""
    viewer, _ = _verified_viewer(body.access_token)
    try:
        check_link(user, viewer)
    except ConnectError as e:
        raise HTTPException(e.status, {"code": e.code, "message": e.message})
    return {
        "login": viewer["login"],
        "name": viewer.get("name") or "",
        "avatar_url": viewer.get("avatar_url") or "",
        "email": user.get("email", ""),
        # Already linked to this account (reconnecting): no confirmation needed.
        "already_linked": linked_account(user) is not None,
    }


@router.post("/api/github/connect")
def connect_github(body: ConnectBody, user: dict = Depends(require_user)):
    """Store the GitHub token the browser received from the GitHub sign-in popup,
    then start the first sync. The token is checked against GitHub before saving."""
    viewer, scopes = _verified_viewer(body.access_token)
    if not body.confirmed and linked_account(user) is None:
        raise HTTPException(400, {
            "code": "confirmation_required",
            "message": f"Confirm linking GitHub @{viewer['login']} to {user.get('email', '')} first.",
        })
    return _connect_and_sync(user, viewer, scopes, body.access_token)


class GitHubSignInBody(BaseModel):
    access_token: str = Field(min_length=10, max_length=500)


@router.post("/api/auth/github")
def github_sign_in(body: GitHubSignInBody, claims: dict = Depends(require_session)):
    """Finish a "Continue with GitHub" sign-in: one GitHub window both signs in
    and connects the account.

    The token must belong to the GitHub account this Firebase user signed in
    with. Firebase doesn't treat GitHub emails as verified, so the email is
    checked against the addresses GitHub has verified, and then marked verified
    in Firebase (no verification email needed). Signing in with the GitHub
    account itself is the confirmation for linking it.
    """
    viewer, scopes = _verified_viewer(body.access_token)
    identities = (claims.get("firebase") or {}).get("identities") or {}
    if str(viewer["id"]) not in {str(x) for x in identities.get("github.com") or []}:
        raise HTTPException(403, {"code": "github_identity_mismatch",
                                  "message": "That GitHub sign-in doesn't belong to this account. Please try again."})

    email = (claims.get("email") or "").strip().lower()
    if not claims.get("email_verified"):
        try:
            verified = fetch_verified_emails(body.access_token)
        except requests.RequestException:
            raise HTTPException(503, {"code": "github_unreachable", "message": "Couldn't reach GitHub. Please try again."})
        chosen = email if email in verified else ("" if email else (verified[0] if verified else ""))
        if not chosen:
            raise HTTPException(403, {
                "code": "github_email_unverified",
                "message": "Your GitHub account needs a verified email address. Verify one on GitHub "
                           "(Settings → Emails), then try again.",
            })
        try:
            firebase_admin.mark_email_verified(claims["sub"], chosen, set_email=not email)
        except firebase_admin.AdminError as e:
            raise HTTPException(e.status, {"code": e.code, "message": e.message})
        claims = {**claims, "email": chosen, "email_verified": True}
        email = chosen

    if not access.has_access(email):
        raise HTTPException(403, {"code": "admins_only", "message": access.ADMINS_ONLY_MESSAGE})
    user = users.get_or_create(claims)
    return _connect_and_sync(user, viewer, scopes, body.access_token)


@router.post("/api/auth/email/restore")
def restore_verified_email(claims: dict = Depends(require_session)):
    """Adding a password to an account made with GitHub makes Firebase forget that its
    email is verified. An account is only stored here once its email was, so the same
    sign-in with the same email needs no second check."""
    uid, email = claims["sub"], (claims.get("email") or "").strip().lower()
    if not email or not database.get_db()["users"].find_one({"firebase_uid": uid, "email": email}, {"_id": 1}):
        return {"verified": bool(claims.get("email_verified"))}
    if not access.allow(f"email-restore:{uid}", 20, 3600):
        raise HTTPException(429, {"code": "too_many_attempts", "message": "Too many tries. Try again in an hour."})
    try:
        firebase_admin.mark_email_verified(uid, email)
    except firebase_admin.AdminError as e:
        raise HTTPException(e.status, {"code": e.code, "message": e.message})
    return {"verified": True}


def _connect_and_sync(user: dict, viewer: dict, scopes: set[str], token: str) -> dict:
    """Store a verified GitHub token for this user and start the first sync if due."""
    try:
        user = connect(user, viewer, scopes, token)
    except ConnectError as e:
        raise HTTPException(e.status, {"code": e.code, "message": e.message})
    except EncryptionUnavailable:
        raise HTTPException(500, {"code": "server_misconfigured", "message": "GitHub can't be connected right now. Please try again later."})

    # Pro given or paid for before GitHub was connected is tied to this account.
    plans.bind_pro_github(user["_id"])
    user = database.get_db()["users"].find_one({"_id": user["_id"]}) or user
    tenant = tenant_for(user)
    # The legacy account's existing history is usable straight away, before the
    # (possibly long) first sync finishes.
    adopt_legacy_data(tenant)
    # Someone else connected to this GitHub account may have synced it recently:
    # then its data is shown as is, and the regular schedule keeps it fresh. A
    # failed last sync (say, a revoked token, now replaced) is retried at once.
    job = sync_runner.job_status(tenant.user_id)
    if not user.get("deletion") and (plans.is_due(user) or (job and job["status"] == "failed")):
        sync_runner.start_job(tenant, trigger="connect", started_by=user["_id"])
    return _me(user)


@router.post("/api/github/sync", status_code=202)
def start_sync(user: dict = Depends(require_user)):
    tenant = tenant_for(user)
    if tenant is None:
        raise HTTPException(409, {"code": "github_not_connected", "message": "Connect your GitHub account first."})
    if (user.get("github") or {}).get("token_revoked_at"):
        raise HTTPException(409, {
            "code": "github_reconnect_required",
            "message": "GitHub no longer accepts GitPulse's access. Reconnect your GitHub account.",
        })
    if user.get("deletion"):
        raise HTTPException(409, {"code": "deletion_pending",
                                  "message": "Your account is set to be deleted, so syncs have stopped. "
                                             "To keep it, open Settings."})
    blocked = plans.sync_now_blocked(user)
    if blocked:
        raise HTTPException(429, blocked)
    if (sync_runner.job_status(account_id(user)) or {}).get("status") in ("running", "queued"):
        raise HTTPException(409, {"code": "sync_running", "message": "A sync is already running or waiting to start."})
    # Counted before starting, so two quick presses can't both use the last one.
    if not plans.count_manual_sync(user):
        raise HTTPException(429, plans.sync_now_blocked(database.get_db()["users"].find_one({"_id": user["_id"]})
                                                        or user) or {"code": "sync_limit", "message": "No on-demand syncs left."})
    if not sync_runner.start_job(tenant, trigger="manual", started_by=user["_id"]):
        plans.refund_manual_sync(user)
        raise HTTPException(409, {"code": "sync_running", "message": "A sync is already running."})
    return sync_runner.job_status(account_id(user))


@router.get("/api/github/sync")
def sync_progress(user: dict = Depends(require_user)):
    return sync_runner.job_status(account_id(user)) or {"status": "idle"}


@router.post("/api/github/disconnect")
def disconnect_github(user: dict = Depends(require_user)):
    # Their Pro stays with this GitHub account, not whichever they connect next.
    plans.bind_pro_github(user["_id"])
    disconnect(user)
    return {"status": "ok"}
