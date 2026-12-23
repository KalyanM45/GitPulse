"""Running a full sync for one user — inline, or as a background job with progress.

The first sync after connecting GitHub can take minutes for an account with many
repositories (several GitHub calls per repo), far longer than an HTTP request should
be held open. So syncs the app asks for run as background jobs, and the app polls
their progress.

Where a job runs depends on the host:
  - a long-running server (local, Docker): a thread in the same process;
  - AWS Lambda: the sync worker function, invoked asynchronously. A thread can't
    work there: Lambda freezes the function the moment the response is sent.
"""

import json
import logging
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Callable

import requests
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from .. import database, metrics
from ..config import SYNC_WORKER_FUNCTION
from ..tenant import Tenant, current, use
from . import contributions_service, follower_service, following_service, github_service
from . import profile_service, profile_views_service, pulse_extras_service, rank_service, repo_health_service, repo_service, star_service, stargazer_service, sync_state
from . import sync_log

log = logging.getLogger(__name__)

STEPS = [
    ("profile", "Profile"),
    ("followers", "Followers"),
    ("following", "Following"),
    ("repos", "Repositories & traffic"),
    ("health", "Issues, pull requests & releases"),
    ("cards", "Follower details"),
    ("contributions", "Contributions"),
    ("ranks", "Ranks"),
]
LOG_SIZE = 40  # lines of a running sync's log kept on its job
# Year in Pulse is not part of a sync: its GitHub searches run only when someone
# presses Generate on its page (start_pulse).

# A running job reports progress on every step and every GitHub request (written
# at most every _HEARTBEAT_EVERY). One that has reported nothing for _NO_PROGRESS_LIMIT
# is stuck or dead (its process was stopped, it hit Lambda's 15 minutes, GitHub stopped
# answering): it is marked failed and a new one may start. A long sync of a large
# account is fine for as long as it keeps moving; only silence stops it.
_NO_PROGRESS_LIMIT = timedelta(minutes=10)
_HEARTBEAT_EVERY = timedelta(seconds=20)
STALLED_MESSAGE = ("The sync stopped making progress, so it was stopped. "
                   "It runs again at the next scheduled sync, or press Sync to retry now.")


def _stalled(now: datetime) -> dict:
    """Filter: running jobs with no progress for _NO_PROGRESS_LIMIT."""
    cutoff = now - _NO_PROGRESS_LIMIT
    return {"status": "running", "$or": [
        {"progress_at": {"$lt": cutoff}},
        {"progress_at": {"$exists": False}, "started_at": {"$lt": cutoff}},
    ]}


def reap_stalled_jobs(account=None) -> int:
    """Mark jobs that stopped making progress as failed (one account's, or all)."""
    now = datetime.now(timezone.utc)
    flt = _stalled(now) if account is None else {"_id": account, **_stalled(now)}
    for job in _jobs().find(flt, {"run_id": 1}):
        sync_log.finish(job.get("run_id"), failed=True, error=STALLED_MESSAGE, code="sync_stalled")
    n = _jobs().update_many(flt, {"$set": {
        "status": "failed", "step": None, "error": STALLED_MESSAGE, "error_code": "sync_stalled",
        "result": None, "finished_at": now,
    }}).modified_count
    if n:
        metrics.emit(SyncStalled=n)
        log.warning("Stopped %d sync job(s) that made no progress for %s.", n, _NO_PROGRESS_LIMIT)
        _start_queued_safely()  # their slots are free
    return n


def is_unauthorized(e: Exception) -> bool:
    return isinstance(e, requests.HTTPError) and e.response is not None and e.response.status_code == 401


class GitHubHiccup(Exception):
    """GitHub answered 401 once, but the token still works: a one-off, so the
    sync failed without the user having to reconnect."""


