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
from . import contributions_service, follower_service, following_service
from . import profile_service, repo_service, sync_state

log = logging.getLogger(__name__)

STEPS = [
    ("profile", "Profile"),
    ("followers", "Followers"),
    ("following", "Following"),
    ("repos", "Repositories & traffic"),
    ("contributions", "Contributions"),
]

# A job still marked running after this long died with its process (a restart or a
# deploy); a new one may start.
_STALE_AFTER = timedelta(minutes=30)


def is_unauthorized(e: Exception) -> bool:
    return isinstance(e, requests.HTTPError) and e.response is not None and e.response.status_code == 401


def run_full_sync(progress: Callable[[str], None] = lambda step: None) -> dict:
    """Sync everything for the user in scope. Raises on failure; a token GitHub
    rejects is also flagged so the user is asked to reconnect."""
    from ..github_account import mark_token_revoked

    try:
        return _run_full_sync(progress)
    except requests.HTTPError as e:
        if is_unauthorized(e):
            t = current()
            mark_token_revoked(t.token_owner or t.user_id)
        raise


def _run_full_sync(progress: Callable[[str], None]) -> dict:
    from ..github_account import adopt_legacy_data

    adopt_legacy_data(current())

    progress("profile")
    profile_service.get_profile(force=True)
    progress("followers")
    followers = follower_service.sync_followers()
    progress("following")
    following_count = following_service.sync_following()
    progress("repos")
    repos = repo_service.sync_repos()
    progress("contributions")
    contrib = contributions_service.sync_contributions()

    # Stamped last, so it only moves when every step above actually finished.
    synced_at = sync_state.mark_synced()
    return {
        **followers,
        "synced_at": synced_at,
        "total_following": following_count,
        "total_repos": repos["total_repos"],
        "total_contributions": contrib["total_contributions"],
    }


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
    doc = _jobs().find_one({"_id": account})
    if not doc:
        return None
    return {
        "status": doc["status"],
        "step": doc.get("step"),
        "steps": [{"id": s, "label": label} for s, label in STEPS],
        "started_at": _iso(doc.get("started_at")),
        "finished_at": _iso(doc.get("finished_at")),
        "error": doc.get("error"),
        # Machine-readable: "github_reconnect_required" sends the app to Reconnect.
        "error_code": doc.get("error_code"),
        # The finished sync's summary (counts), for the Sync button's toast.
        "result": doc.get("result"),
    }


def start_job(tenant: Tenant) -> bool:
    """Start a background sync of the tenant's GitHub account. False if one is
    already running for it (started by anyone sharing the account)."""
    now = datetime.now(timezone.utc)
    try:
        _jobs().find_one_and_update(
            {
                "_id": tenant.user_id,
                "$or": [{"status": {"$ne": "running"}}, {"started_at": {"$lt": now - _STALE_AFTER}}],
            },
            {
                "$set": {
                    "status": "running",
                    "step": STEPS[0][0],
                    "started_at": now,
                    "finished_at": None,
                    "error": None,
                    "error_code": None,
                    "result": None,
                }
            },
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )
    except DuplicateKeyError:
        return False  # a running job exists, so the upsert collided with it

    if SYNC_WORKER_FUNCTION:
        try:
            _invoke_worker(tenant)
        except Exception:
            log.exception("Couldn't hand the sync for %s to the worker", tenant.github_login)
            _finish(tenant.user_id, failed=True, message="Couldn't start the sync. Please try again.")
            return True  # a job was started (and failed); the app reads its status
    else:
        threading.Thread(target=run_job, args=(tenant.user_id, tenant.token_owner),
                         name=f"sync-{tenant.github_login}", daemon=True).start()
    return True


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


def _finish(user_id, failed: bool, message: str | None = None, code: str | None = None, result=None) -> None:
    _jobs().update_one(
        {"_id": user_id},
        {"$set": {
            "status": "failed" if failed else "done",
            "step": None,
            "error": message,
            "error_code": code,
            "result": result,
            "finished_at": datetime.now(timezone.utc),
        }},
    )


def _run(tenant: Tenant, last_try: bool = True) -> str:
    """Run the sync; "ok", "failed" or "unauthorized". An unauthorized run that
    isn't the last try leaves the job running for the next token."""
    jobs = _jobs()

    def progress(step: str) -> None:
        jobs.update_one({"_id": tenant.user_id}, {"$set": {"step": step}})

    started = time.monotonic()
    with use(tenant):
        try:
            result = run_full_sync(progress)
            _finish(tenant.user_id, failed=False, result=result)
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
                metrics.emit(SyncFailed=1)
                log.exception("Sync failed for %s", tenant.github_login)
            _finish(tenant.user_id, failed=True, message=message, code=code)
            return "unauthorized" if code else "failed"
