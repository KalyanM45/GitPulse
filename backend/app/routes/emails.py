"""The console's Emails page, the "stop these emails" link, and account emails."""

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from .. import access, audit, config, tracked
from ..auth import firebase_admin, sessions
from ..auth.deps import require_admin, require_session
from ..emails import account, custom, delivery, invites, people, sender, service, shared, templates

router = APIRouter(tags=["emails"])

_HOUR = 3600


def _raise(e: sender.EmailError | access.AccessError | tracked.TrackedError):
    raise HTTPException(e.status, {"code": e.code, "message": e.message})


class Draft(BaseModel):
    template: str = Field(max_length=40)
    subject: str = Field(max_length=150)
    heading: str = Field("", max_length=120)
    message: str = Field(max_length=5000)
    button: str = Field("", max_length=40)
    link: str = Field("", max_length=500)
    # For "custom": the whole email as HTML.
    html: str = Field("", max_length=custom.MAX_LENGTH)


class SendBody(BaseModel):
    # Made by the page for each send, so pressing twice doesn't email twice.
    send_id: str = Field(pattern=r"^[A-Za-z0-9-]{16,64}$")
    draft: Draft
    emails: list[Annotated[str, Field(max_length=254)]] = Field(min_length=1, max_length=sender.MAX_PER_SEND)


# ── Admin console ────────────────────────────────────────────────────────────

@router.get("/api/admin/emails")
def emails_page(admin: dict = Depends(require_admin)):
    delivery.refresh()
    return {"ready": sender.available(), "from": config.EMAIL_FROM or None, "reply_to": config.EMAIL_REPLY_TO or None,
            "max_per_send": sender.MAX_PER_SEND, "people": people.everyone(),
            "templates": [{k: v for k, v in t.items() if k != "steps"} for t in templates.TEMPLATES]}


@router.get("/api/admin/emails/prompt")
def emails_prompt(admin: dict = Depends(require_admin)):
    """What to give ChatGPT so it writes an email in our design."""
    return {"prompt": custom.prompt()}


@router.get("/api/admin/emails/log")
def emails_log(page: int = Query(1, ge=1, le=5000), kind: Literal["member", "invite", "shared"] | None = None,
               admin: dict = Depends(require_admin)):
    sees = delivery.refresh()
    return {**service.history(page, kind), "sees_delivery": sees}


class PreviewBody(BaseModel):
    draft: Draft
    name: str = Field("", max_length=80)


@router.post("/api/admin/emails/preview")
def preview(body: PreviewBody, admin: dict = Depends(require_admin)):
    t = templates.BY_ID.get(body.draft.template) or {}
    draft = body.draft.model_dump()
    if body.draft.template == "custom" and not draft["html"].strip():
        draft["html"] = custom.example()  # what the design looks like
    try:
        subject, html, _ = service.render({**draft, "steps": t.get("steps")}, body.name, f"{config.APP_URL}/email-preferences")
    except sender.EmailError as e:
        _raise(e)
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
        subject = custom.parse(body.draft.html)[0] if body.draft.template == "custom" else body.draft.subject.strip()
        audit.record(request, admin, "email_sent", one or f"{result['sent']} members", subject)
    return result


# ── Invites: one at a time, to people without an account ─────────────────────

@router.get("/api/admin/emails/invites")
def invites_page(admin: dict = Depends(require_admin)):
    # An admins-only copy can't invite: its links lead where nobody else can sign in.
    return {"admins_only": access.admins_only(), "ready": sender.available(), "from": config.EMAIL_FROM or None,
            "versions": [{**v, "needs_github": v["id"] not in invites.NO_GITHUB} for v in invites.VERSIONS]}


@router.get("/api/admin/emails/invites/person")
def invite_person(login: str = Query(max_length=100), admin: dict = Depends(require_admin)):
    try:
        person = invites.look_up(login, admin)
    except sender.EmailError as e:
        _raise(e)
    return {**person, "fits": invites.fits(person)}


class InvitePreview(BaseModel):
    version: str = Field(max_length=20)
    name: str = Field("", max_length=80)
    # What `person` answered, if they gave a username.
    person: dict | None = None


