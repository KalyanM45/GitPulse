"""Visits to shared pages (tracked profiles), counted like sign-in sessions.

Nobody signs in on a shared page, so a session here is one browser that opened
the link: the shared page sends the same random device id as the app
(X-Device-Id). Without one, the IP address and browser stand in for it.

Time spent works as for signed-in sessions (auth/sessions.py): the open page
checks in about once a minute while in use, and each 2-minute block with a
request counts as 2 minutes, on the session and in `share_activity` (one
document per shared profile per day).

The admin console's Sessions tab shows these only with "Include shared".
"""

import hashlib
import logging
from datetime import datetime, timezone

from fastapi import Request
from pymongo.errors import DuplicateKeyError

from . import database
from .auth.sessions import (ACTIVITY_KEEP_FOR, KEEP_FOR, SLOT_MINUTES, SLOTS_PER_DAY, aware,
                            client_ip, device, device_id, slot_of)

log = logging.getLogger(__name__)

# The last block recorded per session, in this process: a page makes a dozen
# requests at once, and only the first in each 2-minute block needs the database.
_seen: dict[str, int] = {}


def _col():
    return database.get_db()["share_sessions"]


def _activity():
    return database.get_db()["share_activity"]


def _now() -> datetime:
    return datetime.now(timezone.utc)


def label(login: str) -> str:
    """How a shared profile's visitors are named in the admin console."""
    return f"@{login}"


def _session_id(data_id, request: Request) -> str:
    dev = device_id(request)
    if not dev:
        raw = f"{client_ip(request)}|{request.headers.get('user-agent', '')}"
        dev = "ip-" + hashlib.sha256(raw.encode()).hexdigest()[:16]
    return f"{data_id}:{dev}"


def touch(data_id, login: str, request: Request) -> None:
    """Record a request from a shared page. Never fails the request."""
    try:
        _touch(data_id, login, request)
    except Exception:
        log.exception("Couldn't record a shared-page visit")


def _touch(data_id, login: str, request: Request) -> None:
    now = _now()
    slot = slot_of(now)
    sid = _session_id(data_id, request)
    if _seen.get(sid) == slot:
        return
    if len(_seen) > 2000:
        _seen.clear()
    _seen[sid] = slot
    ip = client_ip(request)
    ua = request.headers.get("user-agent", "")[:400]
    try:
        res = _col().update_one(
            {"_id": sid, "last_slot": {"$ne": slot}},
            {
                "$set": {"last_seen_at": now, "last_slot": slot, "expires_at": now + KEEP_FOR,
                         "ip": ip, "user_agent": ua, "login": login},
                "$inc": {"active_slots": 1},
                "$setOnInsert": {"data_id": data_id, "first_seen_at": now},
            },
            upsert=True,
        )
    except DuplicateKeyError:
        return  # this block is already recorded for this session
    if res.modified_count or res.upserted_id is not None:
        _record_activity(data_id, login, now)


def _record_activity(data_id, login: str, now: datetime) -> None:
    day = now.date().isoformat()
    slot = slot_of(now) % SLOTS_PER_DAY
    try:
        _activity().update_one(
            {"_id": f"{data_id}:{day}", "slots": {"$ne": slot}},
            {
                "$push": {"slots": slot},
                "$set": {"login": login, "last_at": now, "expires_at": now + ACTIVITY_KEEP_FOR},
                "$setOnInsert": {"data_id": data_id, "day": day},
            },
            upsert=True,
        )
    except DuplicateKeyError:
        pass  # the day's document already has this block (a duplicate upsert)


def remove(data_id) -> None:
    """A tracked profile was removed: its visits go with it."""
    _col().delete_many({"data_id": data_id})
    _activity().delete_many({"data_id": data_id})


def public_session(doc: dict, active_window) -> dict:
    """The same shape as a sign-in session (auth/sessions.public_session)."""
    last = aware(doc.get("last_seen_at"))
    return {
        "id": f"share:{doc['_id']}",
        "email": label(doc.get("login", "")),
        "shared": True,
        "signed_in_at": aware(doc.get("first_seen_at")).isoformat() if doc.get("first_seen_at") else None,
        "last_seen_at": last.isoformat() if last else None,
        "active_minutes": int(doc.get("active_slots") or 0) * SLOT_MINUTES,
        "ip": doc.get("ip", ""),
        "user_agent": doc.get("user_agent", ""),
        **device(doc.get("user_agent", "")),
        "active": last is not None and _now() - last <= active_window,
        "ended_at": None,
        "ended_by": None,
        "current": False,
    }
