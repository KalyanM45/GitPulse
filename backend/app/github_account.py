"""A user's connection to their GitHub account.

Several GitPulse users may connect the same GitHub account, each by signing in to
GitHub themselves (the popup proves they control it; nobody can attach to an
account through someone else's sign-in). They then share one copy of its data,
stored under the account's data id, and one sync keeps it fresh for all of them.
The `github_accounts` registry maps each GitHub account to its data id, so the
data stays put while people connect and disconnect.
"""

import logging
from collections import defaultdict
from dataclasses import replace
from datetime import datetime, timezone
from typing import Iterator

from bson import ObjectId
from pymongo.errors import DuplicateKeyError

from . import database
from .auth.crypto import decrypt, encrypt, needs_rotation
from .config import GITHUB_SCOPES, GITHUB_USERNAME
from .tenant import Tenant

log = logging.getLogger(__name__)

# Collections holding per-user GitHub data (see tenant.py).
DATA_COLLECTIONS = [
    "follower_snapshots", "follower_events", "following_snapshots", "repo_snapshots",
    "star_snapshots", "traffic_daily", "contributions", "contribution_repos", "attention_items",
    "stargazer_lists", "star_events",
    "profile_views", "sync_days", "pulse_extras", "pulse_jobs", "ranks", "rank_history",
]


class ConnectError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _users():
    return database.get_db()["users"]


def _accounts():
    return database.get_db()["github_accounts"]


def account_id(user: dict) -> ObjectId:
    """The id this user's GitHub data is stored under (owner_id), shared with
    everyone connected to the same GitHub account. A user who never connected
    GitHub has none of their own, so their user id stands in (nothing is stored
    under it)."""
    return (user.get("github") or {}).get("data_id") or user["_id"]


def _data_id_for(github_id: int, login: str, user: dict) -> ObjectId:
    """The data id of a GitHub account, registering the account on first use."""
    doc = _accounts().find_one({"_id": github_id})
    if doc:
        return doc["data_id"]
    # Not registered yet: data from before the registry lives under the id of the
    # first user who connected this account. A brand-new account gets a fresh id
    # (not this user's: they may have had another GitHub account's data under it).
    first = _users().find_one({"github.id": github_id}, sort=[("created_at", 1), ("_id", 1)])
    data_id = account_id(first) if first else ObjectId()
    try:
        _accounts().insert_one({"_id": github_id, "data_id": data_id, "login": login,
                                "created_at": datetime.now(timezone.utc)})
    except DuplicateKeyError:  # registered in parallel
        return _accounts().find_one({"_id": github_id})["data_id"]
    return data_id


def register_existing_accounts() -> None:
    """Fill the registry from connections made before it existed, and record each
    connection's data id on the user. Idempotent."""
    query = {"github.id": {"$exists": True}, "github.data_id": {"$exists": False}}
    for user in _users().find(query, sort=[("created_at", 1), ("_id", 1)]):
        gh = user["github"]
        try:
            _accounts().insert_one({"_id": gh["id"], "data_id": user["_id"], "login": gh.get("login"),
                                    "created_at": datetime.now(timezone.utc)})
        except DuplicateKeyError:
            pass
        data_id = _accounts().find_one({"_id": gh["id"]})["data_id"]
        _users().update_one({"_id": user["_id"], "github.id": gh["id"]}, {"$set": {"github.data_id": data_id}})


def linked_account(user: dict) -> dict | None:
    """The GitHub account this GitPulse user is permanently linked to, if any:
    {"id", "login"}. The user confirms it on first connect and can't change it
    afterwards, even after disconnecting (an admin can: scripts/link_github.py).
    Connections made before linking existed count as linked to their account."""
    link = user.get("github_link")
    if link and link.get("id"):
        return link
    gh = user.get("github") or {}
    if gh.get("id"):
        return {"id": gh["id"], "login": gh.get("login")}
    return None


def check_link(user: dict, viewer: dict) -> None:
    """Refuse a GitHub account other than the one this user is linked to."""
    link = linked_account(user)
    if link and link["id"] != viewer["id"]:
        raise ConnectError(
            409, "github_account_locked",
            f"Your GitPulse account is linked to GitHub @{link.get('login')}, and you signed in to GitHub "
            f"as @{viewer['login']}. Sign in to GitHub as @{link.get('login')} and try again. "
            "To change the linked account, contact an admin.",
        )


def connect(user: dict, viewer: dict, scopes: set[str], token: str) -> dict:
    """Store an (already verified) GitHub token for this user, linked to the
    GitHub account's shared data."""
    check_link(user, viewer)
    github = {
        "id": viewer["id"],
        "login": viewer["login"],
        "name": viewer.get("name") or "",
        "avatar_url": viewer.get("avatar_url") or "",
        "token_enc": encrypt(token),
        "scopes": sorted(scopes),
        "connected_at": datetime.now(timezone.utc),
        "data_id": _data_id_for(viewer["id"], viewer["login"], user),
    }
    link = user.get("github_link") or {"id": viewer["id"], "login": viewer["login"],
                                       "linked_at": github["connected_at"]}
    changes = {"github": github, "github_link": link}
    try:
        _users().update_one({"_id": user["_id"]}, {"$set": changes})
    except DuplicateKeyError:
        # The database still has the old one-user-per-GitHub-account index.
        from .indexes import ensure_user_indexes

        ensure_user_indexes()
        _users().update_one({"_id": user["_id"]}, {"$set": changes})
    return {**user, **changes}