def run_full_sync(progress: Callable[..., None] = lambda step, detail=None: None) -> dict:
    """Sync everything for the user in scope. Raises on failure. A 401 from GitHub
    flags the token (the user is asked to reconnect) only if GitHub refuses it
    again when re-checked; otherwise GitHubHiccup is raised instead."""
    from ..github_account import mark_token_revoked

    try:
        return _run_full_sync(progress)
    except requests.HTTPError as e:
        if is_unauthorized(e) and not mark_token_revoked(current(), e):
            raise GitHubHiccup("GitHub refused one request but still accepts the token.") from e
        raise


def run_audience_check() -> dict:
    """Followers and following, together, for the user in scope: the short check
    that runs between full syncs. Raises on failure (a 401 flags the token, as in
    run_full_sync)."""
    from ..github_account import mark_token_revoked, refresh_identity

    try:
        with use(refresh_identity(current())):
            followers = follower_service.sync_followers()
            following = following_service.sync_following()
            # Follower details too, so new followers' emails and counts show within
            # hours rather than at the next full sync.
            followers |= _optional(follower_service.refresh_follower_cards)
    except requests.HTTPError as e:
        if is_unauthorized(e) and not mark_token_revoked(current(), e):
            raise GitHubHiccup("GitHub refused one request but still accepts the token.") from e
        raise
    sync_state.mark_synced()
    return {**followers, "total_following": following}


def _run_full_sync(progress: Callable[..., None]) -> dict:
    from ..github_account import refresh_identity

    with use(refresh_identity(current())):
        return _sync_everything(progress)


def _sync_everything(progress: Callable[..., None]) -> dict:
    from ..github_account import adopt_legacy_data

    adopt_legacy_data(current())

    progress("profile")
    profile_service.get_profile(force=True)
    progress("followers")
    followers = follower_service.sync_followers()
    progress("following")
    following_count = following_service.sync_following()
    progress("repos")
    repos = repo_service.sync_repos(
        on_repo=lambda done, total, name: progress("repos", {"done": done, "total": total, "item": name}))
    progress("health")
    extras = _optional(repo_health_service.sync_health) | _optional(star_service.backfill_star_history)
    extras |= _optional(stargazer_service.sync_stargazers)
    if not current().public_only:  # owner-only: not for a tracked profile
        extras |= _optional(profile_views_service.sync_profile_views)
    progress("cards")
    extras |= _optional(lambda: follower_service.refresh_follower_cards(
        on_batch=lambda done, total, item: progress("cards", {"done": done, "total": total, "item": item})))
    progress("contributions")
    contrib = contributions_service.sync_contributions()
    # GitHub search, once a day (skipped when done in the last 20 hours).
    progress("ranks")
    extras |= _optional(lambda: rank_service.sync_ranks(
        on_repo=lambda done, total, name: progress("ranks", {"done": done, "total": total, "item": name})))

    # Stamped last, so it only moves when every step above actually finished.
    synced_at = sync_state.mark_synced(full=True)
    return {
        **followers,
        "synced_at": synced_at,
        "total_following": following_count,
        "total_repos": repos["total_repos"],
        "total_contributions": contrib["total_contributions"],
        **extras,
    }


def _optional(step: Callable[[], dict]) -> dict:
    """Run an extra step whose failure shouldn't fail the whole sync (the core
    data is already stored). A 401 still propagates: the token is the problem."""
    try:
        return step() or {}
    except requests.HTTPError as e:
        if is_unauthorized(e):
            raise
        log.warning("Sync step %s failed.", step.__qualname__, exc_info=True)
    except Exception:
        log.warning("Sync step %s failed.", step.__qualname__, exc_info=True)
    return {}


# ── Background jobs ──────────────────────────────────────────────────────────

def _jobs():
    return database.get_db()["sync_jobs"]


