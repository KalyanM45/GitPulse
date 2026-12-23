"""Who may use GitPulse, plus admin tools for members and plans.

Anyone with a verified email can sign up and use GitPulse; each person only ever
sees their own GitHub data. ACCESS_MODE=admins (the dev environment) is the one
exception: there only admins get in.

Who is an admin is kept on the user: users.role is "owner", "admin" or "member".
Owners are the emails in ADMIN_EMAILS. That setting always wins, so an owner can't
be removed from the console and the first one needs no database edit. Owners add and
remove the other admins in the console, with no deploy.

Collections:
  pro_grants  _id = email; a plan given by an admin, kept by email so it also
              applies to someone who hasn't signed up yet
  admin_invites  _id = email; someone made an admin before signing up. Moves to
              users.role when they do
"""

import re
from datetime import datetime, timezone

from pymongo import ReturnDocument

from . import database
from .config import ACCESS_MODE, ADMIN_EMAILS

_EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$")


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

def is_owner(email: str) -> bool:
    return (email or "").lower() in ADMIN_EMAILS


def is_admin(email: str) -> bool:
    """Read from the database each time, so removing an admin works at once."""
    email = (email or "").lower()
    if not email:
        return False
    if is_owner(email):
        return True
    return bool(_db()["users"].find_one({"email": email, "role": "admin"}, {"_id": 1})
                or _db()["admin_invites"].find_one({"_id": email}, {"_id": 1}))


def is_admin_user(user: dict) -> bool:
    """is_admin for a user row in hand; asks the database only if it was read without its role."""
    if is_owner(user.get("email", "")):
        return True
    return user["role"] == "admin" if "role" in user else is_admin(user.get("email", ""))


def admin_emails() -> set[str]:
    """Every admin at once, for lists that check many people."""
    db = _db()
    return (set(ADMIN_EMAILS) | {u["email"] for u in db["users"].find({"role": "admin"}, {"email": 1}) if u.get("email")}
            | {i["_id"] for i in db["admin_invites"].find({}, {"_id": 1})})


def role_at_sign_in(email: str, current: str | None) -> str:
    """The role to store when someone signs in: follows ADMIN_EMAILS for owners,
    keeps an admin an admin, and fills in "member" for rows from before roles."""
    if is_owner(email):
        return "owner"
    if current == "admin" or (email and _db()["admin_invites"].find_one({"_id": email}, {"_id": 1})):
        return "admin"
    return "member"


def set_admin(email: str, admin: bool, by: str) -> bool:
    """Make someone an admin or a member again, before or after they sign up.
    False when nothing changed."""
    email = normalize_email(email)
    if is_owner(email):
        raise AccessError(400, "owner", "Owners are set when GitPulse is deployed, so they can't be changed here.")
    if is_admin(email) == admin:
        return False
    db = _db()
    if admin:
        done = db["users"].update_one({"email": email}, {"$set": {
            "role": "admin", "role_set_by": by, "role_set_at": _now()}})
        if not done.matched_count:
            db["admin_invites"].update_one({"_id": email}, {"$set": {"by": by, "at": _now()}}, upsert=True)
    else:
        db["admin_invites"].delete_one({"_id": email})
        db["users"].update_one({"email": email}, {"$set": {
            "role": "member", "role_set_by": by, "role_set_at": _now()}})
    return True


ADMINS_ONLY_MESSAGE = "This is the development copy of GitPulse. Only admins can use it."


def admins_only() -> bool:
    return ACCESS_MODE == "admins"


def has_access(email: str) -> bool:
    """Everyone, except on the admins-only dev copy."""
    return is_admin(email) if admins_only() else True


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


# ── Plans given by an admin ──────────────────────────────────────────────────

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
    _set_grant(email, admin_email if plan in ("pro", "pro_max") else None, plan)


def list_members(unfinished: dict[str, dict] | None = None) -> list[dict]:
    """Everyone with an account, plus admins and anyone given a plan before
    signing up: GitHub connected or not, and plan. `unfinished` (unfinished.people)
    adds those who started signing up and never got in."""
    unfinished = unfinished or {}
    from .billing import plans  # billing.plans imports this module
    from .auth import firebase_admin

    db = _db()
    users = {
        u["email"]: u
        for u in db["users"].find(
            {"email": {"$type": "string"}},
            {"email": 1, "name": 1, "github.id": 1, "github.login": 1, "github.avatar_url": 1, "github.data_id": 1,
             "last_seen_at": 1, "created_at": 1, "billing": 1, "pro_granted": 1, "granted_plan": 1, "pro_granted_at": 1,
             "pro_github_id": 1, "pro_github_login": 1, "role": 1},
        )
        if u.get("email")
    }
    minutes: dict[str, int] = {}
    for t in db["usage_totals"].find({}, {"email": 1, "minutes": 1}):
        minutes[t.get("email", "")] = minutes.get(t.get("email", ""), 0) + int(t.get("minutes") or 0)
    grants = {g["_id"]: g.get("plan") or "pro" for g in db["pro_grants"].find({}, {"_id": 1, "plan": 1})}
    # People let in before sign-up was open are members already, even before
    # their first sign-in.
    earlier: dict[str, str] = {}
    for i in db["invites"].find({}, {"_id": 1}):
        if isinstance(i["_id"], str) and i["_id"].strip():
            earlier.setdefault(normalize_email(i["_id"]), "")
    for r in db["access_requests"].find({"status": {"$in": ["pending", "approved"]}}, {"email": 1, "name": 1}):
        if isinstance(r.get("email"), str) and r["email"].strip():
            earlier[normalize_email(r["email"])] = (r.get("name") or "").strip()[:80]
    admins = admin_emails()
    emails = set(users) | admins | set(grants) | set(earlier) | set(unfinished)

    out = []
    for email in emails:
        u, begun = users.get(email) or {}, unfinished.get(email) or {}
        granted = bool(u.get("pro_granted")) or email in grants
        gh = u.get("github") or {}
        b = u.get("billing") or {}
        paid = bool(b) and plans.billing_grants_pro(b)
        out.append({
            "email": email,
            "role": "admin" if email in admins else "member",
            "owner": is_owner(email),
            "signed_up": bool(u),
            # An admin can type in a new password (needs the Firebase admin key).
            "can_set_password": bool(u) and firebase_admin.available(),
            "name": u.get("name") or earlier.get(email) or begun.get("name") or "",
            "joined_at": _iso(u.get("created_at") or begun.get("created_at")),
            # Started signing up and never got in: what they still have to do.
            "unfinished": ("come_in" if begun["verified"] else "verify") if begun else None,
            "pro_github_login": u.get("pro_github_login"),
            "pro_on_other_github": plans.pro_on_other_github(u) if u else False,
            "github_login": gh.get("login"),
            "avatar_url": gh.get("avatar_url"),
            "last_seen_at": _iso(u.get("last_seen_at")),
            "minutes": minutes.get(email, 0),
            # The plan they have, or will have once they sign up. "paid" means a
            # subscription grants Pro (as opposed to being an admin or a grant).
            "plan": plans.plan_of({**u, "email": email, "role": "admin" if email in admins else "member",
                                   "pro_granted": granted,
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
    # Admins first, then the most recently seen.
    return sorted(out, key=lambda r: (r["role"] != "admin", -(_ts(r["last_seen_at"])), r["email"]))


def _ts(iso: str | None) -> float:
    return datetime.fromisoformat(iso).timestamp() if iso else 0.0
