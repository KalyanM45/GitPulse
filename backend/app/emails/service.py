"""Sending from the admin console, its log, and "Stop these emails".

One `email_log` row per person per send, kept until the person's account is deleted. It
holds the subject, not the message. `kind` is "invite" or "shared" for people without an
account, with their row in email_contacts; members' rows have none (_id = "<send id>:<email>").
"""

import hashlib
import hmac
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from pymongo.errors import DuplicateKeyError

from .. import config, database, unfinished
from ..auth import firebase_admin
from ..auth.sessions import aware
from . import account, custom, delivery, invites, people, sender, shared, templates
from .sender import EmailError


def _users():
    return database.get_db()["users"]


def _log():
    return database.get_db()["email_log"]


def _contacts():
    return database.get_db()["email_contacts"]


def _signature(user_id: str) -> str:
    key = hashlib.sha256(f"email-opt-out:{config.TOKEN_ENCRYPTION_KEY}".encode()).digest()
    return hmac.new(key, user_id.encode(), hashlib.sha256).hexdigest()[:32]


def opt_out_token(user_id) -> str:
    return f"{user_id}.{_signature(str(user_id))}"


def set_opt_out(token: str, stop: bool = True) -> bool:
    """Stop (or resume) emails for the person this link was made for: a member, or
    someone invited (invites.py). Both go together when it's the same person."""
    user_id, _, sig = token.partition(".")
    if not hmac.compare_digest(sig.encode(), _signature(user_id).encode()):
        return False
    from bson import ObjectId

    if not ObjectId.is_valid(user_id):
        return False
    who, contacts = {"_id": ObjectId(user_id)}, database.get_db()["email_contacts"]
    user = _users().find_one(who, {"email": 1, "github_link.id": 1})
    contact = None if user else contacts.find_one(who, {"email": 1, "github_id": 1})
    if user is None and contact is None:
        return False
    gid = (user.get("github_link") or {}).get("id") if user else contact.get("github_id")
    email = (user or contact).get("email")
    change = {"$set": {"email_opt_out_at": datetime.now(timezone.utc)}} if stop else {"$unset": {"email_opt_out_at": ""}}
    _users().update_many({"$or": [who, *([{"email": email}] if email else []), *([{"github_link.id": gid}] if gid else [])]}, change)
    contacts.update_many({"$or": [who, *invites.same_person(email, gid)]}, change)
    return True


def check(draft: dict) -> dict:
    """The draft, ready to render; raises EmailError when it can't be sent as it is."""
    t = templates.BY_ID.get(draft["template"])
    if t is None:
        raise EmailError(404, "no_template", "That template doesn't exist.")
    if draft["template"] == "custom":
        subject, _, _ = custom.parse(draft.get("html") or "")
        return {**draft, "subject": subject, "steps": []}
    if not draft["subject"].strip():
        raise EmailError(400, "no_subject", "Add a subject.")
    body = draft["message"].replace("{name}", "").strip(" ,\r\n")
    if not body or body.lower() in ("hi", "hello"):
        raise EmailError(400, "no_message", "Write the message first.")
    if draft["button"].strip() and templates.link_url(draft["link"]) is None:
        raise EmailError(400, "bad_link", "The button needs a page like /connect, or an address starting with https://.")
    return {**draft, "steps": t["steps"]}


SIGN_UP = "finish_signup"
_SIGN_UP_AGAIN = timedelta(days=7)


def _finish_link(email: str, verified: bool) -> str | None:
    """Where the sign-up reminder takes them; None when it can't be made."""
    if verified:
        return "/dashboard"
    try:
        return account.own_link(email)
    except firebase_admin.AdminError:
        return None


def render(draft: dict, name: str, unsubscribe: str) -> tuple[str, str, str]:
    if draft["template"] == SIGN_UP:
        # About their own sign-up, like a verification email: nothing to unsubscribe from.
        return templates.render(draft, name, reason="this address was used to sign up for GitPulse")
    return templates.render(draft, name, unsubscribe)


