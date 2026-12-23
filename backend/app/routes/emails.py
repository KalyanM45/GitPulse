"""The console's Emails page, the "stop these emails" link, and account emails."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from .. import access, audit, config
from ..auth import firebase_admin, sessions
from ..auth.deps import require_admin, require_session
from ..emails import account, people, sender, service, templates

router = APIRouter(tags=["emails"])

_HOUR = 3600


def _raise(e: sender.EmailError):
    raise HTTPException(e.status, {"code": e.code, "message": e.message})


class Draft(BaseModel):
    template: str = Field(max_length=40)
    subject: str = Field(max_length=150)
    heading: str = Field("", max_length=120)
    message: str = Field(max_length=5000)
    button: str = Field("", max_length=40)
    link: str = Field("", max_length=500)
    signature: bool = True  # the developer's name and links at the end


class SendBody(BaseModel):
    # Made by the page for each send, so pressing twice doesn't email twice.
    send_id: str = Field(pattern=r"^[A-Za-z0-9-]{16,64}$")
    draft: Draft
    emails: list[Annotated[str, Field(max_length=254)]] = Field(min_length=1, max_length=sender.MAX_PER_SEND)


# ── Admin console ────────────────────────────────────────────────────────────

@router.get("/api/admin/emails")
def emails_page(admin: dict = Depends(require_admin)):
    return {"ready": sender.available(), "from": config.EMAIL_FROM or None, "reply_to": config.EMAIL_REPLY_TO or None,
            "max_per_send": sender.MAX_PER_SEND, "people": people.everyone(),
            "templates": [{k: v for k, v in t.items() if k != "steps"} for t in templates.TEMPLATES]}


@router.get("/api/admin/emails/log")
def emails_log(page: int = Query(1, ge=1, le=5000), admin: dict = Depends(require_admin)):
    return service.history(page)


class PreviewBody(BaseModel):
    draft: Draft
    name: str = Field("", max_length=80)


@router.post("/api/admin/emails/preview")
def preview(body: PreviewBody, admin: dict = Depends(require_admin)):
    t = templates.BY_ID.get(body.draft.template) or {}
    subject, html, _ = templates.render({**body.draft.model_dump(), "steps": t.get("steps")}, body.name,
                                        f"{config.APP_URL}/email-preferences")
    return {"subject": subject, "html": html}


@router.post("/api/admin/emails/test")
def send_test(body: PreviewBody, admin: dict = Depends(require_admin)):
    if not access.allow(f"email-test:{admin['_id']}", 20, _HOUR):
        raise HTTPException(429, {"code": "too_many", "message": "That's 20 tests this hour. Try again later."})
    try:
        service.send_test(body.draft.model_dump(), admin)
    except sender.EmailError as e:
        _raise(e)
    return {"to": admin["email"]}


@router.post("/api/admin/emails/send")
def send(body: SendBody, request: Request, admin: dict = Depends(require_admin)):
    try:
        result = service.send(body.send_id, body.draft.model_dump(), [e.strip().lower() for e in body.emails], admin)
    except sender.EmailError as e:
        _raise(e)
    if result["sent"]:
        one = body.emails[0].strip().lower() if len(body.emails) == 1 else ""
        audit.record(request, admin, "email_sent", one or f"{result['sent']} members", body.draft.subject.strip())
    return result


# ── Stop these emails (no sign-in: the link itself says who) ─────────────────

@router.post("/api/email/stop")
def stop_emails(t: str = Query(max_length=100)):
    """Also what a mail app's own Unsubscribe button calls."""
    if not service.set_opt_out(t):
        raise HTTPException(404, {"code": "bad_link", "message": "This link isn't valid."})
    return {"stopped": True}


@router.post("/api/email/resume")
def resume_emails(t: str = Query(max_length=100)):
    if not service.set_opt_out(t, stop=False):
        raise HTTPException(404, {"code": "bad_link", "message": "This link isn't valid."})
    return {"stopped": False}


# ── Verification and password reset ──────────────────────────────────────────

def _account_email(kind: str, email: str, name: str, request: Request) -> dict:
    if not account.available():
        # The browser asks Firebase to send its own instead.
        raise HTTPException(503, {"code": "email_unavailable", "message": "Email isn't set up."})
    if not (access.allow(f"account-email:{email}", 5, _HOUR)
            and access.allow(f"account-email-ip:{sessions.client_ip(request)}", 20, _HOUR)):
        raise HTTPException(429, {"code": "too_many_attempts", "message": "Too many emails asked for. Try again in an hour."})
    try:
        account.send(kind, email, name)
    except firebase_admin.AdminError as e:
        raise HTTPException(e.status, {"code": e.code, "message": e.message})
    return {"ok": True}


@router.post("/api/auth/email/verification")
def send_verification(request: Request, claims: dict = Depends(require_session)):
    email = (claims.get("email") or "").strip().lower()
    if not email or claims.get("email_verified"):
        return {"ok": True}
    return _account_email("VERIFY_EMAIL", email, claims.get("name") or "", request)


class ResetBody(BaseModel):
    email: str = Field(max_length=254)


@router.post("/api/auth/email/reset")
def send_reset(body: ResetBody, request: Request):
    """The same answer whether or not the email has an account."""
    try:
        email = access.normalize_email(body.email)
    except access.AccessError as e:
        raise HTTPException(e.status, {"code": e.code, "message": e.message})
    return _account_email("PASSWORD_RESET", email, "", request)