def _iso(dt):
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def job_status(account) -> dict | None:
    """The sync job of a GitHub account's data (github_account.account_id): shared
    by everyone connected to it."""
    reap_stalled_jobs(account)
    doc = _jobs().find_one({"_id": account})
    if not doc:
        return None
    return {
        "status": doc["status"],
        "step": doc.get("step"),
        # How far into the step, while running: {"done", "total", "item"} (the
        # repository being fetched). None for steps that don't report it.
        "detail": doc.get("detail") if doc["status"] == "running" else None,
        "steps": [{"id": s, "label": label} for s, label in STEPS],
        "started_at": _iso(doc.get("started_at")),
        "finished_at": _iso(doc.get("finished_at")),
        "error": doc.get("error"),
        # Machine-readable: "github_reconnect_required" sends the app to Reconnect.
        "error_code": doc.get("error_code"),
        # The finished sync's summary (counts), for the Sync button's toast.
        "result": doc.get("result"),
        # While waiting in line: its place and when it should start.
        "queue": queue_place(doc) if doc["status"] == "queued" else None,
    }


# ── The line ─────────────────────────────────────────────────────────────────
# At most schedule.MAX_RUNNING syncs run at once: they share the AWS account's
# Lambda concurrency with the API. A sync someone asks for while every slot is
# taken (connecting GitHub, Sync now) waits in line, first come first served, and
# starts the moment a running one finishes. The schedule's own syncs start only
# when nobody is waiting (schedule.dispatch starts the line first).

# How long a sync takes when there's no history yet to measure it from.
_TYPICAL_DEFAULT_S = 180


def _max_running() -> int:
    from .. import schedule
    return schedule.MAX_RUNNING


def _running() -> int:
    return _jobs().count_documents({"status": "running"})


