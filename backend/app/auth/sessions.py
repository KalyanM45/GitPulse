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
"""

import re
from datetime import datetime, timedelta, timezone

from fastapi import Request

from .. import database

# Writing on every request would turn every read into a write; the session list
# is only as fresh as this, which is plenty for "active now".
_SEEN_RESOLUTION = timedelta(minutes=5)
# Sessions nobody has used in this long are deleted (TTL index on expires_at).
KEEP_FOR = timedelta(days=90)
ACTIVE_WINDOW = timedelta(minutes=15)


def _col():
    return database.get_db()["sessions"]


def _cutoffs():
    return database.get_db()["session_cutoffs"]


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
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()[:64]
    return request.client.host if request.client else "unknown"


def touch(claims: dict, request: Request) -> bool:
    """Record this request against its session. False if the session was ended."""
    sid = session_id(claims)
    now = _now()
    doc = _col().find_one({"_id": sid}, {"ended_at": 1, "last_seen_at": 1})
    if doc is not None:
        if doc.get("ended_at"):
            return False
        seen = aware(doc.get("last_seen_at"))
        if seen is None or now - seen > _SEEN_RESOLUTION:
            _col().update_one({"_id": sid}, {"$set": {
                "last_seen_at": now, "expires_at": now + KEEP_FOR,
                "ip": client_ip(request), "user_agent": request.headers.get("user-agent", "")[:400],
            }})
        return True

    started = datetime.fromtimestamp(int(claims.get("auth_time") or claims.get("iat") or 0), timezone.utc)
    cutoff = _cutoffs().find_one({"_id": claims["sub"]})
    if cutoff and started <= aware(cutoff["valid_after"]):
        return False  # signed in before "sign out everywhere"
    _col().update_one({"_id": sid}, {"$setOnInsert": {
        "uid": claims["sub"],
        "email": (claims.get("email") or "").strip().lower(),
        "signed_in_at": started,
        "first_seen_at": now,
        "last_seen_at": now,
        "expires_at": now + KEEP_FOR,
        "ip": client_ip(request),
        "user_agent": request.headers.get("user-agent", "")[:400],
        "ended_at": None,
    }}, upsert=True)
    return True


def end(sid: str, by: str) -> bool:
    """End one session. `by` is "self", "admin:<email>" or "password"."""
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
        "ip": doc.get("ip", ""),
        "user_agent": doc.get("user_agent", ""),
        **device(doc.get("user_agent", "")),
        "active": not doc.get("ended_at") and last is not None and _now() - last <= ACTIVE_WINDOW,
        "ended_at": _iso(doc.get("ended_at")),
        "ended_by": doc.get("ended_by"),
        "current": doc["_id"] == current,
    }
