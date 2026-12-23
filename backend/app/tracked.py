"""Tracked profiles: the public GitHub data of someone who hasn't connected yet.

An admin adds a GitHub username and gets a link to send the person: one URL that
carries a token that can't be guessed and a short access code. Nothing is synced
until the link is first opened, so a link nobody opens costs nothing; one not
opened within LINK_TTL stops working (the admin can send a new one).

The first visit starts the first sync. After that GitPulse syncs that account's
public data (profile, followers, following, public repositories, stars,
contributions) with an admin's own GitHub token, as often as it's looked at:
daily while someone visited in the last ACTIVE_FOR, weekly until IDLE_FOR,
then not at all until the next visit, which syncs straight away. The shared page
is read-only and invites the person to sign in with GitHub.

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
from collections.abc import Callable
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
# Sync cadence by the last visit: daily, then weekly, then paused.
ACTIVE_FOR = timedelta(days=7)
IDLE_FOR = timedelta(days=30)
IDLE_EVERY = timedelta(days=7)
# A link has to be opened within this long of being sent.
LINK_TTL = timedelta(days=14)
# A visit is written down at most this often (a page makes a dozen requests).
_VISIT_EVERY = timedelta(minutes=30)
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

def claimed(doc: dict) -> bool:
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
        # No sync until the link is opened (see visit).
        "next_sync_at": None,
        "link_expires_at": now + LINK_TTL,
    }
    try:
        doc["_id"] = _col().insert_one(doc).inserted_id
    except DuplicateKeyError:
        raise TrackedError(409, "already_tracked", f"@{gh['login']} is already tracked.")
    return public(doc), code


def find(profile_id: str) -> dict:
    try:
        doc = _col().find_one({"_id": ObjectId(profile_id)})
    except Exception:
        doc = None
    if not doc:
        raise TrackedError(404, "not_found", "No such tracked profile.")
    return doc


def next_sync(last_visit: datetime | None, now: datetime) -> datetime | None:
    """When to sync next, by how recently the shared page was looked at; None
    while nobody has opened it, or nobody has for IDLE_FOR (paused)."""
    last_visit = _aware(last_visit)
    if last_visit is None:
        return None
    idle = now - last_visit
    if idle <= ACTIVE_FOR:
        return now + SYNC_EVERY
    if idle <= IDLE_FOR:
        return now + IDLE_EVERY
    return None


def status(doc: dict, now: datetime | None = None) -> str:
    """claimed, not_opened, expired (never opened in time), active (synced
    daily), idle (weekly) or paused."""
    now = now or _now()
    if doc.get("claimed_at"):
        return "claimed"
    seen = _aware(doc.get("last_viewed_at"))
    if seen is None:
        expires = _aware(doc.get("link_expires_at"))
        return "expired" if expires and expires <= now else "not_opened"
    idle = now - seen
    return "active" if idle <= ACTIVE_FOR else "idle" if idle <= IDLE_FOR else "paused"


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
        "status": status(doc),
        "opened_at": _iso(doc.get("opened_at")),
        "link_expires_at": _iso(doc.get("link_expires_at")) if not doc.get("opened_at") else None,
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
        claimed(doc)
        out.append(public(doc))
    return out


def waiting() -> list[dict]:
    """Shared pages whose person hasn't signed up yet, newest first."""
    return [d for d in _col().find({"claimed_at": {"$exists": False}}, sort=[("added_at", -1)]) if not claimed(d)]


def new_link_code(doc: dict) -> tuple[str, Callable[[], None]]:
    """A new access code for a link nobody has opened, for an email that carries it,
    and how to put the old one back if the email couldn't go."""
    code = new_code()
    changes = {**_code_fields(code), "failures": 0, "locked_until": None, "link_expires_at": _now() + LINK_TTL}
    _col().update_one({"_id": doc["_id"]}, {"$set": changes})

    def undo() -> None:
        old = {k: doc.get(k) for k in changes}
        _col().update_one({"_id": doc["_id"], "code_hash": changes["code_hash"]}, {"$set": old})

    return code, undo


def rotate(profile_id: str, link: bool = False) -> tuple[dict, str]:
    """A new access code (and, with link, a new link: the old one stops working).
    A link not opened yet gets a fresh LINK_TTL to be opened in."""
    doc = find(profile_id)
    code = new_code()
    changes = {**_code_fields(code), "failures": 0, "locked_until": None}
    if link:
        changes["share_token"] = secrets.token_urlsafe(24)
    if not doc.get("opened_at"):
        changes["link_expires_at"] = _now() + LINK_TTL
    doc = _col().find_one_and_update({"_id": doc["_id"]}, {"$set": changes}, return_document=ReturnDocument.AFTER)
    return public(doc), code


def sync_now(profile_id: str, admin: dict) -> dict:
    from .services import sync_runner

    doc = find(profile_id)
    if claimed(doc):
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

    doc = find(profile_id)
    from . import share_sessions

    _col().delete_one({"_id": doc["_id"]})
    share_sessions.remove(doc["data_id"])
    if claimed(doc):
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


def admin_tenants(first: list | None = None):
    """Admins with a working GitHub connection, `first` ones first. Only admins
    lend their token (to tracked profiles and the shared list of developers), so
    only they are read."""
    from . import access
    from .config import ADMIN_EMAILS
    from .github_account import tenant_for

    candidates = list(first or [])
    candidates += list(database.get_db()["users"].find(
        {"$or": [{"email": {"$in": sorted(ADMIN_EMAILS)}}, {"role": "admin"}],
         "github.token_enc": {"$exists": True},
         "github.token_revoked_at": {"$exists": False}}))
    for u in candidates:
        if not u or (u.get("github") or {}).get("token_revoked_at") or not access.is_admin_user(u):
            continue
        t = tenant_for(u)
        if t:
            yield t