def _typical_duration_s() -> float:
    """The median length of the last 50 finished full syncs, across accounts."""
    runs = database.get_db()["sync_runs"].find(
        {"kind": "full", "status": "done", "duration_s": {"$gt": 0}}, {"duration_s": 1},
    ).sort("finished_at", -1).limit(50)
    times = sorted(r["duration_s"] for r in runs)
    if not times:
        return _TYPICAL_DEFAULT_S
    return max(times[len(times) // 2], 30)


def queue_place(doc: dict) -> dict:
    """Where a queued job stands: how many are ahead of it, and when it should
    start if each sync takes the typical time (a slot frees when a running sync
    ends; the line moves one per freed slot)."""
    import heapq

    now = datetime.now(timezone.utc)
    queued_at = doc.get("queued_at") or now
    # The database keeps milliseconds: two joining in the same one are ordered by id,
    # as start_queued takes them.
    ahead = _jobs().count_documents({"status": "queued", "$or": [
        {"queued_at": {"$lt": queued_at}},
        {"queued_at": queued_at, "_id": {"$lt": doc["_id"]}},
    ]})
    typical = timedelta(seconds=_typical_duration_s())
    # When each slot is free: running syncs end after the typical time (one past
    # it is about to end); empty slots are free now.
    ends = []
    for j in _jobs().find({"status": "running"}, {"started_at": 1}):
        started = j.get("started_at")
        started = started.replace(tzinfo=timezone.utc) if started and started.tzinfo is None else started
        ends.append(max(started + typical, now + timedelta(seconds=30)) if started else now + typical)
    slots = max(_max_running(), 1)
    ends = sorted(ends)[:slots] + [now] * max(slots - len(ends), 0)
    heapq.heapify(ends)
    start = now
    for _ in range(ahead + 1):
        start = heapq.heappop(ends)
        heapq.heappush(ends, start + typical)
    return {"position": ahead + 1, "ahead": ahead, "estimated_start_at": _iso(start),
            "queued_at": _iso(queued_at)}


def start_job(tenant: Tenant, trigger: str = "manual", started_by=None) -> bool:
    """Start a background sync of the tenant's GitHub account, or put it in line
    when every slot is taken. False if one is already running or waiting for it
    (started by anyone sharing the account).

    trigger and started_by go to the activity log (sync_log): "scheduled" or
    "retry" from the schedule, "manual" or "connect" with the user who did it."""
    now = datetime.now(timezone.utc)
    if started_by is None and trigger in ("manual", "connect"):
        started_by = tenant.token_owner
    # Read before the claim, so this job doesn't count itself.
    wait = _running() >= _max_running() or bool(_jobs().find_one({"status": "queued"}, {"_id": 1}))
    try:
        _jobs().find_one_and_update(
            {
                "_id": tenant.user_id,
                "$or": [{"status": {"$nin": ["running", "queued"]}}, _stalled(now)],
            },
            {
                "$set": {
                    "status": "queued" if wait else "running",
                    "step": None if wait else STEPS[0][0],
                    "detail": None,
                    "queued_at": now if wait else None,
                    "started_at": None if wait else now,
                    "progress_at": None if wait else now,
                    "finished_at": None,
                    "error": None,
                    "error_code": None,
                    "result": None,
                    "trigger": trigger,
                    "started_by": started_by,
                    "token_owner": tenant.token_owner,
                    "run_id": None,
                }
            },
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )
    except DuplicateKeyError:
        return False  # a running or waiting job exists, so the upsert collided with it
    if not wait and _running() > _max_running():
        # Another start took the last slot between the count and the claim: join
        # the line instead, so the cap holds (it's what keeps the API responsive).
        wait = bool(_jobs().update_one(
            {"_id": tenant.user_id, "status": "running", "run_id": None},
            {"$set": {"status": "queued", "step": None, "queued_at": now, "started_at": None, "progress_at": None}},
        ).modified_count)
    if wait:
        log.info("Sync for %s is waiting in line.", tenant.github_login)
        _start_queued_safely()  # a slot may have freed since the count
        return True
    _launch(tenant, trigger, started_by)
    return True


def start_queued() -> int:
    """Start waiting jobs, oldest first, while there's a free slot. Called when a
    sync ends and by every schedule run."""
    from ..github_account import tenants_for_account

    # A start that fails finishes its job, and finishing starts the line: don't
    # run the line again from inside itself.
    if getattr(_line, "busy", False):
        return 0
    _line.busy = True
    try:
        return _start_queued(tenants_for_account)
    finally:
        _line.busy = False


_line = threading.local()


def _start_queued(tenants_for_account) -> int:
    started = 0
    while _running() < _max_running():
        now = datetime.now(timezone.utc)
        doc = _jobs().find_one_and_update(
            {"status": "queued"},
            {"$set": {"status": "running", "step": STEPS[0][0], "started_at": now, "progress_at": now}},
            sort=[("queued_at", 1), ("_id", 1)],
            return_document=ReturnDocument.AFTER,
        )
        if not doc:
            break
        if _running() > _max_running():
            # Two lines moving at once took the same slot: give this one back,
            # keeping its place (queued_at is unchanged). The next finish or
            # schedule run starts it.
            _jobs().update_one({"_id": doc["_id"], "status": "running", "run_id": None},
                               {"$set": {"status": "queued", "step": None, "started_at": None, "progress_at": None}})
            break
        prefer = doc.get("token_owner")
        tenants = sorted(tenants_for_account(doc["_id"]), key=lambda t: t.token_owner != prefer)
        if not tenants:
            _finish(doc["_id"], failed=True, message="GitHub access was revoked. Reconnect your GitHub account.",
                    code="github_reconnect_required")
            continue
        _launch(tenants[0], doc.get("trigger") or "manual", doc.get("started_by"))
        started += 1
    return started


def _start_queued_safely() -> None:
    try:
        start_queued()
    except Exception:
        log.exception("Couldn't start the next sync in line; the schedule tries again within 5 minutes.")


def _launch(tenant: Tenant, trigger: str, started_by) -> None:
    """Run the job just marked running for the tenant's account: log it, then hand
    it to the worker (Lambda) or a thread (a long-running server)."""
    # Logged only once the job is ours and starting, so a refused start leaves no
    # entry and the run's duration doesn't include the wait in line.
    run_id = sync_log.start(tenant.user_id, trigger, started_by=started_by)
    _jobs().update_one({"_id": tenant.user_id, "status": "running", "run_id": None},
                       {"$set": {"run_id": run_id, "log": []}})

    if SYNC_WORKER_FUNCTION:
        try:
            _invoke_worker(tenant)
        except Exception:
            log.exception("Couldn't hand the sync for %s to the worker", tenant.github_login)
            _finish(tenant.user_id, failed=True, message="Couldn't start the sync. Please try again.")
    else:
        threading.Thread(target=run_job, args=(tenant.user_id, tenant.token_owner),
                         name=f"sync-{tenant.github_login}", daemon=True).start()


def _invoke_worker(tenant: Tenant) -> None:
    """Queue the sync on the worker Lambda and return at once (InvocationType=Event)."""
    import boto3  # in the Lambda runtime; not needed anywhere else

    payload = {"task": "sync_user", "user_id": str(tenant.user_id)}
    if tenant.token_owner:
        payload["token_owner"] = str(tenant.token_owner)
    boto3.client("lambda").invoke(
        FunctionName=SYNC_WORKER_FUNCTION,
        InvocationType="Event",
        Payload=json.dumps(payload).encode(),
    )


# ── Year in Pulse: Generate ─────────────────────────────────────────────────

def start_pulse(tenant: Tenant, year: int) -> None:
    """Gather the year's Year in Pulse figures in the background (the job was
    claimed with pulse_extras_service.claim): the worker Lambda, or a thread."""
    if SYNC_WORKER_FUNCTION:
        import boto3

        payload = {"task": "pulse_generate", "user_id": str(tenant.user_id), "year": year}
        if tenant.token_owner:
            payload["token_owner"] = str(tenant.token_owner)
        boto3.client("lambda").invoke(FunctionName=SYNC_WORKER_FUNCTION, InvocationType="Event",
                                      Payload=json.dumps(payload).encode())
    else:
        threading.Thread(target=run_pulse, args=(tenant.user_id, year, tenant.token_owner),
                         name=f"pulse-{tenant.github_login}", daemon=True).start()


def run_pulse(account, year: int, prefer=None) -> None:
    """Worker entry point for Generate: the account's first usable token."""
    from ..github_account import tenants_for_account

    tenants = sorted(tenants_for_account(account), key=lambda t: t.token_owner != prefer)
    if not tenants:
        log.error("Year in Pulse: no usable token for %s.", account)
        return
    with use(tenants[0]):
        pulse_extras_service.run_generate(year)


def start_developers() -> str:
    """Refresh the shared list of developers (developers_service) on the worker Lambda."""
    if not SYNC_WORKER_FUNCTION:
        return "no worker"  # locally: python -m app.services.developers_service
    import boto3

    boto3.client("lambda").invoke(FunctionName=SYNC_WORKER_FUNCTION, InvocationType="Event",
                                  Payload=json.dumps({"task": "developers"}).encode())
    return "started"


def run_job(account, prefer=None) -> None:
    """Worker entry point: run the job start_job claimed for this GitHub account.

    Any usable token of anyone sharing the account will do, the one of whoever
    started it first. If GitHub rejects a token, that person is asked to reconnect
    and the next token is tried, so one revoked token doesn't stall everyone.
    """
    from ..github_account import tenants_for_account

    tenants = sorted(tenants_for_account(account), key=lambda t: t.token_owner != prefer)
    for i, tenant in enumerate(tenants):
        if _run(tenant, last_try=i == len(tenants) - 1) != "unauthorized":
            return
    if not tenants:
        _finish(account, failed=True, message="GitHub access was revoked. Reconnect your GitHub account.",
                code="github_reconnect_required")


def _finish(user_id, failed: bool, message: str | None = None, code: str | None = None, result=None,
            started_at=None) -> None:
    # With started_at: only if that run is still the job's current one (a run that
    # was stopped as stalled, then woke up, mustn't overwrite a newer job).
    job = _jobs().find_one({"_id": user_id, **({"started_at": started_at} if started_at else {}),
                            "status": "running"}, {"run_id": 1, "trigger": 1}) or {}
    _jobs().update_one(
        {"_id": user_id, **({"started_at": started_at} if started_at else {})},
        {"$set": {
            "status": "failed" if failed else "done",
            "step": None,
            "error": message,
            "error_code": code,
            "result": result,
            "finished_at": datetime.now(timezone.utc),
        }},
    )
    sync_log.finish(job.get("run_id"), failed, error=message, code=code, result=result)
    # A failed scheduled sync is tried once more soon; a revoked token isn't (it
    # needs its owner to reconnect first), nor a retry (that was the once).
    if failed and job.get("trigger") == "scheduled" and code != "github_reconnect_required":
        from .. import schedule
        schedule.mark_retry(user_id)
    _start_queued_safely()


def _run(tenant: Tenant, last_try: bool = True) -> str:
    """Run the sync; "ok", "failed" or "unauthorized". An unauthorized run that
    isn't the last try leaves the job running for the next token."""
    jobs = _jobs()
    doc = jobs.find_one({"_id": tenant.user_id}, {"started_at": 1, "trigger": 1}) or {}
    run_started_at = doc.get("started_at")
    started_by_someone = doc.get("trigger") in ("manual", "connect")
    mine = {"_id": tenant.user_id, "status": "running",
            **({"started_at": run_started_at} if run_started_at else {})}
    last_beat = [datetime.min.replace(tzinfo=timezone.utc)]

    def progress(step: str, detail: dict | None = None) -> None:
        """Enter a step; detail ({"done", "total", "item"}) says how far into it."""
        now = datetime.now(timezone.utc)
        last_beat[0] = now
        # The log is for the admin console (live.py): counts, never a name.
        label = dict(STEPS).get(step, step)
        text = f"{label}: {detail['done']} of {detail['total']}" if detail else f"{label}: started"
        jobs.update_one(mine, {"$set": {"step": step, "detail": detail, "progress_at": now},
                               "$push": {"log": {"$each": [{"at": now, "text": text}], "$slice": -LOG_SIZE}}})

    def heartbeat() -> None:
        now = datetime.now(timezone.utc)
        if now - last_beat[0] >= _HEARTBEAT_EVERY:
            last_beat[0] = now
            jobs.update_one(mine, {"$set": {"progress_at": now}})

    started = time.monotonic()
    hook = github_service.on_request.set(heartbeat)
    try:
        if started_by_someone:
            with profile_views_service.read_again_today():
                return _run_tracked(tenant, progress, started, last_try, run_started_at)
        return _run_tracked(tenant, progress, started, last_try, run_started_at)
    finally:
        github_service.on_request.reset(hook)


def _run_tracked(tenant: Tenant, progress, started: float, last_try: bool, run_started_at) -> str:
    with use(tenant):
        try:
            result = run_full_sync(progress)
            _finish(tenant.user_id, failed=False, result=result, started_at=run_started_at)
            metrics.emit(SyncSucceeded=1, SyncDurationSeconds=round(time.monotonic() - started, 1))
            log.info("Sync finished for %s", tenant.github_login)
            return "ok"
        except Exception as e:
            message = "Something went wrong while syncing. Please try again."
            code = None
            if is_unauthorized(e):
                message = "GitHub access was revoked. Reconnect your GitHub account."
                code = "github_reconnect_required"
                metrics.emit(SyncReconnectNeeded=1)
                log.warning("GitHub rejected a token for %s; its owner needs to reconnect.", tenant.github_login)
                if not last_try:
                    return "unauthorized"
            else:
                if isinstance(e, requests.HTTPError) and e.response is not None and e.response.status_code == 403:
                    message = "GitHub's rate limit was hit. The sync will work again within an hour."
                elif isinstance(e, GitHubHiccup):
                    message = "GitHub had a brief problem during the sync. Please try again."
                metrics.emit(SyncFailed=1)
                log.exception("Sync failed for %s", tenant.github_login)
            _finish(tenant.user_id, failed=True, message=message, code=code, started_at=run_started_at)
            return "unauthorized" if code else "failed"