def disconnect(user: dict) -> None:
    # The synced history stays (others may share it), and reconnecting the same
    # GitHub account picks up where it left off: the registry remembers where its
    # data is (make sure of that for a connection made before the registry).
    gh = user.get("github") or {}
    if gh.get("id") and not gh.get("data_id"):
        _data_id_for(gh["id"], gh.get("login"), user)
    # The link outlives the connection: reconnecting must be the same account.
    link = linked_account(user)
    update = {"$unset": {"github": ""}}
    if link and not user.get("github_link"):
        update["$set"] = {"github_link": link}
    _users().update_one({"_id": user["_id"]}, update)


def tenant_for(user: dict) -> Tenant | None:
    gh = user.get("github") or {}
    token = decrypt(gh["token_enc"]) if gh.get("token_enc") else None
    if not token:
        return None
    if needs_rotation(gh["token_enc"]):
        # Stored under an old key (see TOKEN_ENCRYPTION_KEYS_OLD): store it again under
        # the current one. Only if unchanged, so a reconnect in between wins.
        _users().update_one({"_id": user["_id"], "github.token_enc": gh["token_enc"]},
                            {"$set": {"github.token_enc": encrypt(token)}})
    return Tenant(user_id=account_id(user), github_id=gh["id"], github_login=gh["login"],
                  github_token=token, token_owner=user["_id"])


def refresh_identity(tenant: Tenant) -> Tenant:
    """The tenant under its GitHub account's current username. Run before every sync.

    The account is known by its id; the username only addresses GitHub's API, and it
    can change. Syncing under an old one would fail or, once someone else has taken
    it, read that person's data. So the id is asked for the name it has now, and
    every place that keeps the name to show or search by is updated."""
    from .services.github_service import fetch_user_by_id

    gh = fetch_user_by_id(tenant.github_id)
    login = (gh or {}).get("login")
    if not login or login == tenant.github_login:
        return tenant
    db, gid = database.get_db(), tenant.github_id
    _users().update_many({"github.id": gid}, {"$set": {"github.login": login}})
    _users().update_many({"github_link.id": gid}, {"$set": {"github_link.login": login}})
    _users().update_many({"pro_github_id": gid}, {"$set": {"pro_github_login": login}})
    _accounts().update_one({"_id": gid}, {"$set": {"login": login}})
    db["tracked_profiles"].update_one({"github_id": gid}, {"$set": {"login": login}})
    log.info("GitHub account %s changed its username; updated.", gid)
    return replace(tenant, github_login=login)


def _failed_request(error: Exception | None) -> str:
    """Which GitHub request got the 401, for the record (no query string)."""
    req = getattr(getattr(error, "response", None), "request", None)
    if req is None or not getattr(req, "url", None):
        return ""
    return f"{req.method} {req.url.split('?')[0]}"[:300]


def mark_token_revoked(tenant: Tenant, error: Exception | None = None) -> bool:
    """A GitHub request with this tenant's token got a 401. Returns True if the
    token was flagged as dead.

    A 401 alone isn't proof: GitHub occasionally returns one by mistake. So the
    token is checked once more against GitHub, and only flagged if GitHub refuses
    it again. Being flagged makes the app ask its owner to reconnect, and stops
    scheduled syncs from retrying it. Connecting again rewrites `github`, which
    clears the flag.

    Common reasons GitHub really refuses a token: the user revoked GitPulse on
    GitHub, or more than 10 tokens were issued for the same GitHub user, app and
    scopes (every "Connect GitHub" popup issues one), so GitHub cancelled the oldest.
    """
    from .services.github_service import token_rejected

    owner = tenant.token_owner or tenant.user_id
    failed = _failed_request(error)
    verdict = token_rejected(tenant.github_token)
    if verdict is not True:
        log.warning(
            "GitHub returned 401 for @%s (%s), but the token %s; not asking them to reconnect.",
            tenant.github_login, failed or "unknown request",
            "still works" if verdict is False else "couldn't be re-checked",
        )
        return False
    now = datetime.now(timezone.utc)
    _users().update_one(
        {"_id": owner, "github.token_enc": {"$exists": True}},
        {"$set": {
            "github.token_revoked_at": now,
            "github.token_revoked_reason": {
                "request": failed,
                "checked_at": now,
                "detail": "GitHub refused the token twice (401 Bad credentials).",
            },
        }},
    )
    log.warning("GitHub refuses @%s's token (first seen on %s); they need to reconnect.",
                tenant.github_login, failed or "unknown request")
    return True


# Not for someone who asked for their account to be deleted: their syncs have stopped.
_USABLE = {"github.token_enc": {"$exists": True}, "github.token_revoked_at": {"$exists": False},
           "deletion": {"$exists": False}}


