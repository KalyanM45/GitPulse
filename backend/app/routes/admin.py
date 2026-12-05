"""/api/admin/* for the admin console: the overview figures and sign-in sessions.

Access requests, invites, plans and passwords live in routes/access.py.
"""

import logging
from collections import Counter
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from .. import access, database
from ..auth import firebase_admin, sessions
from ..auth.crypto import decrypt
from ..auth.deps import require_admin
from ..auth.sessions import aware

router = APIRouter(tags=["admin"])
log = logging.getLogger(__name__)

_DAYS = 30


def _iso(dt) -> str | None:
    dt = aware(dt)
    return dt.isoformat() if dt else None


def _daily(dates: list[datetime], since: datetime) -> dict[str, int]:
    counts = Counter(aware(d).date().isoformat() for d in dates if d and aware(d) >= since)
    return counts


@router.get("/api/admin/overview")
def overview(admin: dict = Depends(require_admin)):
    db = database.get_db()
    now = datetime.now(timezone.utc)
    since = (now - timedelta(days=_DAYS - 1)).replace(hour=0, minute=0, second=0, microsecond=0)

    members = access.list_members()
    users = list(db["users"].find({}, {
        "email": 1, "name": 1, "created_at": 1, "last_seen_at": 1, "firebase_uid": 1,
        "github.login": 1, "github.data_id": 1, "github.token_enc": 1,
        "github.token_revoked_at": 1, "github.token_revoked_reason": 1,
    }))

    def seen_within(delta: timedelta) -> int:
        return sum(1 for u in users if u.get("last_seen_at") and now - aware(u["last_seen_at"]) <= delta)

    active_now = len(db["sessions"].distinct("uid", {
        "ended_at": None, "last_seen_at": {"$gte": now - sessions.ACTIVE_WINDOW}}))

    # ── Day by day ──
    signups = _daily([u.get("created_at") for u in users], since)
    sign_ins = _daily([s["signed_in_at"] for s in db["sessions"].find(
        {"signed_in_at": {"$gte": since}}, {"signed_in_at": 1})], since)
    daily = []
    for i in range(_DAYS):
        day = (since + timedelta(days=i)).date().isoformat()
        daily.append({"day": day, "signups": signups.get(day, 0), "sign_ins": sign_ins.get(day, 0)})

    # ── Devices used in the last 30 days ──
    browsers: Counter = Counter()
    systems: Counter = Counter()
    for s in db["sessions"].find({"last_seen_at": {"$gte": now - timedelta(days=_DAYS)}}, {"user_agent": 1}):
        d = sessions.device(s.get("user_agent", ""))
        browsers[d["browser"]] += 1
        systems[d["os"]] += 1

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

    pending = db["access_requests"].count_documents({"status": "pending"})
    recent = [sessions.public_session(s) for s in db["sessions"].find().sort("signed_in_at", -1).limit(8)]

    return {
        "people": {
            "members": len(members),
            "signed_up": sum(1 for m in members if m["signed_up"]),
            "admins": sum(1 for m in members if m["role"] == "admin"),
            "pending_requests": pending,
            "github_connected": connected,
            "needs_reconnect": len(reconnect),
        },
        "plans": {
            "free": sum(1 for m in members if m["plan"] == "free"),
            "pro_paid": sum(1 for m in members if m["plan"] == "pro" and m["paid"]),
            "pro_granted": sum(1 for m in members if m["plan"] == "pro" and not m["paid"] and m["granted"]),
            "pro_other": sum(1 for m in members if m["plan"] == "pro" and not m["paid"] and not m["granted"]),
        },
        "activity": {
            "active_now": active_now,
            "day": seen_within(timedelta(days=1)),
            "week": seen_within(timedelta(days=7)),
            "month": seen_within(timedelta(days=30)),
        },
        "daily": daily,
        "browsers": [{"name": k, "count": v} for k, v in browsers.most_common()],
        "systems": [{"name": k, "count": v} for k, v in systems.most_common()],
        "reconnect": reconnect,
        "accounts": accounts,
        "recent_sign_ins": recent,
    }


# ── Sessions ─────────────────────────────────────────────────────────────────

@router.get("/api/admin/sessions")
def list_sessions(
    request: Request,
    status: Literal["active", "signed_in", "ended", "all"] = Query("signed_in"),
    email: str | None = Query(None, max_length=254),
    admin: dict = Depends(require_admin),
):
    now = datetime.now(timezone.utc)
    q: dict = {}
    if status == "active":
        q = {"ended_at": None, "last_seen_at": {"$gte": now - sessions.ACTIVE_WINDOW}}
    elif status == "signed_in":
        q = {"ended_at": None}
    elif status == "ended":
        q = {"ended_at": {"$ne": None}}
    if email:
        q["email"] = email.strip().lower()
    current = getattr(request.state, "session_id", None)
    docs = database.get_db()["sessions"].find(q).sort("last_seen_at", -1).limit(500)
    return [sessions.public_session(d, current) for d in docs]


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
