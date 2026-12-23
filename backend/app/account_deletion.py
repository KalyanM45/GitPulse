"""Deleting an account, asked for in Settings.

The request only sets a date, WAIT from now, on the user (`deletion`). Until then
nothing is erased: they stay signed in, syncs stop, and Settings can take the
request back. The scheduler erases the accounts whose date has come (`purge_due`).

What goes: the user, their sign-in at Firebase, sessions and time spent, errors
recorded for them, any plan given to their email, and the GitHub data synced for
them. GitHub data is shared by everyone linked to the same GitHub account, so it
stays while another login is linked to it.
"""

import logging
from datetime import datetime, timedelta, timezone

from . import access, database, share_sessions
from .auth import firebase_admin, sessions
from .emails import invites
from .github_account import DATA_COLLECTIONS, account_id, linked_account

log = logging.getLogger(__name__)

WAIT = timedelta(days=30)
# An erase that stopped halfway (Firebase unreachable, say) is tried again after this.
_RETRY = timedelta(hours=1)


class DeletionError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _users():
    return database.get_db()["users"]


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _paying(user: dict) -> bool:
    b = user.get("billing") or {}
    return b.get("status") in ("active", "past_due") and not b.get("cancel_at_period_end")


def public(user: dict) -> dict | None:
    """When the account will be erased, or None."""
    d = user.get("deletion")
    if not d:
        return None
    return {"requested_at": sessions.aware(d["requested_at"]).isoformat(),
            "delete_at": sessions.aware(d["delete_at"]).isoformat()}


def request(user: dict) -> dict:
    if access.is_admin_user(user):
        raise DeletionError(409, "admin_account", "This is an admin account, so it can't be deleted here.")
    if _paying(user):
        raise DeletionError(409, "subscription_active",
                            "Cancel your subscription first, so you aren't charged again.")
    now = _now()
    # Asking twice keeps the first date.
    _users().update_one({"_id": user["_id"], "deletion": {"$exists": False}},
                        {"$set": {"deletion": {"requested_at": now, "delete_at": now + WAIT}}})
    return _users().find_one({"_id": user["_id"]})


def cancel(user: dict) -> dict:
    """Keep the account. Refused once erasing has begun."""
    _users().update_one({"_id": user["_id"], "deletion.erasing_at": {"$exists": False}}, {"$unset": {"deletion": ""}})
    after = _users().find_one({"_id": user["_id"]})
    if after is None or after.get("deletion"):
        raise DeletionError(409, "deletion_started", "This account is already being deleted.")
    return after


def purge_due() -> int:
    """Erase the accounts whose date has come. Returns how many."""
    now, done = _now(), 0
    while True:
        # Claimed first, so taking the request back can't cross with the erase.
        user = _users().find_one_and_update(
            {"deletion.delete_at": {"$lte": now},
             "$or": [{"deletion.erasing_at": {"$exists": False}}, {"deletion.erasing_at": {"$lte": now - _RETRY}}]},
            {"$set": {"deletion.erasing_at": now}})
        if user is None:
            return done
        try:
            if _paying(user):  # subscribed after asking: never erase what's being paid for
                log.error("Account %s is due for deletion but has a running subscription.", user["_id"])
                continue
            _erase(user)
            done += 1
        except Exception:
            log.exception("Couldn't finish deleting account %s; trying again later.", user["_id"])


def _erase(user: dict) -> None:
    """Safe to repeat: the user goes last, so an erase that failed starts over."""
    db, uid, email = database.get_db(), user.get("firebase_uid"), user.get("email")
    _erase_github_data(user)
    if uid:
        firebase_admin.delete_user(uid)
        # Tokens already handed out work for up to an hour: refuse them, so a tab
        # still open can't make the account again.
        sessions.end_all(uid, "deleted")
        devices = [d for d in db["sessions"].distinct("device_id", {"uid": uid}) if d]
        db["error_events"].delete_many({"device_id": {"$in": devices}, "uid": None, "email": None})
        for name in ("sessions", "activity", "error_events"):
            db[name].delete_many({"uid": uid})
        db["usage_totals"].delete_one({"_id": uid})
    gid = (user.get("github_link") or {}).get("id")
    invites.forget(email, gid)
    if email:
        db["error_events"].delete_many({"email": email})
        for name in ("pro_grants", "admin_invites", "invites", "access_requests"):
            db[name].delete_one({"_id": email})
        db["access_requests"].delete_many({"email": email})
        db["email_log"].delete_many({"email": email})
        # What admins did stays on record, without saying to whom.
        login = (user.get("github_link") or {}).get("login")
        db["admin_actions"].update_many({"target": {"$in": [email, *([f"@{login}"] if login else [])]}},
                                        {"$set": {"target": "deleted account"}})
    db["sync_runs"].update_many({"started_by": user["_id"]}, {"$unset": {"started_by": ""}})
    _users().delete_one({"_id": user["_id"]})
    log.info("Account %s deleted.", user["_id"])


def _erase_github_data(user: dict) -> None:
    link = linked_account(user)
    if not link:
        return
    db, gid = database.get_db(), link["id"]
    if _users().find_one({"_id": {"$ne": user["_id"]}, "$or": [{"github.id": gid}, {"github_link.id": gid}]}, {"_id": 1}):
        return  # someone else is linked to this GitHub account: the data is theirs too
    registered = db["github_accounts"].find_one({"_id": gid})
    data_id = registered["data_id"] if registered else account_id(user)
    for name in DATA_COLLECTIONS:
        db[name].delete_many({"owner_id": data_id})
    db["meta"].delete_many({"_id": {"$regex": f":{data_id}$"}})
    db["sync_jobs"].delete_one({"_id": data_id})
    db["sync_schedule"].delete_one({"_id": data_id})
    db["sync_runs"].delete_many({"account": data_id})
    db["tracked_profiles"].delete_many({"github_id": gid})
    share_sessions.remove(data_id)
    db["github_accounts"].delete_one({"_id": gid})
