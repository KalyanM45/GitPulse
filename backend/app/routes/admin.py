"""/api/admin/* for the admin console: the overview, usage insights and sign-in sessions.

The console has its own sign-in: signing in to the app as an admin doesn't open
it. After a fresh sign-in on the console's site, POST /api/admin/session opens it
for that sign-in, for 12 hours; every other /api/admin route needs it.

Members, plans and passwords live in routes/access.py.
"""

import logging
import re
import time
from datetime import datetime, timezone
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel

from .. import access, audit, config, database, errors, insights, live, member_detail, share_sessions, usage
from ..auth import firebase_admin, sessions
from ..auth.crypto import decrypt
from ..auth.deps import require_admin, require_admin_identity, require_session
from ..auth.sessions import aware
from ..services import developers_service

router = APIRouter(tags=["admin"])
log = logging.getLogger(__name__)

def _iso(dt) -> str | None:
    dt = aware(dt)
    return dt.isoformat() if dt else None


# ── The console's own sign-in ────────────────────────────────────────────────

# How recent the sign-in must be to open the console with it.
_FRESH_FOR = 10 * 60


def _origin(url: str) -> str:
    p = urlsplit(url)
    return f"{p.scheme}://{p.netloc}".lower()


def _console_info(admin: dict, until: datetime) -> dict:
    return {"email": admin.get("email", ""), "name": admin.get("name", ""), "until": _iso(until),
            # Owners choose the other admins.
            "owner": access.is_owner(admin.get("email", "")),
            # The app's address, for links out of the console, when it's a different site.
            "app_url": config.APP_URL if config.ADMIN_APP_URL else None}


@router.post("/api/admin/session")
def open_console(request: Request, admin: dict = Depends(require_admin_identity),
                 claims: dict = Depends(require_session)):
    # Browsers set Origin themselves, so a script running on the app's site can't
    # open the console with the session it finds there.
    if config.ADMIN_APP_URL and request.headers.get("origin", "").lower() != _origin(config.ADMIN_APP_URL):
        raise HTTPException(403, {"code": "wrong_site", "message": "Sign in on the admin console's own address."})
    if time.time() - float(claims.get("auth_time") or 0) > _FRESH_FOR:
        raise HTTPException(403, {"code": "sign_in_again", "message": "Sign in again to open the admin console."})
    until = sessions.open_console(request.state.session_id)
    method = (claims.get("firebase") or {}).get("sign_in_provider")
    audit.record(request, admin, "console_opened",
                 detail={"github.com": "with GitHub", "password": "with a password"}.get(method, ""))
    return _console_info(admin, until)


@router.get("/api/admin/session")
def console_session(request: Request, admin: dict = Depends(require_admin)):
    return _console_info(admin, sessions.console_open(request.state.session_id))


# ── Errors and activity ──────────────────────────────────────────────────────

@router.get("/api/admin/errors")
def list_problems(days: int = Query(0, ge=0, le=3660, description="0 = all time"), source: Literal["signin", "connect", "sync", "api", "page"] | None = None,
                  admin: dict = Depends(require_admin)):
    return {"problems": errors.problems(days, source)}


@router.get("/api/admin/errors/{problem}")
def problem_occurrences(problem: str, page: int = Query(1, ge=1, le=5000), admin: dict = Depends(require_admin)):
    return errors.occurrences(problem, page)


class ProblemBody(BaseModel):
    fixed: bool


@router.put("/api/admin/errors/{problem}")
def mark_problem(problem: str, body: ProblemBody, request: Request, admin: dict = Depends(require_admin)):
    if not errors.mark(problem, body.fixed, admin["email"]):
        raise HTTPException(404, {"code": "not_found", "message": "That problem is no longer stored."})
    last = errors.occurrences(problem, limit=1)["items"][0]
    audit.record(request, admin, "problem_fixed" if body.fixed else "problem_reopened",
                 detail=f"{last['code'] or last['message']} · {last['where']}")
    return {"ok": True}


@router.get("/api/admin/live")
def live_now(admin: dict = Depends(require_admin)):
    """What is running right now: syncs with their progress and log, followers
    checks, Year in Pulse, the weekly list behind ranks, and what finished lately."""
    return live.snapshot()