def tenant_for_tracked(data_id, prefer: dict | None = None) -> Tenant | None:
    """The sync tenant of a tracked (unclaimed) account: the admin who added it,
    or else any admin with a working GitHub connection."""
    doc = _col().find_one({"data_id": data_id})
    if not doc or claimed(doc):
        return None
    first = [prefer] if prefer else []
    first.append(database.get_db()["users"].find_one({"_id": doc["added_by"]}))
    t = next(admin_tenants(first), None)
    return _sync_tenant(doc, t) if t else None


def dispatch(now: datetime | None = None, limit: int = 20) -> dict:
    """Start the tracked profiles' daily syncs that are due (from cron.dispatch)."""
    from .services import sync_runner

    now = now or _now()
    counts = {"started": 0, "claimed": 0, "no_token": 0, "busy": 0, "paused": 0}
    for doc in _col().find({"next_sync_at": {"$lte": now}, "claimed_at": {"$exists": False}}).limit(limit):
        nxt = next_sync(doc.get("last_viewed_at"), now)
        if _col().update_one({"_id": doc["_id"], "next_sync_at": doc["next_sync_at"]},
                             {"$set": {"next_sync_at": nxt}}).modified_count == 0:
            continue  # another run took it
        if nxt is None:
            counts["paused"] += 1  # nobody has looked for IDLE_FOR: wait for a visit
            continue
        if claimed(doc):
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


def visit(doc: dict, now: datetime | None = None) -> None:
    """Someone is looking at the shared page. The first visit (and the first
    after syncs slowed down or paused) syncs straight away; then daily."""
    from .services import sync_runner

    now = now or _now()
    seen = _aware(doc.get("last_viewed_at"))
    if seen and now - seen < _VISIT_EVERY:
        return
    changes: dict = {"last_viewed_at": now}
    if not doc.get("opened_at"):
        changes["opened_at"] = now
    meta = database.get_db()["meta"].find_one({"_id": f"sync:{doc['data_id']}"}, {"last_sync_at": 1}) or {}
    last_sync = _aware(meta.get("last_sync_at"))
    due = last_sync is None or now - last_sync >= SYNC_EVERY
    nxt = _aware(doc.get("next_sync_at"))
    if due:
        changes["next_sync_at"] = now + SYNC_EVERY
    elif nxt is None or nxt > last_sync + SYNC_EVERY:
        changes["next_sync_at"] = last_sync + SYNC_EVERY  # back to daily
    # Only one request of the many a page makes wins the write, and syncs.
    query = {"_id": doc["_id"], "last_viewed_at": doc.get("last_viewed_at")}
    if _col().update_one(query, {"$set": changes}).modified_count == 0 or not due:
        return
    tenant = tenant_for_tracked(doc["data_id"])
    if tenant is not None:
        sync_runner.start_job(tenant, trigger="scheduled")


def open_share(token: str, code: str, count_view: bool = False) -> dict:
    """Check a link and its access code. Wrong codes are counted; too many lock
    the link for a while, so a code can't be guessed."""
    if not token or len(token) > 64:
        _deny(404, "share_not_found", "This link isn't valid.")
    doc = _col().find_one({"share_token": token})
    if not doc:
        _deny(404, "share_not_found", "This link isn't valid any more. Ask for a new one.")
    if claimed(doc):
        _deny(410, "share_claimed", f"@{doc['login']} connected GitHub, so this shared page has closed. "
                                    "Sign in to see the full dashboard.")
    now = _now()
    expires = _aware(doc.get("link_expires_at"))
    if not doc.get("opened_at") and expires and expires <= now:
        _deny(410, "share_expired", "This link has expired. Ask the person who sent it for a new one.")
    locked = _aware(doc.get("locked_until"))
    if locked and locked > now:
        _deny(429, "share_locked", "Too many wrong codes. Try again in a few minutes.")
    if not hmac.compare_digest(_hash_code(code, doc["code_salt"]), doc["code_hash"]):
        # Counted in the database ($inc), so guesses sent in parallel all count.
        after = _col().find_one_and_update({"_id": doc["_id"]}, {"$inc": {"failures": 1}},
                                           {"failures": 1}, return_document=ReturnDocument.AFTER)
        if after and after.get("failures", 0) >= MAX_FAILURES:
            _col().update_one({"_id": doc["_id"]}, {"$set": {"failures": 0, "locked_until": now + LOCK_FOR}})
        _deny(401, "share_code_wrong", "That code isn't right. Check it and try again.")
    if count_view:
        _col().update_one({"_id": doc["_id"]}, {"$set": {"failures": 0}, "$inc": {"views": 1}})
    elif doc.get("failures"):
        _col().update_one({"_id": doc["_id"]}, {"$set": {"failures": 0}})
    visit(doc, now)
    return doc


def share_info(doc: dict) -> dict:
    """What the shared page shows about whose data it is, and the sync running
    for it (the first visit waits for the first sync)."""
    from .services import sync_runner

    meta = database.get_db()["meta"].find_one({"_id": f"sync:{doc['data_id']}"}, {"last_sync_at": 1}) or {}
    return {
        "job": sync_runner.job_status(doc["data_id"]),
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
    from . import share_sessions

    share_sessions.touch(tenant.user_id, tenant.github_login, request)
    set_current(tenant)
    return tenant
