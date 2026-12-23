"""Members grouped by where they are, for choosing who to email. Also those who started
signing up and never got in (stage "verify"): they can only get the sign-up reminder.

Each person is at one stage. Having run into a problem is separate: it can happen
to anyone. Statuses only, never what's on their dashboard.
"""

from datetime import datetime, timedelta, timezone

from .. import access, database, unfinished
from ..auth.crypto import decrypt
from ..auth.sessions import aware
from . import delivery
from .invites import email_hash

QUIET_AFTER = timedelta(days=14)
_PROBLEMS_FROM = timedelta(days=30)


def _iso(dt) -> str | None:
    dt = aware(dt)
    return dt.isoformat() if dt else None


def _stage(user: dict, synced: set[str], now: datetime) -> str:
    gh = user.get("github") or {}
    if not gh.get("token_enc"):
        return "reconnect" if user.get("github_link") else "connect"
    if gh.get("token_revoked_at") or decrypt(gh["token_enc"]) is None:
        return "reconnect"
    if str(gh.get("data_id") or user["_id"]) not in synced:
        return "first_sync"
    seen = aware(user.get("last_seen_at"))
    return "quiet" if seen is None or now - seen > QUIET_AFTER else "active"


def everyone() -> list[dict]:
    """People with an account who may be emailed, newest first. Leaves out anyone
    deleting their account and, on an admins-only copy, everyone but admins."""
    db, now = database.get_db(), datetime.now(timezone.utc)
    admins = access.admin_emails()
    synced = {m["_id"].split(":", 1)[1] for m in
              db["meta"].find({"_id": {"$regex": "^sync:"}, "last_sync_at": {"$ne": None}}, {"_id": 1})}
    problems: dict[str, dict] = {}
    for e in db["error_events"].find({"at": {"$gte": now - _PROBLEMS_FROM}, "email": {"$type": "string"}},
                                     {"email": 1, "source": 1, "code": 1, "message": 1, "at": 1}).sort("at", -1):
        problems.setdefault(e["email"], {"source": e.get("source"), "at": _iso(e["at"]),
                                         "what": e.get("message") or e.get("code") or ""})
    last: dict[str, dict] = {}
    for m in db["email_log"].find({"status": "sent"}, {"email": 1, "subject": 1, "at": 1}).sort("at", -1):
        last.setdefault(m["email"], {"subject": m["subject"], "at": _iso(m["at"])})

    # Unsubscribed from an invite, before they had an account.
    stopped = list(db["email_contacts"].find({"email_opt_out_at": {"$ne": None}}, {"github_id": 1, "email": 1, "email_hash": 1}))
    ids, emails, hashes = ({r[k] for r in stopped if r.get(k)} for k in ("github_id", "email", "email_hash"))
    begun, dead, out = unfinished.people(), delivery.dead(), []
    for u in db["users"].find({"email": {"$type": "string"}}, {
            "email": 1, "name": 1, "created_at": 1, "last_seen_at": 1, "deletion": 1, "github_link.id": 1, "email_opt_out_at": 1,
            "github.login": 1, "github.avatar_url": 1, "github.data_id": 1, "github.token_enc": 1, "github.token_revoked_at": 1}):
        email = u["email"]
        if not email or u.get("deletion") or (access.admins_only() and email not in admins):
            continue
        out.append({
            "email": email, "name": u.get("name") or "", "admin": email in admins,
            "stage": "verify" if email in begun else _stage(u, synced, now),
            "joined_at": _iso(u.get("created_at")), "last_seen_at": _iso(u.get("last_seen_at")),
            "github_login": (u.get("github") or {}).get("login"), "avatar_url": (u.get("github") or {}).get("avatar_url"),
            "problem": problems.get(email), "last_email": last.get(email), "undeliverable": dead.get(email),
            "opted_out": bool(u.get("email_opt_out_at")) or (u.get("github_link") or {}).get("id") in ids
                         or email in emails or bool(hashes and email_hash(email) in hashes),
        })
    have = {p["email"] for p in out} | {u["email"] for u in db["users"].find({"deletion": {"$ne": None}}, {"email": 1})}
    for email, b in begun.items():
        if email in have or (access.admins_only() and email not in admins):
            continue
        out.append({
            "email": email, "name": b["name"], "admin": email in admins, "stage": "verify", "joined_at": _iso(b["created_at"]),
            "last_seen_at": None, "github_login": None, "avatar_url": None, "problem": problems.get(email),
            "last_email": last.get(email), "undeliverable": dead.get(email), "opted_out": email in emails or bool(hashes and email_hash(email) in hashes),
        })
    return sorted(out, key=lambda p: p["joined_at"] or "", reverse=True)
