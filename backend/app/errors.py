"""Problems people run into, for the admin console's Errors page.

One document per occurrence in `error_events`, from two places:

    the browser   signin   "Continue with GitHub" didn't finish (window closed or
                           blocked, permission missing, email not verified, …)
                  connect  connecting or reconnecting GitHub didn't finish
                  page     a page crashed
    the server    sync     a sync failed
                  api      a request failed with a 5xx

Occurrences with the same fingerprint are one problem. Marking a problem fixed is
kept in `error_groups`; if it happens again after that, it's open again.

Most sign-in problems happen before anyone is signed in. Those keep the browser's
random id (see auth/sessions.py), so whoever signs in on it, before or after, can be
named as the likely person. It's a guess (browsers get shared) and is shown as one.

Never stored: tokens, passwords, query strings, request bodies or IP addresses.
Occurrences are kept until the person's account is deleted, fixed or not. At most
_DAILY_CAP a day are stored per side, so neither a bug nor a stranger can fill the database.
"""

import hashlib
import logging
import re
import traceback
from datetime import datetime, timedelta, timezone
from pathlib import Path

from pymongo.errors import ConnectionFailure

from . import access, database
from .auth.sessions import aware, device

log = logging.getLogger(__name__)

SOURCES = ("signin", "connect", "sync", "api", "page")
BROWSER_SOURCES = ("signin", "connect", "page")
_DAILY_CAP = 500
_DAY = 24 * 60 * 60

_SECRETS = [
    (re.compile(r"\b(gh[a-z]_|github_pat_)[A-Za-z0-9_]+"), "[token]"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]*)?"), "[token]"),
    (re.compile(r"(?i)\b(bearer|token|basic)\s+[A-Za-z0-9._~+/=-]{16,}"), r"\1 [token]"),
    (re.compile(r"(?i)\b([a-z][a-z0-9+.-]*://)[^\s/@]+@"), r"\1[login]@"),
    (re.compile(r"[?#][^\s\"')]*=[^\s\"')]*"), "?…"),  # query strings and #t=…&c=…
]


def scrub(text, limit: int = 300) -> str:
    """Text that is safe to keep: no tokens, logins in URLs or query strings."""
    text = " ".join(str(text or "").split())[:4000]
    for pattern, repl in _SECRETS:
        text = pattern.sub(repl, text)
    return text[:limit]


def _events():
    return database.get_db()["error_events"]


def _groups():
    return database.get_db()["error_groups"]


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt) -> str | None:
    dt = aware(dt)
    return dt.isoformat() if dt else None


def fingerprint(source: str, code: str, where: str, message: str) -> str:
    # The message separates problems only when there's no code to do it, with
    # numbers taken out so "timeout after 31s" and "after 32s" are one problem.
    # A crash is told apart by its message; anywhere else the code says it.
    text = re.sub(r"\d+", "#", message) if source == "page" or not code else ""
    return hashlib.sha256("|".join((source, code, where, text)).encode()).hexdigest()[:20]


def record(source: str, *, code: str = "", message: str = "", where: str = "", uid: str | None = None,
           email: str | None = None, email_verified: bool = True, login: str | None = None,
           account=None, user_agent: str = "", status: int | None = None, trace: list[str] | None = None,
           device_id: str | None = None) -> bool:
    """Store one occurrence. Never raises: failing to log an error mustn't cause another."""
    try:
        side = "browser" if source in BROWSER_SOURCES else "server"
        if not access.allow(f"errors:{side}", _DAILY_CAP, _DAY):
            return False
        now = _now()
        code, message, where = scrub(code, 80), scrub(message), scrub(where, 160)
        ua = device(user_agent) if user_agent else None
        _events().insert_one({
            "fp": fingerprint(source, code, where, message),
            "source": source, "code": code, "message": message, "where": where,
            "uid": uid, "email": (email or "").strip().lower()[:254] or None,
            # False: what the browser said, before anyone was signed in.
            "email_verified": bool(email) and email_verified,
            "login": (login or "")[:40] or None, "account": account,
            "browser": f"{ua['browser']} on {ua['os']}" if ua else None,
            "status": status, "trace": trace or None, "device_id": device_id,
            "at": now,
        })
        return True
    except Exception:
        log.exception("Couldn't record an error")
        return False


