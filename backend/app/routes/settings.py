"""/api/settings — the Settings page: time zone, sync schedule, sync activity."""

from datetime import datetime, timezone
from functools import lru_cache
from zoneinfo import available_timezones

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from .. import access, account_deletion, database, schedule
from ..auth.deps import require_user
from ..github_account import account_id
from ..services import sync_log

router = APIRouter(prefix="/api/settings", tags=["settings"])


@lru_cache(maxsize=1)
def _zones() -> frozenset[str]:
    return frozenset(available_timezones()) | {"UTC"}


class SettingsBody(BaseModel):
    # An IANA time zone ("Asia/Kolkata", "America/New_York"); null = the browser's own.
    timezone: str | None = Field(None, max_length=64)


def _settings(user: dict) -> dict:
    return {"timezone": user.get("timezone"), "schedule": schedule.public(schedule.for_user(user))}


@router.get("")
def get_settings(user: dict = Depends(require_user)):
    return _settings(user)


@router.put("")
def put_settings(body: SettingsBody, user: dict = Depends(require_user)):
    if not access.allow(f"settings|{user['_id']}", 30, 3600):
        raise HTTPException(429, {"code": "too_many_changes", "message": "Too many changes. Try again later."})
    tz = (body.timezone or "").strip() or None
    if tz is not None and tz not in _zones():
        raise HTTPException(422, {"code": "unknown_timezone", "message": "That time zone isn't recognised."})
    users = database.get_db()["users"]
    users.update_one({"_id": user["_id"]}, {"$set": {"timezone": tz}} if tz else {"$unset": {"timezone": ""}})
    return _settings(users.find_one({"_id": user["_id"]}) or user)


@router.post("/deletion")
def request_deletion(user: dict = Depends(require_user)):
    """Set the account to be deleted in 30 days (account_deletion.py)."""
    return _deletion(account_deletion.request, user)


@router.delete("/deletion")
def keep_account(user: dict = Depends(require_user)):
    """Take the request back while there's still time."""
    return _deletion(account_deletion.cancel, user)


def _deletion(action, user: dict) -> dict:
    try:
        return {"deletion": account_deletion.public(action(user))}
    except account_deletion.DeletionError as e:
        raise HTTPException(e.status, {"code": e.code, "message": e.message})


@router.get("/activity")
def activity(
    user: dict = Depends(require_user),
    limit: int = Query(30, ge=1, le=100),
    page: int = Query(1, ge=1, le=10_000),
    before: datetime | None = Query(None),
    source: str | None = Query(None, pattern="^(scheduled|you)$"),
):
    """This GitHub account's recent syncs, newest first, `limit` a page; `page`
    numbers the pages (with `total` to count them); `before` pages back from a
    time instead; `source` keeps only scheduled syncs (with retries) or the ones
    this person started."""
    if before is not None and before.tzinfo is None:
        before = before.replace(tzinfo=timezone.utc)
    acc = account_id(user)
    runs = sync_log.recent(acc, user["_id"], limit=limit, before=before, source=source,
                           skip=0 if before else (page - 1) * limit)
    total = sync_log.count(acc, user["_id"], source=source)
    return {"runs": runs, "more": len(runs) == limit, "total": total, "page": page, "limit": limit}
