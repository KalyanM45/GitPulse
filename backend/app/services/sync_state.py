"""When the data was last refreshed.

Syncs happen in three places — the Sync button, the in-process scheduler, and the
GitHub Actions cron — and two of those run nowhere near the browser. Without a
marker the frontend has no way to learn that the numbers on screen are now old, so
a tab left open shows the pre-sync data indefinitely.

This is one document holding one timestamp. The frontend polls it and refreshes
everything when it moves, which is far cheaper than polling the real endpoints.
"""

from datetime import datetime, timezone

from ..tenant import tenant_db as get_db

from ..tenant import current


def _doc_id() -> str:
    return f"sync:{current().user_id}"


def _col():
    return get_db()["meta"]


def status() -> dict:
    """Small enough to poll. Deliberately carries nothing but the timestamp."""
    doc = _col().find_one({"_id": _doc_id()}, {"last_sync_at": 1, "_id": 0}) or {}
    at = doc.get("last_sync_at")
    return {"last_sync_at": at.isoformat() if isinstance(at, datetime) else None}


def last_synced_at() -> datetime | None:
    """When the previous sync finished (any kind, follower-only included), as UTC."""
    doc = _col().find_one({"_id": _doc_id()}, {"last_sync_at": 1, "_id": 0}) or {}
    at = doc.get("last_sync_at")
    if not isinstance(at, datetime):
        return None
    return at if at.tzinfo else at.replace(tzinfo=timezone.utc)


def mark_synced(full: bool = False) -> str:
    """Record that a sync just finished. Returns the timestamp as `status()` reports it.

    Read back rather than returned from the value written, because the two do not
    match otherwise: BSON stores datetimes at millisecond precision and pymongo
    hands them back without a tzinfo, so `datetime.now(timezone.utc).isoformat()`
    and the stored value differ in both the microseconds and the trailing offset.

    That matters because the client compares the two as strings — it adopts the
    timestamp returned here so that its next poll of /api/sync-status sees no
    change. A near-miss would look like a second sync and trigger a pointless
    refetch of everything.

    `full` marks a complete sync (every step). The scheduler decides when the next
    full sync is due from that alone: the followers & following check also moves
    last_sync_at, and counting it would keep a Pro account from ever being due.
    """
    now = datetime.now(timezone.utc)
    fields = {"last_sync_at": now, **({"last_full_sync_at": now} if full else {})}
    _col().update_one({"_id": _doc_id()}, {"$set": fields}, upsert=True)
    return status()["last_sync_at"]
