"""Sign-in sessions: one per sign-in on a device, so they can be ended.

Firebase ID tokens are checked by signature alone (see firebase.py), so on its
own a copied token would keep working for up to an hour after signing out. Each
token carries `auth_time`, the moment that sign-in happened, and every token the
browser refreshes from it keeps the same value. So (uid, auth_time) names one
sign-in on one device, and is what gets recorded here and checked on every
request. Ending a session (signing out, or an admin ending it) makes every token
from that sign-in useless at once, refreshed or not.

"Sign out everywhere" also sets a per-user cutoff: any sign-in from before it is
refused, including one this server has never seen a request from.

Firebase starts a new sign-in (new auth_time) whenever someone re-authenticates
on the same browser, e.g. the GitHub popup when connecting GitHub. The browser
sends a random device id (X-Device-Id), so a new sign-in from a device that
already has an open session replaces it instead of showing up as a second one.
Replaced and ended sessions are kept (hidden) only so their tokens stay refused.

Time spent: while the app is open and in use, the browser checks in about once a
minute. Each 2-minute block with a request counts as 2 active minutes, both on
the session and in `activity` (one document per person per day).

Sessions and activity are kept for good, so the admin console can show any
period up to all time. Each person's all-time totals (sessions, minutes, days
used) are also counted in `usage_totals`, so the Metrics tab doesn't have to add
up every session. Minutes there come from `activity`, so two devices open at
once count the time once. (Before 2026-12-20 sessions were deleted after 90
days and activity after 400; nothing had reached those ages yet.)
"""

import hmac
import logging
import re
from datetime import datetime, timedelta, timezone

from fastapi import Request
from pymongo.errors import DuplicateKeyError

from .. import database
from ..config import PROXY_SECRET

# Activity is recorded in blocks of this length: at most one write per session
# per block, and each block with a request counts as this much time spent.
SLOT = timedelta(minutes=2)
SLOT_MINUTES = 2
SLOTS_PER_DAY = 24 * 60 // SLOT_MINUTES
# "Online": a request within this long. The browser checks in every minute while in use.
ACTIVE_WINDOW = timedelta(minutes=5)
_DEVICE_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


def _col():
    return database.get_db()["sessions"]


def _cutoffs():
    return database.get_db()["session_cutoffs"]


def _activity():
    return database.get_db()["activity"]


def _totals():
    return database.get_db()["usage_totals"]


log = logging.getLogger(__name__)


def _count(uid: str, email: str, now: datetime, **inc: int) -> None:
    """Add to this person's all-time totals. Never fails the request."""
    try:
        _totals().update_one({"_id": uid}, {
            "$inc": inc,
            "$set": {"email": email, "last_at": now},
            "$min": {"first_at": now},
        }, upsert=True)
    except Exception:
        log.exception("Couldn't update usage totals")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def aware(dt: datetime | None) -> datetime | None:
    if dt is None or dt.tzinfo is not None:
        return dt
    return dt.replace(tzinfo=timezone.utc)


def session_id(claims: dict) -> str:
    started = claims.get("auth_time") or claims.get("iat") or 0
    return f"{claims['sub']}:{int(started)}"


def client_ip(request: Request) -> str:
    """The visitor's IP. With PROXY_SECRET set, only the frontend's word for it
    counts: a direct caller gets the address they connect from, whatever headers
    they send."""
    if PROXY_SECRET:
        if hmac.compare_digest(request.headers.get("x-proxy-secret", "").encode(), PROXY_SECRET.encode()):
            ip = request.headers.get("x-client-ip", "").strip()
            if ip:
                return ip[:64]
        return request.client.host if request.client else "unknown"
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()[:64]
    return request.client.host if request.client else "unknown"


def device_id(request: Request) -> str | None:
    value = request.headers.get("x-device-id", "")
    return value if _DEVICE_ID.match(value) else None


def slot_of(now: datetime) -> int:
    """The number of the 2-minute block `now` falls in (since 1970)."""
    return int(now.timestamp()) // int(SLOT.total_seconds())


def _record_activity(uid: str, email: str, now: datetime) -> None:
    day = now.date().isoformat()
    slot = slot_of(now) % SLOTS_PER_DAY
    try:
        # Matches only while this block isn't recorded yet, so the totals below
        # count each 2-minute block once, however many devices are open.
        res = _activity().update_one(
            {"_id": f"{uid}:{day}", "slots": {"$ne": slot}},
            {
                "$push": {"slots": slot},
                "$set": {"email": email, "last_at": now},
                "$setOnInsert": {"uid": uid, "day": day},
            },
            upsert=True,
        )
    except DuplicateKeyError:
        return  # already counted (the day's document exists and has this block)
    if res.upserted_id is not None:
        _count(uid, email, now, minutes=SLOT_MINUTES, active_days=1)
    elif res.modified_count:
        _count(uid, email, now, minutes=SLOT_MINUTES)


