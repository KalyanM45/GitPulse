"""POST /api/errors: the browser reports a sign-in, a GitHub connection or a page
that failed. Open to anyone (most happen before sign-in), so it's rate-limited,
trusts nothing it's told, and answers the same whatever happens."""

from typing import Literal

from fastapi import APIRouter, Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field

from .. import access, errors
from ..auth import sessions
from ..auth.firebase import AuthUnavailable, verify_id_token

router = APIRouter(tags=["errors"])
_bearer = HTTPBearer(auto_error=False)


class ErrorBody(BaseModel):
    source: Literal["signin", "connect", "page"]
    code: str = Field("", max_length=80)
    message: str = Field("", max_length=1000)
    where: str = Field("", max_length=200)
    # Whose sign-in it was, as far as the browser knows (they aren't signed in).
    email: str = Field("", max_length=254)


@router.post("/api/errors", status_code=202)
def report(body: ErrorBody, request: Request, creds: HTTPAuthorizationCredentials | None = Depends(_bearer)):
    if access.allow(f"errors-ip:{sessions.client_ip(request)}", 20, 10 * 60):
        try:
            claims = verify_id_token(creds.credentials) if creds else None
        except AuthUnavailable:
            claims = None
        known = bool(claims and claims.get("email") and claims.get("email_verified"))
        errors.record(
            body.source, code=body.code, message=body.message, where=body.where,
            uid=claims["sub"] if claims else None,
            email=claims["email"] if known else body.email, email_verified=known,
            user_agent=request.headers.get("user-agent", "")[:400],
            device_id=sessions.device_id(request))
    return {"ok": True}
