"""Profile views: how often the GitHub profile page is opened.

GitHub has no API for this. Many profiles carry a view-counter badge in their
profile README (github.com/<login>/<login>), and the counter is the only record
there is. We support komarev.com's counter (github-profile-views-counter), the
most common one.

Reading the badge counts as a view: the counter adds one for every request, and
has no read-only mode. So a scheduled sync reads it at most once a day; a sync
someone starts reads it again. Each day's gain is the difference from the last
read of the day before, less our own reads that day (counted in "reads"). The badge is read only when the README
already shows it: we never create a counter for someone who doesn't use one.
"""

import logging
import re
from contextlib import contextmanager
from contextvars import ContextVar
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
_read_again: ContextVar[bool] = ContextVar("profile_views_read_again", default=False)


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


@contextmanager
def read_again_today():
    """Within this block a sync reads the counter even if it was read earlier
    today: for syncs someone started, who expects the figure to move."""
    token = _read_again.set(True)
    try:
        yield
    finally:
        _read_again.reset(token)


def sync_profile_views() -> dict:
    """Read the counter: once a day, or again when someone started the sync (see
    read_again_today). Returns {"profile_views": count} when read."""
    db = get_db()
    now = datetime.now(timezone.utc)
    today = now.date().isoformat()
    col = db["profile_views"]
    row = col.find_one({"date": today}, {"reads": 1})
    if row and not _read_again.get():
        return {}

    username = counter_username(fetch_profile_readme(current().github_login))
    db["meta"].update_one({"_id": _meta_id()},
                          {"$set": {"username": username, "source": SOURCE, "checked_at": now}}, upsert=True)
    if not username:
        return {}

    count = read_counter(username)
    # Every read of ours today is in the count, this one included; take them all
    # off the gain since the last read of an earlier day (whose own read is
    # already in that day's count). Rows from before "reads" was kept had one.
    reads = (row.get("reads", 1) if row else 0) + 1
    last = col.find_one({"date": {"$lt": today}}, {"count": 1}, sort=[("date", -1)])
    # Never negative (a counter reset, or a different badge).
    gained = max(0, count - last["count"] - reads) if last else None
    col.update_one({"date": today}, {"$set": {"date": today, "count": count, "gained": gained,
                                              "reads": reads, "read_at": now}}, upsert=True)
    return {"profile_views": count}
