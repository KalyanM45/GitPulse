"""Tracked profiles: the public GitHub data of someone who hasn't connected yet.

An admin adds a GitHub username. GitPulse then syncs that account's public data
(profile, followers, following, public repositories, stars, contributions) once a
day with the admin's own GitHub token, and the admin can share the dashboard with
the person: a link that can't be guessed, plus a short access code sent
separately. The shared page is read-only and invites them to connect GitHub.

Owner-only data (traffic, referrers, profile views) needs the person's own
token, so a public-only sync never asks for it and never counts a day as one
when traffic was recorded (repo_service.record_sync_day).

The account is registered in `github_accounts` like any other, so when the
person signs up with GitHub they get the same data id: the history collected
while they were tracked becomes theirs, and tracking stops (the profile is
"claimed"), along with the shared link.
"""

import hashlib
import hmac
import logging
import secrets
import time
from dataclasses import replace
from datetime import datetime, timedelta, timezone

from bson import ObjectId
from fastapi import HTTPException, Request
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError
from starlette.concurrency import run_in_threadpool

from . import database
from .tenant import Tenant, set_current, use

log = logging.getLogger(__name__)

SYNC_EVERY = timedelta(hours=24)
# Wrong codes allowed before the link locks for LOCK_FOR.
MAX_FAILURES = 8
LOCK_FOR = timedelta(minutes=15)
# Access codes: 8 characters, without look-alikes (0/O, 1/I/L).
_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
CODE_LENGTH = 8


class TrackedError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _col():
    return database.get_db()["tracked_profiles"]


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(dt):
    return dt.replace(tzinfo=timezone.utc) if dt is not None and dt.tzinfo is None else dt


def _iso(dt) -> str | None:
    dt = _aware(dt)
    return dt.isoformat() if dt else None


# ── Access codes ──────────────────────────────────────────────────────────────

def new_code() -> str:
    return "".join(secrets.choice(_ALPHABET) for _ in range(CODE_LENGTH))


def normalize_code(code: str) -> str:
    return "".join(ch for ch in (code or "").upper() if ch.isalnum())