def _message(draft: dict, email: str, name: str, user_id) -> dict:
    if draft["template"] == SIGN_UP:
        return sender.message(email, *render(draft, name, ""))
    token = opt_out_token(user_id)
    subject, html, text = render(draft, name, f"{config.APP_URL}/email-preferences?t={token}")
    return sender.message(email, subject, html, text, {
        # Mail apps show their own Unsubscribe button with these.
        "List-Unsubscribe": f"<{config.APP_URL}/api/email/stop?t={token}>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    })


def send_test(draft: dict, admin: dict) -> None:
    m = _message(check(draft), admin["email"], admin.get("name", ""), admin["_id"])
    m["subject"] = f"[Test] {m['subject']}"
    sender.send([m], f"test:{admin['_id']}:{datetime.now(timezone.utc).timestamp()}")


def send(send_id: str, draft: dict, emails: list[str], admin: dict) -> dict:
    """Send to these members. Repeating a send id only retries what failed."""
    draft = check(draft)
    if not sender.available():
        sender.send([], send_id)  # raises: not set up
    known = {p["email"]: p for p in people.everyone()}
    ids = {u["email"]: u["_id"] for u in _users().find({"email": {"$in": emails}}, {"email": 1})}
    now, claimed, skipped = datetime.now(timezone.utc), [], []
    links, reminded, key = {}, set(), send_id
    if draft["template"] == SIGN_UP:
        begun = unfinished.people()
        to = [e for e in sorted(set(emails)) if e in begun and e in known]
        with ThreadPoolExecutor(8) as pool:
            links = dict(zip(to, pool.map(lambda e: _finish_link(e, begun[e]["verified"]), to)))
        reminded = {r["email"] for r in _log().find({"email": {"$in": to}, "template": SIGN_UP, "status": "sent",
                                                     "send_id": {"$ne": send_id}, "at": {"$gt": now - _SIGN_UP_AGAIN}}, {"email": 1})}
        # A retry has new links, and Resend refuses an old key with a changed email.
        key = f"{send_id}:{now.timestamp()}"
    for email in sorted(set(emails)):
        p = known.get(email)
        if p is None or p["opted_out"]:
            skipped.append({"email": email, "why": "Stopped emails" if p else "Can't be emailed"})
            continue
        if p["undeliverable"]:
            skipped.append({"email": email, "why": p["undeliverable"]})
            continue
        why = (("Already signed up" if p["stage"] != "verify" else "Reminded in the last 7 days" if email in reminded
                else "Couldn't make their link" if not links.get(email) else "") if draft["template"] == SIGN_UP
               else "Hasn't finished signing up" if p["stage"] == "verify" else "")
        if why:
            skipped.append({"email": email, "why": why})
            continue
        row = {"send_id": send_id, "email": email, "template": draft["template"], "subject": templates.render(draft, p["name"])[0][:200],
               "by": admin["email"], "at": now, "status": "sending"}
        try:
            _log().insert_one({"_id": f"{send_id}:{email}", **row})
        except DuplicateKeyError:
            if not _log().find_one_and_update({"_id": f"{send_id}:{email}", "status": "failed"}, {"$set": row}):
                skipped.append({"email": email, "why": "Already sent"})
                continue
        claimed.append(email)
    if not claimed:
        return {"sent": 0, "skipped": skipped}
    rows = {"_id": {"$in": [f"{send_id}:{e}" for e in claimed]}}
    try:
        ids_sent = sender.send([_message({**draft, "link": links.get(e, draft["link"])}, e, known[e]["name"], ids.get(e))
                                for e in claimed], key)
    except Exception as e:
        _log().update_many(rows, {"$set": {"status": "failed", "error": getattr(e, "message", "Couldn't send.")}})
        raise
    _log().update_many(rows, {"$set": {"status": "sent"}, "$unset": {"error": ""}})
    for email, resend_id in zip(claimed, ids_sent):
        _log().update_one({"_id": f"{send_id}:{email}"}, {"$set": {"resend_id": resend_id}})
    return {"sent": len(claimed), "skipped": skipped}


def log_one(kind: str, contact_id, who: dict, version: str, subject: str, admin: dict, resend_id: str) -> None:
    """An email to someone without an account ("invite" or "shared")."""
    now = datetime.now(timezone.utc)
    _log().insert_one({"_id": f"{kind}:{contact_id}:{int(now.timestamp() * 1000)}", "kind": kind, "contact_id": contact_id,
                       "email": who["email"], "login": who.get("login", ""), "template": version, "subject": subject[:200],
                       "by": admin["email"], "at": now, "status": "sent", "resend_id": resend_id})


KINDS = ("member", "invite", "shared")


def history(page: int = 1, kind: str | None = None, limit: int = 20) -> dict:
    """Everything sent from the console, newest first, whoever it was to."""
    q = {} if kind is None else {"kind": {"$exists": False}} if kind == "member" else {"kind": kind}
    # Invites from before they were logged have only their contact row: a handful, so all are read.
    old = [] if kind not in (None, "invite") else [
        {**r, "_id": f"invite:{r['_id']}", "contact_id": r["_id"], "kind": "invite", "template": r.get("version"), "status": "sent",
         "subject": "Invite"} for r in _contacts().find({"at": {"$ne": None}, "logged": {"$ne": True}, "email": {"$type": "string"}})]
    end = page * limit
    rows = [*_log().find(q).sort([("at", -1), ("_id", 1)]).limit(end), *old]
    rows = sorted(rows, key=lambda d: aware(d["at"]), reverse=True)[end - limit:end]
    names = {"member": {k: t["name"] for k, t in templates.BY_ID.items()},
             "invite": {v["id"]: v["name"] for v in invites.VERSIONS}, "shared": {v["id"]: v["name"] for v in shared.VERSIONS}}
    stopped = {r["_id"] for r in _contacts().find({"_id": {"$in": [d["contact_id"] for d in rows if d.get("contact_id")]},
                                                   "email_opt_out_at": {"$ne": None}}, {"_id": 1})}
    left = {u["email"] for u in _users().find({"email": {"$in": [d["email"] for d in rows]}, "email_opt_out_at": {"$ne": None}}, {"email": 1})}
    return {"page": page, "total": _log().count_documents(q) + len(old), "items": [{
        "id": d["_id"], "kind": d.get("kind", "member"), "email": d["email"], "login": d.get("login") or "",
        "subject": d["subject"], "by": d.get("by", ""), "status": d["status"], "error": d.get("error"),
        "delivery": d.get("delivery"),
        "template": names[d.get("kind", "member")].get(d.get("template"), ""),
        # Set for people without an account: how the console unsubscribes them.
        "contact_id": str(d["contact_id"]) if d.get("contact_id") else None,
        "unsubscribed": d.get("contact_id") in stopped or d["email"] in left,
        "at": aware(d["at"]).isoformat(),
    } for d in rows]}
