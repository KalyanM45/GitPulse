"""What became of each email we sent, asked from Resend when the console's Emails page
opens. Kept on its email_log row as `delivery`: a word of Resend's (its "last event").

An address that bounced or whose owner reported spam isn't written to again: more of
those and mail apps start distrusting everything we send.
"""

import logging
from datetime import datetime, timedelta, timezone

import requests

from .. import config, database

log = logging.getLogger(__name__)

DEAD = {"bounced": "Their address didn't accept an email", "suppressed": "Their address didn't accept an email",
        "complained": "Marked an email as spam"}
_OVER = [*DEAD, "failed", "canceled"]
_WATCH = timedelta(days=30)   # after that, nothing more is expected to happen
_EVERY = timedelta(seconds=20)
_PAGES = 5  # of 100 emails, newest first
_asked: datetime | None = None
_can_see = True


def _log():
    return database.get_db()["email_log"]


def refresh() -> bool:
    """Ask Resend about emails that may still change. False when our key may only send.
    Never raises: the page opens without it."""
    global _asked, _can_see
    now = datetime.now(timezone.utc)
    if not config.RESEND_API_KEY or (_asked and now - _asked < _EVERY):
        return _can_see
    _asked = now
    try:
        waiting = {r["resend_id"]: r for r in _log().find(
            {"status": "sent", "resend_id": {"$nin": [None, ""]}, "at": {"$gt": now - _WATCH}, "delivery": {"$nin": _OVER}},
            {"resend_id": 1, "delivery": 1})}
        after = ""
        for _ in range(_PAGES):
            if not waiting:
                break
            r = requests.get("https://api.resend.com/emails", timeout=5, params={"limit": 100, **({"after": after} if after else {})},
                             headers={"Authorization": f"Bearer {config.RESEND_API_KEY}", "User-Agent": "gitpulse/1.0"})
            if r.status_code in (401, 403):
                _can_see = False
                return False
            if r.status_code != 200:
                log.warning("Resend didn't list emails: %s", r.status_code)
                break
            _can_see = True
            body = r.json()
            for m in body.get("data") or []:
                row = waiting.pop(m.get("id"), None)
                if row and m.get("last_event") and m["last_event"] != row.get("delivery"):
                    _log().update_one({"_id": row["_id"]}, {"$set": {"delivery": m["last_event"]}})
            if not body.get("has_more") or not body.get("data"):
                break
            after = body["data"][-1]["id"]
    except Exception:  # noqa: BLE001
        log.warning("Couldn't ask Resend about deliveries", exc_info=True)
    return _can_see


def dead(emails: list[str] | None = None) -> dict[str, str]:
    """{email: why} for addresses not to write to; all of them, or among `emails`."""
    q = {"delivery": {"$in": list(DEAD)}, **({"email": {"$in": emails}} if emails is not None else {})}
    return {r["email"]: DEAD[r["delivery"]] for r in _log().find(q, {"email": 1, "delivery": 1})}
