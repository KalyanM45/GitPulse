"""FastAPI dependencies that guard the API."""

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .. import access
from . import sessions, users
from .firebase import AuthUnavailable, verify_id_token

_bearer = HTTPBearer(auto_error=False)


def _deny(status: int, code: str, message: str, www_auth: str | None = None):
    headers = {"WWW-Authenticate": www_auth} if www_auth else None
    raise HTTPException(status_code=status, detail={"code": code, "message": message}, headers=headers)


def require_session(request: Request, creds: HTTPAuthorizationCredentials | None = Depends(_bearer)) -> dict:
    """A valid Firebase token from a sign-in that hasn't been ended (signed out,
    or ended by an admin). Verified email or not."""
    if creds is None:
        _deny(401, "not_authenticated", "Sign in to continue.", "Bearer")
    try:
        claims = verify_id_token(creds.credentials)
    except AuthUnavailable:
        _deny(503, "auth_unavailable", "Sign-in is temporarily unavailable. Please try again.")
    if claims is None:
        _deny(401, "token_invalid", "Your session has expired.", 'Bearer error="invalid_token"')
    if not sessions.touch(claims, request):
        _deny(401, "session_ended", "You were signed out. Sign in again to continue.", 'Bearer error="invalid_token"')
    request.state.session_id = sessions.session_id(claims)
    return claims


def require_identity(claims: dict = Depends(require_session)) -> dict:
    """A valid Firebase token with a verified email. Says nothing about access:
    used where people who can't get in are allowed (checking their status)."""
    if not claims.get("email_verified"):
        _deny(403, "email_not_verified", "Verify your email address to continue.")
    return claims


def require_user(claims: dict = Depends(require_identity)) -> dict:
    """A signed-in, verified user. Everyone gets in, except non-admins on the
    admins-only dev copy."""
    if not access.has_access(claims.get("email") or ""):
        _deny(403, "admins_only", access.ADMINS_ONLY_MESSAGE)
    return users.get_or_create(claims)


def require_admin_identity(user: dict = Depends(require_user)) -> dict:
    """An admin, whether or not they've signed in to the console yet."""
    if not access.is_admin_user(user):
        _deny(403, "not_admin", "Only admins can do this.")
    return user


def require_admin(request: Request, user: dict = Depends(require_admin_identity)) -> dict:
    """An admin signed in to the admin console. Being signed in to the app with an
    admin's email isn't enough: the console has its own sign-in (see
    routes/admin.py), so a session taken from the app can't do admin things."""
    if not sessions.console_open(request.state.session_id):
        _deny(403, "admin_session_required", "Sign in to the admin console to continue.")
    return user


def require_owner(admin: dict = Depends(require_admin)) -> dict:
    """An owner in the admin console: only they choose the other admins."""
    if not access.is_owner(admin.get("email", "")):
        _deny(403, "not_owner", "Only an owner can add or remove admins.")
    return admin


async def require_tenant(user: dict = Depends(require_user)):
    """For GitHub-data routes: a signed-in user with a connected GitHub account.

    Async on purpose: it runs in the request's own context, so the tenant set here
    is visible to the (sync, thread-pooled) endpoint and everything it calls.
    """
    from ..github_account import tenant_for
    from ..tenant import set_current

    gh = user.get("github") or {}
    if not gh.get("token_enc"):
        _deny(409, "github_not_connected", "Connect your GitHub account to continue.")
    tenant = tenant_for(user)
    # No token we can read, or one GitHub has rejected (see mark_token_revoked).
    if tenant is None or gh.get("token_revoked_at"):
        _deny(409, "github_reconnect_required", "Reconnect your GitHub account to continue.")
    set_current(tenant)
    return tenant