_NOT_STARTED = {
    "running": (409, "It's already updating."),
    "paused": (409, "GitHub asked us to wait. It carries on by itself."),
    "too_soon": (429, "It was updated in the last 24 hours. Try again later."),
    "no worker": (503, "The sync worker isn't set up here."),
}


@router.post("/api/admin/live/ranks-list")
def update_ranks_list(request: Request, admin: dict = Depends(require_admin)):
    """Update the shared list behind ranks now, instead of waiting for its week."""
    result = developers_service.ask()
    if result in _NOT_STARTED:
        status, message = _NOT_STARTED[result]
        raise HTTPException(status, {"code": result.replace(" ", "_"), "message": message})
    audit.record(request, admin, "ranks_list_updated")
    return {"ok": True}


@router.get("/api/admin/activity")
def admin_activity(page: int = Query(1, ge=1, le=5000), admin: dict = Depends(require_admin)):
    return audit.recent(page)


@router.get("/api/admin/members/{email}")
def one_member(email: str, admin: dict = Depends(require_admin)):
    """One member's account health: connection, syncs, sessions, problems and a
    timeline. Numbers and statuses only, never what's on their dashboard."""
    try:
        found = member_detail.get(access.normalize_email(email))
    except access.AccessError as e:
        raise HTTPException(e.status, {"code": e.code, "message": e.message})
    if not found:
        raise HTTPException(404, {"code": "not_a_member", "message": "There's no member with that email."})
    return found


@router.get("/api/admin/overview")
def overview(admin: dict = Depends(require_admin)):
    db = database.get_db()
    members = access.list_members()
    users = list(db["users"].find({}, {
        "email": 1, "github.login": 1, "github.data_id": 1, "github.token_enc": 1,
        "github.token_revoked_at": 1, "github.token_revoked_reason": 1,
    }))

    # ── GitHub connections and syncs ──
    reconnect = []
    connected = 0
    by_account: dict = {}
    for u in users:
        gh = u.get("github") or {}
        if not gh.get("token_enc"):
            continue
        connected += 1
        account = gh.get("data_id") or u["_id"]
        by_account.setdefault(account, {"login": gh.get("login"), "people": []})["people"].append(u.get("email", ""))
        if gh.get("token_revoked_at") or decrypt(gh.get("token_enc", "")) is None:
            reason = gh.get("token_revoked_reason") or {}
            reconnect.append({
                "email": u.get("email", ""),
                "login": gh.get("login"),
                "since": _iso(gh.get("token_revoked_at")),
                "reason": "token_refused" if gh.get("token_revoked_at") else "token_unreadable",
                "request": reason.get("request"),
            })

    jobs = {j["_id"]: j for j in db["sync_jobs"].find({"_id": {"$in": list(by_account)}})}
    last = {m["_id"]: m for m in db["meta"].find(
        {"_id": {"$in": [f"sync:{a}" for a in by_account]}}, {"last_sync_at": 1})}
    accounts = []
    for account, info in by_account.items():
        job = jobs.get(account) or {}
        accounts.append({
            "login": info["login"],
            "people": sorted(info["people"]),
            "last_sync_at": _iso((last.get(f"sync:{account}") or {}).get("last_sync_at")),
            "status": job.get("status") or "never",
            "error": job.get("error") if job.get("status") == "failed" else None,
            "finished_at": _iso(job.get("finished_at")),
        })
    accounts.sort(key=lambda a: (a["status"] != "failed", a["last_sync_at"] or ""))

    return {
        "people": {
            "members": len(members),
            "signed_up": sum(1 for m in members if m["signed_up"]),
            "admins": sum(1 for m in members if m["role"] == "admin"),
            "github_connected": connected,
            "needs_reconnect": len(reconnect),
        },
        "plans": {
            "free": sum(1 for m in members if m["plan"] == "free"),
            # Paid plans, either tier.
            "pro_paid": sum(1 for m in members if m["plan"] != "free" and m["paid"]),
            "pro_granted": sum(1 for m in members if m["plan"] != "free" and not m["paid"] and m["granted"]),
            "pro_other": sum(1 for m in members if m["plan"] != "free" and not m["paid"] and not m["granted"]),
            "by_tier": {p: sum(1 for m in members if m["plan"] == p) for p in ("free", "pro", "pro_max")},
        },
        "reconnect": reconnect,
        "open_problems": errors.open_count(),
        "accounts": accounts,
    }