def iter_connected_users() -> Iterator[tuple[dict, Tenant]]:
    """Every user with a usable GitHub connection, with their tenant."""
    for user in _users().find(_USABLE):
        t = tenant_for(user)
        if t:
            yield user, t


def iter_accounts() -> Iterator[tuple[list[dict], list[Tenant]]]:
    """Every GitHub account a current member has a usable connection to: its
    users, and a tenant per usable token (any of them can sync the shared data).
    People who were removed keep their connection but aren't synced for."""
    from .access import has_access

    groups: dict[ObjectId, tuple[list[dict], list[Tenant]]] = defaultdict(lambda: ([], []))
    for user, t in iter_connected_users():
        if not has_access(user.get("email", "")):
            continue
        users, tenants = groups[t.user_id]
        users.append(user)
        tenants.append(t)
    yield from groups.values()


def tenants_for_account(data_id: ObjectId) -> list[Tenant]:
    """A tenant per usable token for one GitHub account's data."""
    query = {**_USABLE, "$or": [{"github.data_id": data_id},
                                {"_id": data_id, "github.data_id": {"$exists": False}}]}
    tenants = [t for t in map(tenant_for, _users().find(query)) if t]
    if not tenants:
        # Nobody connected: perhaps a tracked profile, synced with an admin's token.
        from .tracked import tenant_for_tracked

        tracked = tenant_for_tracked(data_id)
        return [tracked] if tracked else []
    return tenants


def users_of_account(data_id: ObjectId) -> list[dict]:
    """The current members connected to one GitHub account's data."""
    from .access import has_access

    query = {"$or": [{"github.data_id": data_id}, {"_id": data_id, "github.data_id": {"$exists": False}}],
             "github": {"$exists": True}}
    return [u for u in _users().find(query) if has_access(u.get("email", ""))]


def iter_tenants() -> Iterator[Tenant]:
    """One tenant per GitHub account, for scheduled syncs: shared data is synced once."""
    for _, tenants in iter_accounts():
        yield tenants[0]


def public_github(user: dict) -> dict:
    gh = user.get("github") or {}
    if not gh:
        link = linked_account(user)
        return {"connected": False, **({"linked_login": link.get("login")} if link else {})}
    missing = sorted(set(GITHUB_SCOPES) - set(gh.get("scopes", [])))
    return {
        "connected": True,
        "login": gh.get("login"),
        "name": gh.get("name"),
        "avatar_url": gh.get("avatar_url"),
        "missing_scopes": missing,
        # Other GitPulse users connected to this GitHub account: they see the same data.
        "shared_with": [
            u.get("name") or u.get("email")
            for u in _users().find({"github.data_id": account_id(user), "_id": {"$ne": user["_id"]}},
                                   {"name": 1, "email": 1})
        ] if gh.get("data_id") or gh.get("id") else [],
        # Token unreadable (encryption key changed) or rejected by GitHub: must reconnect.
        "needs_reconnect": bool(gh.get("token_revoked_at")) or decrypt(gh.get("token_enc", "")) is None,
        # Why, for the Reconnect screen: GitHub refused the token, or the server
        # can no longer read it (its encryption key changed).
        "reconnect_reason": ("token_refused" if gh.get("token_revoked_at")
                             else "token_unreadable" if decrypt(gh.get("token_enc", "")) is None else None),
    }


# ── Data from before multi-user support ──────────────────────────────────────

def adopt_legacy_data(tenant: Tenant) -> None:
    """Attach single-user-era data (no owner_id) to the owner of that GitHub account.

    Before multi-user support the app tracked exactly one account, GITHUB_USERNAME.
    Whoever connects that account (proving ownership through GitHub) inherits its
    history. Recorded once in `meta` so a later holder of the same username can't
    claim it. Repeated on every sync of the owner: cheap, and it also picks up any
    rows still being written by an older deployment.
    """
    if not GITHUB_USERNAME or tenant.github_login.lower() != GITHUB_USERNAME.lower():
        return
    db = database.get_db()
    meta = db["meta"]
    try:
        meta.insert_one({"_id": "legacy_owner", "user_id": tenant.user_id, "github_id": tenant.github_id})
    except DuplicateKeyError:
        pass
    claim = meta.find_one({"_id": "legacy_owner"})
    if claim["user_id"] != tenant.user_id:
        return

    moved = 0
    for name in DATA_COLLECTIONS:
        moved += db[name].update_many(
            {"owner_id": {"$exists": False}}, {"$set": {"owner_id": tenant.user_id}}
        ).modified_count
    for kind in ("sync", "profile"):
        old = meta.find_one({"_id": kind})
        if old and not meta.find_one({"_id": f"{kind}:{tenant.user_id}"}):
            old.pop("_id")
            meta.insert_one({**old, "_id": f"{kind}:{tenant.user_id}", "owner_id": tenant.user_id})
    if moved:
        log.info("Attached %d legacy records to @%s.", moved, tenant.github_login)
