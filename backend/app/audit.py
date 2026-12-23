"""What admins did, for the admin console's Activity page.

One document per action in `admin_actions`: who, what, to whom, when and from
which device. Kept for good (it grows only when an admin does something) and
never edited or deleted by the app.
"""

import logging
from datetime import datetime, timezone

from fastapi import Request

from . import database
from .auth import sessions

log = logging.getLogger(__name__)


def _col():
    return database.get_db()["admin_actions"]


def record(request: Request, admin: dict, action: str, target: str = "", detail: str = "") -> None:
    """`detail` is plain words for the log; never a password, code or token."""
    ua = sessions.device(request.headers.get("user-agent", ""))
    try:
        _col().insert_one({
            "at": datetime.now(timezone.utc), "admin": admin.get("email", ""), "action": action,
            "target": target, "detail": detail,
            "ip": sessions.client_ip(request), "browser": f"{ua['browser']} on {ua['os']}",
        })
    except Exception:
        # The action itself is done by now; say so in the server log at least.
        log.exception("Couldn't record admin action %s", action)


def public(d: dict) -> dict:
    at = sessions.aware(d["at"])
    return {"id": str(d["_id"]), "at": at.isoformat(), "admin": d.get("admin", ""), "action": d.get("action", ""),
            "target": d.get("target", ""), "detail": d.get("detail", ""), "ip": d.get("ip", ""),
            "browser": d.get("browser", "")}


def recent(page: int = 1, limit: int = 20, target: str | None = None) -> dict:
    q = {"target": target} if target else {}
    found = _col().find(q).sort([("at", -1), ("_id", -1)]).skip((page - 1) * limit).limit(limit)
    return {"items": [public(d) for d in found], "total": _col().count_documents(q), "page": page}