@router.get("/api/admin/insights")
def usage_insights(
    days: int = Query(30, ge=0, le=3660, description="0 = all time"),
    include_admins: bool = Query(True),
    include_shared: bool = Query(False, description="add visits to shared pages of tracked profiles"),
    tz: int = Query(0, ge=-14 * 60, le=14 * 60, description="viewer's offset from UTC, in minutes east"),
    admin: dict = Depends(require_admin),
):
    """Who's online, last seen, sessions, time spent and what's stored."""
    return insights.compute(days, include_admins, tz, include_shared)


@router.get("/api/admin/metrics")
def usage_metrics(include_admins: bool = Query(False),
                  tz: int = Query(0, ge=-14 * 60, le=14 * 60, description="viewer's offset from UTC, in minutes east"),
                  admin: dict = Depends(require_admin)):
    """All-time totals: accounts, people who used it, sessions and hours, per person."""
    return usage.compute(include_admins, tz)


# ── Sessions ─────────────────────────────────────────────────────────────────

@router.get("/api/admin/sessions")
def list_sessions(
    request: Request,
    status: Literal["active", "signed_in"] = Query("signed_in"),
    email: str | None = Query(None, max_length=254),
    include_shared: bool = Query(False),
    admin: dict = Depends(require_admin),
):
    now = datetime.now(timezone.utc)
    if status == "active":
        q = {"ended_at": None, "last_seen_at": {"$gte": now - sessions.ACTIVE_WINDOW}}
    else:
        # Ended and replaced sessions are kept only so their tokens stay refused.
        q = {"ended_at": None}
    if email:
        q["email"] = email.strip().lower()
    current = getattr(request.state, "session_id", None)
    docs = database.get_db()["sessions"].find(q).sort("last_seen_at", -1).limit(500)
    out = [sessions.public_session(d, current) for d in docs]
    if include_shared:
        # Shared-page visits: nobody signs in, so there is nothing to end.
        sq: dict = {"last_seen_at": {"$gte": now - sessions.ACTIVE_WINDOW}} if status == "active" else {}
        if email:
            sq["login"] = {"$regex": f"^{re.escape(email.strip().lstrip('@'))}$", "$options": "i"}
        visits = database.get_db()["share_sessions"].find(sq).sort("last_seen_at", -1).limit(500)
        out += [share_sessions.public_session(d, sessions.ACTIVE_WINDOW) for d in visits]
        out.sort(key=lambda s: s["last_seen_at"] or "", reverse=True)
    return out


@router.post("/api/admin/sessions/{sid}/end")
def end_session(sid: str, request: Request, admin: dict = Depends(require_admin)):
    if not sessions.end(sid, f"admin:{admin['email']}"):
        raise HTTPException(404, {"code": "session_not_found", "message": "That session has already ended."})
    ended = database.get_db()["sessions"].find_one({"_id": sid}, {"email": 1}) or {}
    audit.record(request, admin, "session_ended", ended.get("email", ""))
    log.info("Admin %s ended session %s", admin.get("_id"), sid.split(":")[-1])
    return {"ok": True}


@router.post("/api/admin/members/{email}/sign-out")
def sign_out_everywhere(email: str, request: Request, admin: dict = Depends(require_admin)):
    """End every session of a member, on every device, and stop Firebase from
    refreshing their existing sign-ins."""
    email = access.normalize_email(email)
    uids = {u["firebase_uid"] for u in database.get_db()["users"].find(
        {"email": email, "firebase_uid": {"$exists": True}}, {"firebase_uid": 1})}
    uids |= set(database.get_db()["sessions"].distinct("uid", {"email": email}))
    if not uids:
        raise HTTPException(404, {"code": "not_a_member", "message": "They haven't signed in yet."})
    ended = sum(sessions.end_all(uid, f"admin:{admin['email']}") for uid in uids)
    firebase_ok = all(firebase_admin.revoke_refresh_tokens(uid) for uid in uids)
    audit.record(request, admin, "signed_out_everywhere", email, f"{ended} session{'' if ended == 1 else 's'}")
    log.info("Admin %s signed out a member everywhere (%d sessions)", admin.get("_id"), ended)
    return {"ended": ended, "firebase_revoked": firebase_ok}