def _live_only() -> None:
    if access.admins_only():
        raise HTTPException(409, {"code": "admins_only", "message": "This copy is for admins only. Write to people from the live one."})


_BAD_PERSON = HTTPException(422, {"code": "bad_person", "message": "Look them up again."})


@router.post("/api/admin/emails/invites/preview")
def invite_preview(body: InvitePreview, admin: dict = Depends(require_admin)):
    try:
        subject, html, _ = invites.preview(body.version, body.name, body.person, "#")
    except sender.EmailError as e:
        _raise(e)
    except (KeyError, TypeError, ValueError):
        raise _BAD_PERSON
    return {"subject": subject, "html": html}


@router.post("/api/admin/emails/invites/test")
def invite_test(body: InvitePreview, admin: dict = Depends(require_admin)):
    if not access.allow(f"email-test:{admin['_id']}", 20, _HOUR):
        raise HTTPException(429, {"code": "too_many", "message": "That's 20 tests this hour. Try again later."})
    try:
        invites.send_test(body.version, body.name, body.person, admin)
    except sender.EmailError as e:
        _raise(e)
    except (KeyError, TypeError, ValueError):
        raise _BAD_PERSON
    return {"to": admin["email"]}


class InviteBody(BaseModel):
    email: str = Field(max_length=254)
    login: str = Field("", max_length=100)
    name: str = Field("", max_length=80)
    version: str = Field(max_length=20)


@router.post("/api/admin/emails/invites")
def invite(body: InviteBody, request: Request, admin: dict = Depends(require_admin)):
    _live_only()
    try:
        out = invites.send(access.normalize_email(body.email), body.login, body.name, body.version, admin)
    except (sender.EmailError, access.AccessError) as e:
        _raise(e)
    audit.record(request, admin, "invite_sent", out["email"], out["subject"])
    return out


@router.post("/api/admin/emails/invites/{contact_id}/stop")
def stop_invites(contact_id: str, request: Request, admin: dict = Depends(require_admin)):
    who = invites.stop(contact_id)
    if not who:
        raise HTTPException(404, {"code": "not_found", "message": "They aren't on the list."})
    audit.record(request, admin, "emails_stopped", who)
    return {"ok": True}


# ── Shared pages: to people who haven't opened theirs, or haven't signed up ──

@router.get("/api/admin/emails/shared")
def shared_page(admin: dict = Depends(require_admin)):
    return {"admins_only": access.admins_only(), "ready": sender.available(), "from": config.EMAIL_FROM or None,
            "versions": shared.VERSIONS, "people": shared.people()}


class SharedPreview(BaseModel):
    version: str = Field(max_length=20)
    name: str = Field("", max_length=80)
    # Without one, a made-up person.
    profile: str | None = Field(None, max_length=40)


@router.post("/api/admin/emails/shared/preview")
def shared_preview(body: SharedPreview, admin: dict = Depends(require_admin)):
    try:
        subject, html, _ = shared.preview(body.version, body.name, body.profile)
    except (sender.EmailError, tracked.TrackedError) as e:
        _raise(e)
    return {"subject": subject, "html": html}


@router.post("/api/admin/emails/shared/test")
def shared_test(body: SharedPreview, admin: dict = Depends(require_admin)):
    if not access.allow(f"email-test:{admin['_id']}", 20, _HOUR):
        raise HTTPException(429, {"code": "too_many", "message": "That's 20 tests this hour. Try again later."})
    try:
        shared.send_test(body.version, body.name, body.profile, admin)
    except (sender.EmailError, tracked.TrackedError) as e:
        _raise(e)
    return {"to": admin["email"]}


class SharedBody(BaseModel):
    profile: str = Field(max_length=40)
    email: str = Field(max_length=254)
    name: str = Field("", max_length=80)
    version: str = Field(max_length=20)


@router.post("/api/admin/emails/shared")
def send_shared(body: SharedBody, request: Request, admin: dict = Depends(require_admin)):
    _live_only()
    try:
        out = shared.send(body.profile, access.normalize_email(body.email), body.name, body.version, admin)
    except (sender.EmailError, access.AccessError, tracked.TrackedError) as e:
        _raise(e)
    audit.record(request, admin, "shared_emailed", out["email"], out["subject"])
    return out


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
