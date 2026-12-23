"""Tracked profiles: /api/admin/tracked/* for admins, /api/share/open for the
shared page's code check. See tracked.py."""

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from .. import audit, tracked
from ..auth.deps import require_admin
from ..tenant import Tenant

router = APIRouter(tags=["tracked"])


def _call(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except tracked.TrackedError as e:
        raise HTTPException(e.status, {"code": e.code, "message": e.message})


class AddBody(BaseModel):
    login: str = Field(min_length=1, max_length=40)


class RotateBody(BaseModel):
    link: bool = False


class OpenBody(BaseModel):
    token: str = Field(min_length=1, max_length=64)
    code: str = Field(min_length=1, max_length=32)


@router.get("/api/admin/tracked")
def list_tracked(admin: dict = Depends(require_admin)):
    return {"profiles": tracked.list_all()}


@router.post("/api/admin/tracked")
def add_tracked(body: AddBody, request: Request, admin: dict = Depends(require_admin)):
    """Start tracking a GitHub user. The access code is in this answer only."""
    profile, code = _call(tracked.add, body.login, admin)
    audit.record(request, admin, "shared_added", f"@{profile['login']}")
    return {"profile": profile, "code": code}


@router.post("/api/admin/tracked/{profile_id}/code")
def rotate_code(profile_id: str, body: RotateBody, request: Request, admin: dict = Depends(require_admin)):
    """A new access code; with link, a new link too (the old ones stop working)."""
    profile, code = _call(tracked.rotate, profile_id, link=body.link)
    audit.record(request, admin, "shared_new_link" if body.link else "shared_new_code", f"@{profile['login']}")
    return {"profile": profile, "code": code}


@router.post("/api/admin/tracked/{profile_id}/sync")
def sync_tracked(profile_id: str, request: Request, admin: dict = Depends(require_admin)):
    profile = _call(tracked.sync_now, profile_id, admin)
    audit.record(request, admin, "shared_synced", f"@{profile['login']}")
    return {"profile": profile}


@router.delete("/api/admin/tracked/{profile_id}")
def remove_tracked(profile_id: str, request: Request, admin: dict = Depends(require_admin)):
    """Stop tracking and delete the collected data (kept if they've connected)."""
    login = next((p["login"] for p in tracked.list_all() if p["id"] == profile_id), profile_id)
    _call(tracked.remove, profile_id)
    audit.record(request, admin, "shared_removed", f"@{login}" if login != profile_id else login)
    return {"ok": True}


@router.post("/api/share/open")
def open_share(body: OpenBody):
    """The shared page's code check: whose dashboard it is, or why not."""
    doc = _call(tracked.open_share, body.token, body.code, count_view=True)
    return tracked.share_info(doc)


@router.get("/api/share/status")
def share_status(request: Request):
    """The same answer, for a page already open: polled while the first sync runs.
    The link's token and code come in headers, as for /shared/api/*."""
    doc = _call(tracked.open_share, request.headers.get("x-share-token", ""),
                request.headers.get("x-share-code", ""))
    return tracked.share_info(doc)


@router.get("/shared/api/ping")
def share_ping(tenant: Tenant = Depends(tracked.require_share_tenant)):
    """An open shared page checks in about once a minute while in use, so its
    visits' time spent counts (the guard records it)."""
    return {"ok": True}
