"""A history of every sync, for the sync history on Settings → Data syncs.

One document per run, per GitHub account's data:

    kind        "full" (every step) or "followers" (the hourly follower check)
    trigger     "scheduled", "retry" (a failed scheduled sync, tried again),
                "manual" (Sync now) or "connect" (the first sync after connecting)
    started_by  the user who pressed Sync now or connected; None for the schedule
    status      running → done | failed
    duration_s, repos, error, error_code

Runs are deleted automatically after KEEP_FOR (TTL index on expires_at), so the
collection stays small. Nothing here holds a token or a raw GitHub response:
only the friendly error message the app already shows.
"""

from datetime import datetime, timedelta, timezone

from bson import ObjectId

from .. import database, errors

KEEP_FOR = timedelta(days=90)
TRIGGERS = ("scheduled", "retry", "manual", "connect")


def _col():
    return database.get_db()["sync_runs"]


def start(account, trigger: str, kind: str = "full", started_by=None) -> ObjectId:
    now = datetime.now(timezone.utc)
    return _col().insert_one({
        "account": account, "kind": kind, "trigger": trigger, "started_by": started_by,
        "status": "running", "started_at": now, "expires_at": now + KEEP_FOR,
    }).inserted_id


def finish(run_id, failed: bool, error: str | None = None, code: str | None = None,
           result: dict | None = None) -> None:
    if not run_id:
        return
    run = _col().find_one({"_id": run_id, "status": "running"}, {"started_at": 1, "account": 1, "started_by": 1,
                                                                   "kind": 1, "trigger": 1})
    if not run:
        return  # already closed (stopped as stalled, then woke up)
    now = datetime.now(timezone.utc)
    started = run["started_at"] if run["started_at"].tzinfo else run["started_at"].replace(tzinfo=timezone.utc)
    _col().update_one({"_id": run_id, "status": "running"}, {"$set": {
        "status": "failed" if failed else "done",
        "finished_at": now,
        "duration_s": round((now - started).total_seconds(), 1),
        "repos": (result or {}).get("total_repos"),
        "error": error if failed else None,
        "error_code": code if failed else None,
    }})
    if failed:
        errors.record_sync_failure(run, error, code)


def _iso(dt):
    if dt is None:
        return None
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).isoformat()


# The history filter: "scheduled" = the schedule and its retries; "you" = the
# syncs this viewer started (Sync now, and the first sync after connecting).
SCHEDULED = ["scheduled", "retry"]
BY_PEOPLE = ["manual", "connect"]


def _query(account, viewer_id, before: datetime | None, source: str | None) -> dict:
    q = {"account": account, **({"started_at": {"$lt": before}} if before else {})}
    if source == "scheduled":
        q["trigger"] = {"$in": SCHEDULED}
    elif source == "you":
        q.update(trigger={"$in": BY_PEOPLE}, started_by=viewer_id)
    return q


def count(account, viewer_id, source: str | None = None) -> int:
    """How many runs `recent` can page through with this filter."""
    return _col().count_documents(_query(account, viewer_id, None, source))


def recent(account, viewer_id, limit: int = 50, before: datetime | None = None,
           source: str | None = None, skip: int = 0) -> list[dict]:
    """The account's latest runs, newest first, as one viewer may see them: who
    started a run is "you", "member" (someone else sharing this GitHub account;
    never their name or email) or None (the schedule). `skip` pages by number."""
    q = _query(account, viewer_id, before, source)
    out = []
    for r in _col().find(q).sort([("started_at", -1), ("_id", -1)]).skip(max(0, skip)).limit(max(1, min(limit, 100))):
        by = r.get("started_by")
        out.append({
            "id": str(r["_id"]),
            "kind": r.get("kind", "full"),
            "trigger": r.get("trigger", "scheduled"),
            "started_by": None if by is None else ("you" if by == viewer_id else "member"),
            "status": r.get("status"),
            "started_at": _iso(r.get("started_at")),
            "finished_at": _iso(r.get("finished_at")),
            "duration_s": r.get("duration_s"),
            "repos": r.get("repos"),
            "error": r.get("error"),
        })
    return out
