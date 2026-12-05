"""Profile views: how often the GitHub profile page is opened.

GitHub has no API for this. Many profiles carry a view-counter badge in their
profile README (github.com/<login>/<login>), and the counter is the only record
there is. We support komarev.com's counter (github-profile-views-counter), the
most common one.

Reading the badge counts as a view: the counter adds one for every request, and
has no read-only mode. So a sync reads it at most once a day, and each day's gain
is the difference from the previous read less our own read (one per day, about
nothing against a profile's real traffic). The badge is read only when the README
already shows it: we never create a counter for someone who doesn't use one.
"""

import logging
import re
from datetime import datetime, timezone
from urllib.parse import parse_qs

from ..tenant import current
from ..tenant import tenant_db as get_db
from .github_service import _session, fetch_profile_readme

log = logging.getLogger(__name__)

SOURCE = "komarev"
_BADGE = re.compile(r"komarev\.com/ghpvc/?\?([^\s\"'()<>\]]+)", re.I)
_COUNT = re.compile(r">\s*([\d,]+)\s*</text>")
_LOGIN = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")


def _meta_id() -> str:
    return f"profile_views:{current().user_id}"


def counter_username(readme: str | None) -> str | None:
    """The username the README's komarev badge counts for, if it has one."""
    for m in _BADGE.finditer(readme or ""):
        name = (parse_qs(m.group(1).replace("&amp;", "&")).get("username") or [""])[0]
        if _LOGIN.match(name):
            return name
    return None


def read_counter(username: str) -> int:
    """The counter's value (this read included)."""
    r = _session.get("https://komarev.com/ghpvc/", params={"username": username},
                     headers={"User-Agent": "GitPulse"}, timeout=10)
    r.raise_for_status()
    found = _COUNT.findall(r.text)
    if not found:
        raise ValueError("No count in the counter's image.")
    return int(found[-1].replace(",", ""))


def counter_status() -> dict:
    doc = get_db()["meta"].find_one({"_id": _meta_id()}, {"_id": 0}) or {}
    return {"enabled": bool(doc.get("username")), "source": SOURCE if doc.get("username") else None,
            "checked_at": doc.get("checked_at")}


def sync_profile_views() -> dict:
    """Read the counter once a day. Returns {"profile_views": count} when read."""
    db = get_db()
    now = datetime.now(timezone.utc)
    today = now.date().isoformat()
    col = db["profile_views"]
    if col.find_one({"date": today}, {"_id": 1}):
        return {}

    username = counter_username(fetch_profile_readme(current().github_login))
    db["meta"].update_one({"_id": _meta_id()},
                          {"$set": {"username": username, "source": SOURCE, "checked_at": now}}, upsert=True)
    if not username:
        return {}

    count = read_counter(username)
    last = col.find_one({}, {"count": 1}, sort=[("date", -1)])
    # Our previous read is in this count too; take it off. Never negative (a
    # counter reset, or a different badge).
    gained = max(0, count - last["count"] - 1) if last else None
    col.update_one({"date": today}, {"$set": {"date": today, "count": count, "gained": gained,
                                              "read_at": now}}, upsert=True)
    return {"profile_views": count}
