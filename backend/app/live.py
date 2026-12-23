"""What GitPulse is doing right now, for the admin console's Live page.

Read from what the jobs already write as they go: sync_jobs (a sync's step, how far
into it, and a short log), sync_runs (followers checks, and what finished lately),
pulse_jobs, and github_meta "developers" (the weekly shared list behind ranks).
Statuses and counts only: never a repository's or a follower's name.
"""

from datetime import datetime, timedelta, timezone

from . import database
from .auth.sessions import aware
from .services import developers_service, sync_runner

# A followers check takes seconds; one "running" for longer died without closing its entry.
_CHECK_LIMIT = timedelta(minutes=15)
_PULSE_LIMIT = timedelta(minutes=5)
RECENT = 15


def _iso(dt) -> str | None:
    dt = aware(dt)
    return dt.isoformat() if dt else None


def _log(rows) -> list[dict]:
    return [{"at": _iso(r["at"]), "text": r["text"]} for r in rows or []]


def _sync(job: dict, login: str) -> dict:
    detail = job.get("detail") or {}
    return {
        "login": login,
        "status": job["status"],
        "trigger": job.get("trigger"),
        "step": job.get("step"),
        "steps": [{"id": s, "label": label} for s, label in sync_runner.STEPS],
        # No "item": it names a repository or a follower.
        "detail": {"done": detail["done"], "total": detail["total"]} if detail.get("total") else None,
        "started_at": _iso(job.get("started_at")),
        "progress_at": _iso(job.get("progress_at")),
        "queue": sync_runner.queue_place(job) if job["status"] == "queued" else None,
        "log": _log(job.get("log")) if job["status"] == "running" else [],
    }


def snapshot(now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    db = database.get_db()
    sync_runner.reap_stalled_jobs()
    jobs = list(db["sync_jobs"].find({"status": {"$in": ["running", "queued"]}}).sort(
        [("status", -1), ("started_at", 1), ("queued_at", 1)]))
    checks = list(db["sync_runs"].find(
        {"kind": "followers", "status": "running", "started_at": {"$gt": now - _CHECK_LIMIT}}))
    pulses = list(db["pulse_jobs"].find({"status": "running", "progress_at": {"$gt": now - _PULSE_LIMIT}}))
    recent = list(db["sync_runs"].find({"status": {"$in": ["done", "failed"]}}).sort(
        [("started_at", -1), ("_id", -1)]).limit(RECENT))

    ids = {j["_id"] for j in jobs} | {r["account"] for r in checks + recent} | {p["owner_id"] for p in pulses}
    logins = {a["data_id"]: a.get("login") for a in db["github_accounts"].find({"data_id": {"$in": list(ids)}})}

    def who(account) -> str:
        return logins.get(account) or "unknown"

    return {
        "now": _iso(now),
        "max_running": sync_runner._max_running(),
        "syncs": [_sync(j, who(j["_id"])) for j in jobs],
        "checks": [{"login": who(r["account"]), "started_at": _iso(r["started_at"])} for r in checks],
        "pulses": [{"login": who(p["owner_id"]), "year": p.get("year"), "started_at": _iso(p.get("started_at"))}
                   for p in pulses],
        "list": developers_service.progress(now),
        "recent": [{"id": str(r["_id"]), "login": who(r["account"]), "kind": r.get("kind", "full"),
                    "trigger": r.get("trigger"), "status": r["status"], "finished_at": _iso(r.get("finished_at")),
                    "duration_s": r.get("duration_s"), "error": r.get("error")} for r in recent],
    }
