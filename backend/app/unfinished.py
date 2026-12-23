"""People who started signing up and never got in.

Their account is only in Firebase: we store one the first time someone comes in with a
verified email. So this asks Firebase who they are.
"""

import logging

from . import database
from .auth import firebase_admin

log = logging.getLogger(__name__)


def people() -> dict[str, dict]:
    """By email: uid, name, created_at, verified. Empty when Firebase can't be asked, so
    the pages that show them still open."""
    try:
        accounts = firebase_admin.list_accounts()
    except Exception:  # noqa: BLE001 - an extra on these pages: whatever fails, they open
        log.warning("Couldn't list Firebase accounts.", exc_info=True)
        return {}
    stored = {u["email"]: u for u in database.get_db()["users"].find({"email": {"$type": "string"}}, {"email": 1, "deletion": 1})}
    return {a["email"]: a for a in accounts
            if (a["email"] not in stored or not a["verified"]) and not (stored.get(a["email"]) or {}).get("deletion")}