def record_sync_failure(run: dict, message: str | None, code: str | None) -> None:
    """A sync that failed, tied to the people whose GitHub account it was."""
    try:
        people = list(database.get_db()["users"].find(
            {"$or": [{"github.data_id": run.get("account")}, {"_id": {"$in": [run.get("account"), run.get("started_by")]}}]},
            {"email": 1, "firebase_uid": 1, "github.login": 1}))
        who = next((p for p in people if p["_id"] == run.get("started_by")), people[0] if people else {})
    except Exception:
        log.exception("Couldn't look up whose sync failed")
        who = {}
    kind = "Followers check" if run.get("kind") == "followers" else "Full sync"
    record("sync", code=code or "sync_failed", message=message or "", where=f"{kind} ({run.get('trigger', 'scheduled')})",
           uid=who.get("firebase_uid"), email=who.get("email"), login=(who.get("github") or {}).get("login"),
           account=run.get("account"))


# ── Server errors (5xx) ──────────────────────────────────────────────────────

_APP_DIR = Path(__file__).resolve().parent


def _trace(exc: BaseException) -> list[str]:
    """Where it happened: the last few of our own lines, without any values."""
    out = []
    for f in traceback.extract_tb(exc.__traceback__):
        try:
            path = Path(f.filename).resolve().relative_to(_APP_DIR).as_posix()
        except ValueError:
            continue
        out.append(f"app/{path}:{f.lineno} in {f.name}")
    return out[-6:]


def record_request_failure(scope: dict, status: int, code: str, message: str,
                           exc: BaseException | None = None) -> None:
    if isinstance(exc, ConnectionFailure):
        return  # the database is what's down: trying it again would only hold the request longer
    # The route's pattern, not the address: addresses can hold emails and codes.
    route = getattr(scope.get("route"), "path", None) or "(unknown route)"
    headers = {k: v for k, v in scope.get("headers") or []}
    uid = str((scope.get("state") or {}).get("session_id") or "").rsplit(":", 1)[0] or None
    user = {}
    if uid:
        try:
            user = database.get_db()["users"].find_one({"firebase_uid": uid}, {"email": 1, "github.login": 1}) or {}
        except Exception:
            pass  # the database may be what failed
    record("api", code=code, message=message, where=f"{scope.get('method', '')} {route}", uid=uid,
           email=user.get("email"), login=(user.get("github") or {}).get("login"), status=status,
           user_agent=headers.get(b"user-agent", b"").decode("latin-1")[:400],
           trace=_trace(exc) if exc else None)


