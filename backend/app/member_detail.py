"""One member's account health, for their page in the admin console.

Statuses and counts only: whether GitHub is connected, how syncs went, devices,
problems. Repository names, traffic, followers and the rest of what's on their
dashboard are never read here.
"""

from datetime import datetime, timezone

from . import access, audit, database, errors, unfinished
from .auth import sessions
from .auth.crypto import decrypt
from .auth.sessions import aware


def _iso(dt) -> str | None:
    dt = aware(dt)
    return dt.isoformat() if dt else None


def get(email: str) -> dict | None:
    db = database.get_db()
    member = next((m for m in access.list_members(unfinished.people()) if m["email"] == email), None)
    if member is None:
        return None
    user = db["users"].find_one({"email": email}) or {}
    uid = user.get("firebase_uid")
    gh = user.get("github") or {}
    account = (gh.get("data_id") or user.get("_id")) if gh else None

    session_docs = list(db["sessions"].find({"$or": [{"uid": uid}, {"email": email}]} if uid else {"email": email})
                        .sort("last_seen_at", -1).limit(20))
    runs = (list(db["sync_runs"].find({"account": account}).sort("started_at", -1).limit(10)) if account else [])
    problems = errors.of_person(uid, email, account)
    totals = (db["usage_totals"].find_one({"_id": uid}) if uid else None) or {}

    return {
        "member": member,
        "github": _github(db, gh, account) if gh.get("token_enc") else None,
        # Connected once, then disconnected: the account stays linked to them.
        "linked_login": (user.get("github_link") or {}).get("login"),
        "next_step": "verify" if member["unfinished"] else _next_step(user, gh, account, db),
        "syncs": [{
            "id": str(r["_id"]), "kind": r.get("kind", "full"), "trigger": r.get("trigger", "scheduled"),
            "status": r.get("status"), "started_at": _iso(r.get("started_at")), "duration_s": r.get("duration_s"),
            "error": r.get("error"),
        } for r in runs],
        "sessions": [sessions.public_session(s) for s in session_docs if not s.get("ended_at")],
        "usage": {"sessions": totals.get("sessions", 0), "minutes": totals.get("minutes", 0),
                  "active_days": totals.get("active_days", 0)},
        "problems": problems,
        "actions": audit.recent(limit=10, target=email)["items"],
        "timeline": _timeline(db, user, account, session_docs, problems),
    }


def _github(db, gh: dict, account) -> dict:
    job = db["sync_jobs"].find_one({"_id": account}) or {}
    meta = db["meta"].find_one({"_id": f"sync:{account}"}, {"last_sync_at": 1}) or {}
    due = db["sync_schedule"].find_one({"_id": account}, {"next_at": 1}) or {}
    working = not gh.get("token_revoked_at") and decrypt(gh["token_enc"]) is not None
    return {
        "login": gh.get("login"), "connected_at": _iso(gh.get("connected_at")), "working": working,
        "stopped_at": _iso(gh.get("token_revoked_at")), "scopes": gh.get("scopes") or [],
        "last_sync_at": _iso(meta.get("last_sync_at")), "next_sync_at": _iso(due.get("next_at")),
        "sync_status": job.get("status") or "never",
        "sync_error": job.get("error") if job.get("status") == "failed" else None,
        "repositories": db["repo_snapshots"].count_documents({"owner_id": account}),
        "followers": db["follower_snapshots"].count_documents({"owner_id": account}),
    }


def _next_step(user: dict, gh: dict, account, db) -> str:
    """Where they are on the way to a working dashboard."""
    if not user:
        return "sign_up"
    if not gh.get("token_enc"):
        return "reconnect" if user.get("github_link") else "connect"
    if gh.get("token_revoked_at") or decrypt(gh["token_enc"]) is None:
        return "reconnect"
    if not (db["meta"].find_one({"_id": f"sync:{account}"}, {"last_sync_at": 1}) or {}).get("last_sync_at"):
        return "first_sync"
    return "done"


def _timeline(db, user: dict, account, session_docs: list[dict], problems: list[dict]) -> list[dict]:
    items: list[tuple[datetime, str, str]] = []

    def add(at, kind: str, detail: str = "") -> None:
        if at:
            items.append((aware(at), kind, detail))

    add(user.get("created_at"), "joined")
    link, gh = user.get("github_link") or {}, user.get("github") or {}
    login = f"@{link.get('login') or gh.get('login')}"
    add(link.get("linked_at"), "github_linked", login)
    if gh.get("connected_at") and gh["connected_at"] != link.get("linked_at"):
        add(gh["connected_at"], "github_connected", login)
    add(gh.get("token_revoked_at"), "github_stopped", login)
    if account:
        first = db["sync_runs"].find_one({"account": account, "status": "done", "kind": "full"}, sort=[("started_at", 1)])
        if first:
            add(first.get("finished_at"), "first_sync")
    for s in session_docs:
        d = sessions.device(s.get("user_agent", ""))
        # When we first saw it: the sign-in itself can be older (a browser that
        # was still signed in from before sessions were recorded).
        add(s.get("first_seen_at"), "visited", f"{d['browser']} on {d['os']}")
    for p in problems:
        add(datetime.fromisoformat(p["at"]), "problem", p["code"] or p["message"])
    items.sort(key=lambda i: i[0], reverse=True)
    return [{"at": at.astimezone(timezone.utc).isoformat(), "kind": k, "detail": d} for at, k, d in items[:40]]