def _hash_code(code: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac("sha256", normalize_code(code).encode(), bytes.fromhex(salt), 100_000).hex()


def _code_fields(code: str) -> dict:
    salt = secrets.token_hex(16)
    return {"code_salt": salt, "code_hash": _hash_code(code, salt)}


# ── Claimed: the person connected GitHub themselves ───────────────────────────

def _claimed(doc: dict) -> bool:
    if doc.get("claimed_at"):
        return True
    if database.get_db()["users"].find_one({"github.data_id": doc["data_id"]}, {"_id": 1}):
        _col().update_one({"_id": doc["_id"]}, {"$set": {"claimed_at": _now()}})
        doc["claimed_at"] = _now()
        return True
    return False


# ── Admin ─────────────────────────────────────────────────────────────────────

def _admin_tenant(admin: dict) -> Tenant:
    from .github_account import tenant_for

    t = tenant_for(admin)
    if t is None or (admin.get("github") or {}).get("token_revoked_at"):
        raise TrackedError(409, "github_not_connected",
                           "Connect your own GitHub account first: tracked profiles are synced with it.")
    return t


def add(login: str, admin: dict) -> tuple[dict, str]:
    """Start tracking a GitHub user. Returns (profile, access code); the code is
    shown once and only its hash is kept."""
    from .github_account import _accounts, _data_id_for
    from .services import sync_runner
    from .services.github_service import fetch_user_by_login

    login = (login or "").strip().lstrip("@")
    if not login or len(login) > 39:
        raise TrackedError(400, "invalid_login", "Enter a GitHub username.")
    admin_tenant = _admin_tenant(admin)
    with use(admin_tenant):
        gh = fetch_user_by_login(login)
    if not gh:
        raise TrackedError(404, "github_user_not_found", f"GitHub has no user @{login}.")
    if gh.get("type") != "User":
        raise TrackedError(400, "not_a_user", f"@{gh['login']} is an organization; only people can be tracked.")

    db = database.get_db()
    if db["users"].find_one({"github.id": gh["id"]}, {"_id": 1}) or db["users"].find_one(
            {"github_link.id": gh["id"]}, {"_id": 1}):
        raise TrackedError(409, "already_member", f"@{gh['login']} already uses GitPulse.")
    if _col().find_one({"github_id": gh["id"]}, {"_id": 1}):
        raise TrackedError(409, "already_tracked", f"@{gh['login']} is already tracked.")
    if _accounts().find_one({"_id": gh["id"]}, {"_id": 1}):
        # Data from an earlier connection may include owner-only figures (traffic),
        # which must never reach a shared page.
        raise TrackedError(409, "has_private_data",
                           f"GitPulse already holds data from @{gh['login']}'s own connection, "
                           "so it can't be tracked publicly.")

    data_id = _data_id_for(gh["id"], gh["login"], {"_id": ObjectId()})
    code = new_code()
    now = _now()
    doc = {
        "github_id": gh["id"],
        "login": gh["login"],
        "name": gh.get("name") or "",
        "avatar_url": gh.get("avatar_url") or "",
        "data_id": data_id,
        "added_by": admin["_id"],
        "added_at": now,
        "share_token": secrets.token_urlsafe(24),
        **_code_fields(code),
        "failures": 0,
        "next_sync_at": now + SYNC_EVERY,
    }
    try:
        doc["_id"] = _col().insert_one(doc).inserted_id
    except DuplicateKeyError:
        raise TrackedError(409, "already_tracked", f"@{gh['login']} is already tracked.")

    sync_runner.start_job(_sync_tenant(doc, admin_tenant), trigger="manual", started_by=admin["_id"])
    return public(doc), code


def _find(profile_id: str) -> dict:
    try:
        doc = _col().find_one({"_id": ObjectId(profile_id)})
    except Exception:
        doc = None
    if not doc:
        raise TrackedError(404, "not_found", "No such tracked profile.")
    return doc


def public(doc: dict) -> dict:
    """What the admin console shows (never the code or its hash)."""
    from .services import sync_runner

    meta = database.get_db()["meta"].find_one({"_id": f"sync:{doc['data_id']}"}, {"last_sync_at": 1}) or {}
    job = sync_runner.job_status(doc["data_id"])
    return {
        "id": str(doc["_id"]),
        "login": doc["login"],
        "name": doc.get("name") or "",
        "avatar_url": doc.get("avatar_url") or "",
        "added_at": _iso(doc.get("added_at")),
        "share_token": doc["share_token"],
        "claimed": bool(doc.get("claimed_at")),
        "claimed_at": _iso(doc.get("claimed_at")),
        "last_sync_at": _iso(meta.get("last_sync_at")),
        "next_sync_at": _iso(doc.get("next_sync_at")),
        "job": job,
        "views": doc.get("views", 0),
        "last_viewed_at": _iso(doc.get("last_viewed_at")),
        "locked_until": _iso(doc.get("locked_until")),
    }


def list_all() -> list[dict]:
    out = []
    for doc in _col().find({}, sort=[("added_at", -1)]):
        _claimed(doc)
        out.append(public(doc))
    return out


def rotate(profile_id: str, link: bool = False) -> tuple[dict, str]:
    """A new access code (and, with link, a new link: the old one stops working)."""
    doc = _find(profile_id)
    code = new_code()
    changes = {**_code_fields(code), "failures": 0, "locked_until": None}
    if link:
        changes["share_token"] = secrets.token_urlsafe(24)
    doc = _col().find_one_and_update({"_id": doc["_id"]}, {"$set": changes}, return_document=ReturnDocument.AFTER)
    return public(doc), code


def sync_now(profile_id: str, admin: dict) -> dict:
    from .services import sync_runner

    doc = _find(profile_id)
    if _claimed(doc):
        raise TrackedError(409, "claimed", f"@{doc['login']} connected GitHub: their own syncs keep it fresh.")
    tenant = tenant_for_tracked(doc["data_id"], prefer=admin)
    if tenant is None:
        raise TrackedError(409, "github_not_connected", "No admin has a working GitHub connection to sync with.")
    if not sync_runner.start_job(tenant, trigger="manual", started_by=admin["_id"]):
        raise TrackedError(409, "sync_running", "A sync is already running.")
    return public(doc)


def remove(profile_id: str) -> None:
    """Stop tracking and delete what was collected (unless the person has since
    connected: then the data is theirs and stays)."""
    from .github_account import DATA_COLLECTIONS

    doc = _find(profile_id)
    _col().delete_one({"_id": doc["_id"]})
    if _claimed(doc):
        return
    db = database.get_db()
    for name in DATA_COLLECTIONS:
        db[name].delete_many({"owner_id": doc["data_id"]})
    db["github_accounts"].delete_one({"_id": doc["github_id"], "data_id": doc["data_id"]})
    db["sync_jobs"].delete_one({"_id": doc["data_id"], "status": {"$nin": ["running", "queued"]}})
    db["meta"].delete_one({"_id": f"sync:{doc['data_id']}"})


# ── Syncing ───────────────────────────────────────────────────────────────────

def _sync_tenant(doc: dict, token_tenant: Tenant) -> Tenant:
    """Syncs the tracked account's data, by its login, with an admin's token."""
    return replace(token_tenant, user_id=doc["data_id"], github_id=doc["github_id"],
                   github_login=doc["login"], public_repos=None, public_only=True)


def tenant_for_tracked(data_id, prefer: dict | None = None) -> Tenant | None:
    """The sync tenant of a tracked (unclaimed) account: the admin who added it,
    or else any admin with a working GitHub connection."""
    from . import access
    from .github_account import tenant_for

    doc = _col().find_one({"data_id": data_id})
    if not doc or _claimed(doc):
        return None
    users = database.get_db()["users"]
    candidates = [prefer] if prefer else []
    candidates.append(users.find_one({"_id": doc["added_by"]}))
    candidates += list(users.find({"github.token_enc": {"$exists": True},
                                   "github.token_revoked_at": {"$exists": False}}))
    for u in candidates:
        if not u or (u.get("github") or {}).get("token_revoked_at") or not access.is_admin(u.get("email", "")):
            continue
        t = tenant_for(u)
        if t:
            return _sync_tenant(doc, t)
    return None


def dispatch(now: datetime | None = None, limit: int = 20) -> dict:
    """Start the tracked profiles' daily syncs that are due (from cron.dispatch)."""
    from .services import sync_runner

    now = now or _now()
    counts = {"started": 0, "claimed": 0, "no_token": 0, "busy": 0}
    for doc in _col().find({"next_sync_at": {"$lte": now}, "claimed_at": {"$exists": False}}).limit(limit):
        if _col().update_one({"_id": doc["_id"], "next_sync_at": doc["next_sync_at"]},
                             {"$set": {"next_sync_at": now + SYNC_EVERY}}).modified_count == 0:
            continue  # another run took it
        if _claimed(doc):
            counts["claimed"] += 1
            continue
        tenant = tenant_for_tracked(doc["data_id"])
        if tenant is None:
            counts["no_token"] += 1
        elif sync_runner.start_job(tenant, trigger="scheduled"):
            counts["started"] += 1
        else:
            counts["busy"] += 1
    return counts


# ── The shared page ───────────────────────────────────────────────────────────

def _deny(status: int, code: str, message: str):
    raise TrackedError(status, code, message)


def open_share(token: str, code: str, count_view: bool = False) -> dict:
    """Check a link and its access code. Wrong codes are counted; too many lock
    the link for a while, so a code can't be guessed."""
    if not token or len(token) > 64:
        _deny(404, "share_not_found", "This link isn't valid.")
    doc = _col().find_one({"share_token": token})
    if not doc:
        _deny(404, "share_not_found", "This link isn't valid any more. Ask for a new one.")
    if _claimed(doc):
        _deny(410, "share_claimed", f"@{doc['login']} connected GitHub, so this shared page has closed. "
                                    "Sign in to see the full dashboard.")
    now = _now()
    locked = _aware(doc.get("locked_until"))
    if locked and locked > now:
        _deny(429, "share_locked", "Too many wrong codes. Try again in a few minutes.")
    if not hmac.compare_digest(_hash_code(code, doc["code_salt"]), doc["code_hash"]):
        failures = doc.get("failures", 0) + 1
        update = {"$set": {"failures": failures}}
        if failures >= MAX_FAILURES:
            update = {"$set": {"failures": 0, "locked_until": now + LOCK_FOR}}
        _col().update_one({"_id": doc["_id"]}, update)
        _deny(401, "share_code_wrong", "That code isn't right. Check it and try again.")
    if count_view:
        _col().update_one({"_id": doc["_id"]}, {"$set": {"failures": 0, "last_viewed_at": now},
                                                "$inc": {"views": 1}})
    elif doc.get("failures"):
        _col().update_one({"_id": doc["_id"]}, {"$set": {"failures": 0}})
    return doc


def share_info(doc: dict) -> dict:
    """What the shared page shows about whose data it is."""
    meta = database.get_db()["meta"].find_one({"_id": f"sync:{doc['data_id']}"}, {"last_sync_at": 1}) or {}
    return {
        "login": doc["login"],
        "name": doc.get("name") or doc["login"],
        "avatar_url": doc.get("avatar_url") or "",
        "tracked_since": _iso(doc.get("added_at")),
        "last_sync_at": _iso(meta.get("last_sync_at")),
    }


def _share_tenant(doc: dict) -> Tenant:
    names = {r["name"] for r in database.get_db()["repo_snapshots"].find(
        {"owner_id": doc["data_id"], "is_private": {"$ne": True}}, {"name": 1})}
    # public_repos set: the read-only view (no sync job shown, private hidden).
    return Tenant(user_id=doc["data_id"], github_id=doc["github_id"], github_login=doc["login"],
                  github_token="", public_repos=frozenset(names), public_only=True)


# A shared page makes a dozen requests at once; a code checked in the last
# minute isn't hashed again. Keyed by a digest, so codes aren't kept in memory.
_CACHE_SECONDS = 60
_verified: dict[str, tuple[float, Tenant]] = {}


def _cached_tenant(token: str, code: str) -> Tenant:
    key = hashlib.sha256(f"{token}:{normalize_code(code)}".encode()).hexdigest()
    hit = _verified.get(key)
    if hit and time.monotonic() - hit[0] < _CACHE_SECONDS:
        return hit[1]
    tenant = _share_tenant(open_share(token, code))
    if len(_verified) > 500:
        _verified.clear()
    _verified[key] = (time.monotonic(), tenant)
    return tenant


async def require_share_tenant(request: Request) -> Tenant:
    """Guard for /shared/api/*: the link's token and access code in headers
    (X-Share-Token, X-Share-Code), GET only, scoped to that tracked account."""
    if request.method != "GET":
        raise HTTPException(403, {"code": "share_read_only", "message": "This shared page is read-only."})
    token = request.headers.get("x-share-token", "")
    code = request.headers.get("x-share-code", "")
    try:
        tenant = await run_in_threadpool(_cached_tenant, token, code)
    except TrackedError as e:
        raise HTTPException(e.status, {"code": e.code, "message": e.message})
    set_current(tenant)
    return tenant
