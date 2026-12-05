"""Invite-only access: who may use GitPulse, and requests from people who'd like to.

Anyone can create a Firebase account; whether they get past the door is decided
here. In "invite" mode an account gets in if its (verified) email is:
  - an admin (ADMIN_EMAILS), or
  - listed in ALLOWED_EMAILS, or
  - in the `invites` collection (approved from /admin, takes effect immediately).
In "admins" mode (the dev environment) only ADMIN_EMAILS get in: invites and
requests are switched off.

Collections:
  invites          _id = email; who invited them and when
  access_requests  one per email: name, GitHub username, note, status
"""

import re
from datetime import datetime, timezone

from bson import ObjectId
from pymongo import ReturnDocument

from . import database
from .config import ACCESS_MODE, ADMIN_EMAILS, ALLOWED_EMAILS

_EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$")
_GITHUB_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$")


class AccessError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _db():
    return database.get_db()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt) -> str | None:
    if not dt:
        return None
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).isoformat()


def normalize_email(email: str) -> str:
    email = (email or "").strip().lower()
    if len(email) > 254 or not _EMAIL_RE.match(email):
        raise AccessError(422, "invalid_email", "Enter a valid email address.")
    return email


# ── Who gets in ──────────────────────────────────────────────────────────────

def is_admin(email: str) -> bool:
    return (email or "").lower() in ADMIN_EMAILS


ADMINS_ONLY_MESSAGE = "This is the development copy of GitPulse. Only admins can use it."


def admins_only() -> bool:
    return ACCESS_MODE == "admins"


def _refuse_if_admins_only() -> None:
    if admins_only():
        raise AccessError(403, "admins_only", ADMINS_ONLY_MESSAGE)


def has_access(email: str) -> bool:
    email = (email or "").lower()
    if admins_only():
        return is_admin(email)
    if ACCESS_MODE == "open" or is_admin(email) or email in ALLOWED_EMAILS:
        return True
    return _db()["invites"].find_one({"_id": email}, {"_id": 1}) is not None


# ── Rate limiting ────────────────────────────────────────────────────────────

