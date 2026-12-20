"""/api/admin/* for the admin console: the overview, usage insights and sign-in sessions.

Members, plans and passwords live in routes/access.py.
"""

import logging
import re
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from .. import access, database, insights, share_sessions, usage
from ..auth import firebase_admin, sessions
from ..auth.crypto import decrypt
from ..auth.deps import require_admin
from ..auth.sessions import aware

router = APIRouter(tags=["admin"])
log = logging.getLogger(__name__)

def _iso(dt) -> str | None:
    dt = aware(dt)
    return dt.isoformat() if dt else None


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
def usage_metrics(include_admins: bool = Query(False), admin: dict = Depends(require_admin)):
    """All-time totals: accounts, people who used it, sessions and hours, per person."""
    return usage.compute(include_admins)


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
def end_session(sid: str, admin: dict = Depends(require_admin)):
    if not sessions.end(sid, f"admin:{admin['email']}"):
        raise HTTPException(404, {"code": "session_not_found", "message": "That session has already ended."})
    log.info("Admin %s ended session %s", admin.get("_id"), sid.split(":")[-1])
    return {"ok": True}


@router.post("/api/admin/members/{email}/sign-out")
def sign_out_everywhere(email: str, admin: dict = Depends(require_admin)):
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
    log.info("Admin %s signed out a member everywhere (%d sessions)", admin.get("_id"), ended)
    return {"ended": ended, "firebase_revoked": firebase_ok}