class RecordUnhandledErrors:
    """ASGI middleware: records an exception no route handled, then lets it go on
    to become the usual 500."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        try:
            await self.app(scope, receive, send)
        except Exception as e:
            if scope["type"] == "http":
                from starlette.concurrency import run_in_threadpool

                await run_in_threadpool(record_request_failure, scope, 500, type(e).__name__, str(e), e)
            raise


# ── Reading them (admin console) ─────────────────────────────────────────────

def _likely(events: list[dict]) -> dict:
    """{event id: email} for events nobody was signed in for: the member whose sign-in
    on that browser was closest in time."""
    unknown = [e for e in events if e.get("device_id") and not e.get("email") and not e.get("uid")]
    if not unknown:
        return {}
    db = database.get_db()
    used: dict[str, list[dict]] = {}
    for s in db["sessions"].find({"device_id": {"$in": list({e["device_id"] for e in unknown})}, "email": {"$nin": [None, ""]}},
                                 {"device_id": 1, "email": 1, "signed_in_at": 1, "last_seen_at": 1}):
        used.setdefault(s["device_id"], []).append(s)
    members = {u["email"] for u in db["users"].find({"email": {"$in": list({s["email"] for v in used.values() for s in v})}}, {"email": 1})}

    def apart(s: dict, at: datetime) -> timedelta:
        start, end = aware(s["signed_in_at"]), aware(s["last_seen_at"])
        return max(start - at, at - end, timedelta(0))

    out = {}
    for e in unknown:
        near = [s for s in used.get(e["device_id"], []) if s["email"] in members]
        if near:
            out[e["_id"]] = min(near, key=lambda s: apart(s, aware(e["at"])))["email"]
    return out


def public_event(e: dict, likely: str | None = None) -> dict:
    return {
        "likely_email": likely,
        "id": str(e["_id"]), "problem": e["fp"], "source": e["source"], "code": e.get("code") or "",
        "message": e.get("message") or "", "where": e.get("where") or "", "email": e.get("email"),
        "email_verified": bool(e.get("email_verified")), "login": e.get("login"), "browser": e.get("browser"),
        "status": e.get("status"), "trace": e.get("trace") or [], "at": _iso(e["at"]),
    }


def problems(days: int = 0, source: str | None = None) -> list[dict]:
    """Every problem seen in the last `days` (0: ever), the open ones first, then the latest."""
    q: dict = {"at": {"$gte": _now() - timedelta(days=days)}} if days else {}
    if source:
        q["source"] = source
    # Counted by the database, since occurrences are kept for good: one row per
    # problem and person (or browser, when nobody was signed in).
    found = list(_events().aggregate([
        {"$match": q}, {"$sort": {"at": -1, "_id": -1}},
        {"$group": {"_id": {"fp": "$fp", "email": "$email", "uid": "$uid", "device": "$device_id", "sure": "$email_verified"},
                    "event": {"$first": "$_id"}, "count": {"$sum": 1}, "last_at": {"$max": "$at"}, "first_at": {"$min": "$at"},
                    "source": {"$first": "$source"}, "code": {"$first": "$code"}, "message": {"$first": "$message"},
                    "where": {"$first": "$where"}}},
    ], allowDiskUse=True))
    found.sort(key=lambda g: (g["last_at"], g["event"]), reverse=True)  # each problem shows its latest message
    likely = _likely([{"_id": g["event"], "at": g["last_at"], "email": g["_id"].get("email"), "uid": g["_id"].get("uid"),
                       "device_id": g["_id"].get("device")} for g in found])
    out: dict[str, dict] = {}
    for e in found:
        by = e["_id"]
        g = out.setdefault(by["fp"], {
            "id": by["fp"], "source": e["source"], "code": e.get("code") or "", "message": e.get("message") or "",
            "where": e.get("where") or "", "count": 0, "_people": {}, "last_at": e["last_at"], "first_at": e["first_at"]})
        g["count"] += e["count"]
        g["first_at"] = min(g["first_at"], e["first_at"])
        who = by.get("email") or by.get("uid") or likely.get(e["event"])
        if who:
            g["_people"][who] = g["_people"].get(who, False) or bool(by.get("uid") or by.get("sure"))
    fixed = {g["_id"]: g for g in _groups().find({"_id": {"$in": list(out)}})}
    rows = []
    for fp, g in out.items():
        f = fixed.get(fp)
        is_fixed = _is_fixed(f, g["last_at"])
        rows.append({
            **{k: v for k, v in g.items() if k != "_people"},
            "people": len(g["_people"]),
            # The latest of them; `sure` is False for a guess or an unconfirmed address.
            "who": next(({"email": k, "sure": v} for k, v in g["_people"].items() if "@" in k), None),
            "last_at": _iso(g["last_at"]), "first_at": _iso(g["first_at"]),
            "status": "fixed" if is_fixed else "open",
            "came_back": bool(f and f.get("fixed_at") and not is_fixed),
            "fixed_by": f.get("fixed_by") if is_fixed else None,
            "fixed_at": _iso(f.get("fixed_at")) if is_fixed else None,
        })
    rows.sort(key=lambda r: r["last_at"], reverse=True)
    rows.sort(key=lambda r: r["status"] != "open")
    return rows


def _is_fixed(group: dict | None, last_at: datetime) -> bool:
    return bool(group and group.get("fixed_at") and aware(group["fixed_at"]) >= aware(last_at))


def occurrences(problem: str, page: int = 1, limit: int = 20) -> dict:
    q = {"fp": problem}
    found = list(_events().find(q).sort([("at", -1), ("_id", -1)]).skip((page - 1) * limit).limit(limit))
    likely = _likely(found)
    return {"items": [public_event(e, likely.get(e["_id"])) for e in found], "total": _events().count_documents(q), "page": page}


def of_person(uid: str | None, email: str, account=None, limit: int = 20) -> list[dict]:
    """The latest problems one member ran into. What a browser merely claimed
    about its email doesn't count as theirs."""
    who: list[dict] = [{"email": email, "email_verified": True}]
    if uid:
        who.append({"uid": uid})
    if account is not None:
        who.append({"account": account})
    return [public_event(e) for e in _events().find({"$or": who}).sort("at", -1).limit(limit)]


def mark(problem: str, fixed: bool, by: str) -> bool:
    """Mark a problem fixed, or open again. False if there's no such problem."""
    if not _events().find_one({"fp": problem}, {"_id": 1}):
        return False
    if fixed:
        _groups().update_one({"_id": problem}, {"$set": {"fixed_at": _now(), "fixed_by": by}}, upsert=True)
    else:
        _groups().delete_one({"_id": problem})
    return True


def open_count() -> int:
    fixed = {g["_id"]: g for g in _groups().find({})}
    return sum(not _is_fixed(fixed.get(g["_id"]), g["last_at"])
               for g in _events().aggregate([{"$group": {"_id": "$fp", "last_at": {"$max": "$at"}}}]))