def touch(claims: dict, request: Request) -> bool:
    """Record this request against its session. False if the session was ended."""
    sid = session_id(claims)
    now = _now()
    slot = slot_of(now)
    email = (claims.get("email") or "").strip().lower()
    doc = _col().find_one({"_id": sid}, {"ended_at": 1, "last_slot": 1})
    if doc is not None:
        if doc.get("ended_at"):
            return False
        if doc.get("last_slot") != slot:
            # First request in this 2-minute block: 2 more active minutes. A page makes
            # many at once, so the database decides which one was first.
            first = _col().update_one({"_id": sid, "last_slot": {"$ne": slot}}, {
                "$set": {
                    "last_seen_at": now, "last_slot": slot,
                    "ip": client_ip(request), "user_agent": request.headers.get("user-agent", "")[:400],
                },
                "$inc": {"active_slots": 1},
            }).modified_count
            if first:
                _record_activity(claims["sub"], email, now)
        return True

    started = datetime.fromtimestamp(int(claims.get("auth_time") or claims.get("iat") or 0), timezone.utc)
    cutoff = _cutoffs().find_one({"_id": claims["sub"]})
    if cutoff and started <= aware(cutoff["valid_after"]):
        return False  # signed in before "sign out everywhere"
    device = device_id(request)
    res = _col().update_one({"_id": sid}, {"$setOnInsert": {
        "uid": claims["sub"],
        "email": email,
        "device_id": device,
        "signed_in_at": started,
        "first_seen_at": now,
        "last_seen_at": now,
        "last_slot": slot,
        "active_slots": 1,
        "ip": client_ip(request),
        "user_agent": request.headers.get("user-agent", "")[:400],
        "ended_at": None,
    }}, upsert=True)
    if res.upserted_id is not None:
        replaced = 0
        if device:
            # Same browser, new sign-in (e.g. after the GitHub popup): the old
            # session is over, so there's one row per device, not one per popup.
            replaced = _col().update_many(
                {"uid": claims["sub"], "device_id": device, "ended_at": None,
                 "signed_in_at": {"$lt": started}},
                {"$set": {"ended_at": now, "ended_by": "replaced"}},
            ).modified_count
        if not replaced:
            _count(claims["sub"], email, now, sessions=1)
        _record_activity(claims["sub"], email, now)
    return True


# ── Admin console sign-in ────────────────────────────────────────────────────
# Opening the console is recorded on the sign-in it was opened with, so ending
# that session (or signing out) closes the console too.

CONSOLE_FOR = timedelta(hours=12)


def open_console(sid: str) -> datetime:
    until = _now() + CONSOLE_FOR
    _col().update_one({"_id": sid}, {"$set": {"console_until": until}})
    return until


def console_open(sid: str) -> datetime | None:
    """When this sign-in's console access runs out, or None if it has none."""
    doc = _col().find_one({"_id": sid, "ended_at": None}, {"console_until": 1}) or {}
    until = aware(doc.get("console_until"))
    return until if until and until > _now() else None


def end(sid: str, by: str) -> bool:
    """End one session. `by` is "self", "admin:<email>", "password" or "replaced"."""
    res = _col().update_one({"_id": sid, "ended_at": None}, {"$set": {"ended_at": _now(), "ended_by": by}})
    return res.modified_count == 1


def end_all(uid: str, by: str) -> int:
    """End every session of a user, including sign-ins not seen here yet."""
    now = _now()
    _cutoffs().update_one({"_id": uid}, {"$set": {"valid_after": now, "by": by}}, upsert=True)
    res = _col().update_many({"uid": uid, "ended_at": None}, {"$set": {"ended_at": now, "ended_by": by}})
    return res.modified_count


# ── Describing a session for people ──────────────────────────────────────────

_BROWSERS = [("Edge", r"Edg(e|A|iOS)?/"), ("Opera", r"OPR/|Opera"), ("Samsung Internet", r"SamsungBrowser"),
             ("Firefox", r"Firefox/|FxiOS"), ("Chrome", r"Chrome/|CriOS"), ("Safari", r"Safari/")]
_SYSTEMS = [("iOS", r"iPhone|iPad|iPod"), ("Android", r"Android"), ("Windows", r"Windows"),
            ("macOS", r"Mac OS X|Macintosh"), ("ChromeOS", r"CrOS"), ("Linux", r"Linux")]


def _match(table, ua: str) -> str:
    return next((name for name, pattern in table if re.search(pattern, ua)), "")


def device(ua: str) -> dict:
    ua = ua or ""
    return {
        "browser": _match(_BROWSERS, ua) or "Unknown browser",
        "os": _match(_SYSTEMS, ua) or "Unknown system",
        "mobile": bool(re.search(r"Mobi|iPhone|Android", ua)),
    }


def _iso(dt) -> str | None:
    dt = aware(dt)
    return dt.isoformat() if dt else None


def public_session(doc: dict, current: str | None = None) -> dict:
    last = aware(doc.get("last_seen_at"))
    return {
        "id": doc["_id"],
        "email": doc.get("email", ""),
        "signed_in_at": _iso(doc.get("signed_in_at")),
        "last_seen_at": _iso(last),
        "active_minutes": int(doc.get("active_slots") or 0) * SLOT_MINUTES,
        "ip": doc.get("ip", ""),
        "user_agent": doc.get("user_agent", ""),
        **device(doc.get("user_agent", "")),
        "active": not doc.get("ended_at") and last is not None and _now() - last <= ACTIVE_WINDOW,
        "ended_at": _iso(doc.get("ended_at")),
        "ended_by": doc.get("ended_by"),
        "current": doc["_id"] == current,
    }