def _hit(key: str, limit: int, window_seconds: int) -> bool:
    bucket = int(_now().timestamp() // window_seconds)
    doc = _db()["rate_limits"].find_one_and_update(
        {"_id": f"{key}|{bucket}"},
        {
            "$inc": {"count": 1},
            "$setOnInsert": {
                "expires_at": datetime.fromtimestamp((bucket + 1) * window_seconds, tz=timezone.utc)
            },
        },
        upsert=True,
        return_document=ReturnDocument.AFTER,
    )
    return doc["count"] <= limit


def allow(key: str, limit: int, window_seconds: int) -> bool:
    """Count one use of `key`; False once it's been used `limit` times in the
    current window. Key it by account, not IP: X-Forwarded-For is whatever a
    caller sends when they call the API directly."""
    return _hit(key, limit, window_seconds)


# ── Requests ─────────────────────────────────────────────────────────────────

def submit_request(email: str, name: str, github: str, note: str, ip: str) -> tuple[dict, bool]:
    """Public. Always answers the same way, so it never reveals who is invited.

    Returns (response, notify): `notify` is True when the owner should be emailed
    (a new request, or a fresh one after an earlier rejection).
    """
    _refuse_if_admins_only()
    email = normalize_email(email)
    name = (name or "").strip()[:80]
    github = (github or "").strip().lstrip("@")
    note = (note or "").strip()[:500]
    if github and not _GITHUB_RE.match(github):
        raise AccessError(422, "invalid_github", "That doesn't look like a GitHub username.")
    if not _hit(f"access-request-ip:{ip}", 5, 3600) or not _hit(f"access-request:{email}", 5, 3600):
        raise AccessError(429, "rate_limited", "Too many requests. Please try again later.")

    ok = {"status": "received", "message": "Thanks! Your request has been received."}
    if has_access(email):
        return ok, False  # already in; nothing to queue

    existing = _db()["access_requests"].find_one({"email": email})
    if existing and existing["status"] == "pending":
        # Let them update their details, but don't bump them up the queue.
        _db()["access_requests"].update_one(
            {"_id": existing["_id"]}, {"$set": {"name": name, "github": github, "note": note}}
        )
        return ok, False  # already notified about this one
    _db()["access_requests"].update_one(
        {"email": email},
        {
            "$set": {
                "name": name, "github": github, "note": note,
                "status": "pending", "created_at": _now(), "decided_at": None,
            }
        },
        upsert=True,
    )
    return ok, True


def my_request_status(email: str) -> str | None:
    doc = _db()["access_requests"].find_one({"email": email.lower()}, {"status": 1})
    return doc["status"] if doc else None


def _public_request(doc: dict) -> dict:
    return {
        "id": str(doc["_id"]),
        "email": doc["email"],
        "name": doc.get("name", ""),
        "github": doc.get("github", ""),
        "note": doc.get("note", ""),
        "status": doc["status"],
        "created_at": _iso(doc.get("created_at")),
        "decided_at": _iso(doc.get("decided_at")),
    }


def list_requests(status: str | None) -> list[dict]:
    flt = {"status": status} if status in ("pending", "approved", "rejected") else {}
    docs = _db()["access_requests"].find(flt).sort("created_at", -1).limit(500)
    return [_public_request(d) for d in docs]


def decide_request(request_id: str, approve: bool, admin_email: str) -> dict:
    if approve:
        _refuse_if_admins_only()
    if not ObjectId.is_valid(request_id):
        raise AccessError(404, "not_found", "Request not found.")
    doc = _db()["access_requests"].find_one_and_update(
        {"_id": ObjectId(request_id)},
        {"$set": {"status": "approved" if approve else "rejected", "decided_at": _now()}},
        return_document=ReturnDocument.AFTER,
    )
    if not doc:
        raise AccessError(404, "not_found", "Request not found.")
    if approve:
        invite(doc["email"], admin_email, source="request")
    else:
        _db()["invites"].delete_one({"_id": doc["email"]})
    return _public_request(doc)


# ── Invites ──────────────────────────────────────────────────────────────────

def invite(email: str, admin_email: str, source: str = "direct") -> dict:
    _refuse_if_admins_only()
    email = normalize_email(email)
    _db()["invites"].update_one(
        {"_id": email},
        {"$setOnInsert": {"invited_at": _now(), "invited_by": admin_email, "source": source}},
        upsert=True,
    )
    # A direct invite also settles any open request from the same person.
    _db()["access_requests"].update_many(
        {"email": email, "status": "pending"}, {"$set": {"status": "approved", "decided_at": _now()}}
    )
    return {"email": email}


def revoke(email: str) -> None:
    email = (email or "").strip().lower()
    if is_admin(email):
        raise AccessError(400, "cannot_revoke_admin", "Admins can't be removed here (see ADMIN_EMAILS).")
    _db()["invites"].delete_one({"_id": email})
    _db()["access_requests"].update_many({"email": email}, {"$set": {"status": "rejected", "decided_at": _now()}})
    # Removing someone also takes back any Pro an admin gave them.
    _set_grant(email, None)


def _set_grant(email: str, admin_email: str | None, plan: str = "pro") -> None:
    """Record (admin_email) or clear (None) a free Pro or Pro Max grant. Kept by email in
    `pro_grants` too, so it also works for people who haven't signed up yet:
    users.get_or_create applies it when they do."""
    db = _db()
    if admin_email:
        grant = {"pro_granted": True, "granted_plan": plan, "pro_granted_by": admin_email, "pro_granted_at": _now()}
        db["pro_grants"].update_one({"_id": email}, {"$set": {
            "granted": True, "plan": plan, "granted_by": admin_email, "granted_at": grant["pro_granted_at"]}},
            upsert=True)
        # Tied to the GitHub account connected now (giving Pro again is how an
        # admin moves it to another one); without one, to the next they connect.
        for u in db["users"].find({"email": email}, {"github": 1}):
            gh = u.get("github") or {}
            tie = ({"$set": {**grant, "pro_github_id": gh["id"], "pro_github_login": gh.get("login")}}
                   if gh.get("id") else {"$set": grant, "$unset": {"pro_github_id": "", "pro_github_login": ""}})
            db["users"].update_one({"_id": u["_id"]}, tie)
    else:
        db["pro_grants"].delete_one({"_id": email})
        db["users"].update_many({"email": email},
                                {"$unset": {"pro_granted": "", "granted_plan": "", "pro_granted_by": "",
                                            "pro_granted_at": ""}})


def pending_grant(email: str) -> dict | None:
    """The user fields of a Pro grant made before this person signed up."""
    g = _db()["pro_grants"].find_one({"_id": email}) if email else None
    if not g:
        return None
    return {"pro_granted": True, "granted_plan": g.get("plan") or "pro",
            "pro_granted_by": g.get("granted_by"), "pro_granted_at": g.get("granted_at")}


def set_plan(email: str, plan: str, admin_email: str) -> None:
    """Give a member Pro or Pro Max without paying, or take that back; before or
    after they sign up. A paid subscription keeps granting its plan either way;
    admins are always Pro Max."""
    email = normalize_email(email)
    if is_admin(email):
        raise AccessError(400, "admin_always_pro", "Admins always have Pro Max.")
    if not has_access(email) and not _db()["users"].find_one({"email": email}, {"_id": 1}):
        raise AccessError(404, "not_a_member", "They aren't a member. Invite them first.")
    _set_grant(email, admin_email if plan in ("pro", "pro_max") else None, plan)


def list_members() -> list[dict]:
    """Everyone with access: signed up or not, GitHub connected or not, and plan."""
    from .billing import plans  # billing.plans imports this module
    from .auth import firebase_admin

    db = _db()
    rows: dict[str, dict] = {}
    for e in ADMIN_EMAILS:
        rows[e] = {"email": e, "role": "admin", "invited_at": None}
    for e in ALLOWED_EMAILS - ADMIN_EMAILS:
        rows[e] = {"email": e, "role": "config", "invited_at": None}
    for inv in db["invites"].find():
        rows.setdefault(inv["_id"], {"email": inv["_id"], "role": "invited", "invited_at": _iso(inv.get("invited_at"))})

    grants = {g["_id"]: g.get("plan") or "pro"
              for g in db["pro_grants"].find({"_id": {"$in": list(rows)}}, {"_id": 1, "plan": 1})}
    invites = {i["_id"]: i for i in db["invites"].find({"_id": {"$in": list(rows)}})}
    requests = {}
    for r in db["access_requests"].find({"email": {"$in": list(rows)}}).sort("created_at", 1):
        requests[r["email"]] = r  # the latest one wins
    users = {
        u["email"]: u
        for u in db["users"].find(
            {"email": {"$in": list(rows)}},
            {"email": 1, "name": 1, "github.id": 1, "github.login": 1, "github.avatar_url": 1, "github.data_id": 1,
             "last_seen_at": 1, "created_at": 1, "billing": 1, "pro_granted": 1, "granted_plan": 1, "pro_granted_at": 1,
             "pro_github_id": 1, "pro_github_login": 1},
        )
    }
    out = []
    for email, row in rows.items():
        u = users.get(email) or {}
        granted = bool(u.get("pro_granted")) or email in grants
        gh = u.get("github") or {}
        b = u.get("billing") or {}
        paid = bool(b) and plans.billing_grants_pro(b)
        out.append({
            **row,
            "signed_up": bool(u),
            # An admin can type in a new password (needs the Firebase admin key).
            "can_set_password": bool(u) and firebase_admin.available(),
            "name": u.get("name") or (requests.get(email) or {}).get("name") or "",
            "joined_at": _iso(u.get("created_at")),
            "invited_by": (invites.get(email) or {}).get("invited_by"),
            # What they wrote when asking to join, if they asked.
            "request": _public_request(requests[email]) if email in requests else None,
            "pro_github_login": u.get("pro_github_login"),
            "pro_on_other_github": plans.pro_on_other_github(u) if u else False,
            "github_login": gh.get("login"),
            "avatar_url": gh.get("avatar_url"),
            "last_seen_at": _iso(u.get("last_seen_at")),
            # The plan they have, or will have once they sign up. "paid" means a
            # subscription grants Pro (as opposed to admins, a grant, or everyone
            # while billing is switched off).
            "plan": plans.plan_of({**u, "email": email, "pro_granted": granted,
                                   "granted_plan": u.get("granted_plan") or grants.get(email)}),
            "paid": paid,
            "granted": granted,
            # Everyone else connected to the same GitHub account (they share its data).
            "shares_github_with": [],
            "_data_id": (gh.get("data_id") or u.get("_id")) if gh else None,
            "subscription": {
                "provider": b.get("provider"),
                "status": b.get("status"),
                "cancel_at_period_end": bool(b.get("cancel_at_period_end")),
                "current_period_end": _iso(b.get("current_period_end")),
            } if b else None,
        })
    by_data: dict = {}
    for r in out:
        if r["_data_id"]:
            by_data.setdefault(r["_data_id"], []).append(r["email"])
    for r in out:
        d = r.pop("_data_id")
        if d:
            r["shares_github_with"] = [e for e in by_data[d] if e != r["email"]]
    order = {"admin": 0, "config": 1, "invited": 2}
    return sorted(out, key=lambda r: (order[r["role"]], r["email"]))
