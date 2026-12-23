"""
Scheduled syncs, without the web server.

On AWS Lambda the sync worker (lambda_handler.worker) runs these on EventBridge
schedules (template.yaml):

    dispatch()   every 5 minutes: start the full syncs that are due, then run the
                 due followers & following checks; each account at its own times
                 in its plan's cycles (schedule.py), highest plan first

Several users may share one GitHub account's data; it's synced once for all of
them, as often as the best plan among them allows.

Locally, `python -m app.cron` (from backend/) or scripts/sync.py runs main(): a
full sync of every connected user, one after another, in this process. Needs
MONGODB_URI, DB_NAME and TOKEN_ENCRYPTION_KEY (the same key as the API, to decrypt
each user's stored GitHub token).
"""
import logging
import os
import sys
from datetime import datetime, timezone

from typing import Callable

from . import account_deletion, schedule, tracked
from .github_account import iter_tenants
from .indexes import ensure_indexes
from .services import developers_service
from .services.sync_runner import is_unauthorized, run_full_sync
from .tenant import use

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s  %(levelname)s  %(message)s",
    datefmt="%Y-%m-%dT%H:%M:%SZ",
)
log = logging.getLogger(__name__)


def main():
    missing = [k for k in ["MONGODB_URI", "TOKEN_ENCRYPTION_KEY"] if not os.getenv(k)]
    if missing:
        log.error("Missing required environment variables: %s", ", ".join(missing))
        sys.exit(1)

    log.info("Starting sync at %s UTC", datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))
    # The API creates these at startup; this process never boots the API.
    ensure_indexes()

    ok = failed = revoked = 0
    for tenant in iter_tenants():
        with use(tenant):
            try:
                r = run_full_sync()
                ok += 1
                log.info(
                    "@%s synced — followers %d (+%d / -%d), repos %d",
                    tenant.github_login, r["total_followers"], r["new_followers"],
                    r["lost_followers"], r["total_repos"],
                )
            except Exception as e:
                # One user's revoked token or rate limit must not stop everyone else.
                if is_unauthorized(e):
                    # Not a fault in the sync: run_full_sync flagged the account, the
                    # app asks the user to reconnect, and later runs skip it.
                    revoked += 1
                    log.warning("GitHub rejected @%s's token; skipped until they reconnect.", tenant.github_login)
                else:
                    failed += 1
                    log.exception("Sync failed for @%s", tenant.github_login)

    log.info("Sync complete: %d succeeded, %d failed, %d need to reconnect GitHub.", ok, failed, revoked)
    if failed and not ok:
        sys.exit(1)


_indexed = False


def dispatch(remaining_ms: Callable[[], int] = lambda: 10**9) -> dict:
    """Start the syncs that are due (schedule.dispatch).

    Each sync runs in its own worker invocation (sync_runner.start_job), so one large
    account can use its full 15 minutes without holding up anyone else, and an
    account whose sync is already running (someone pressed Sync) is skipped.
    """
    global _indexed
    if not _indexed:  # once per worker instance, not every 5 minutes
        ensure_indexes()
        _indexed = True
    result = schedule.dispatch(remaining_ms=remaining_ms)
    try:
        result["tracked"] = tracked.dispatch()
    except Exception:
        log.exception("Couldn't start the tracked profiles' syncs.")
    try:
        result["developers"] = developers_service.dispatch()
    except Exception:
        log.exception("Couldn't start the refresh of the shared list of developers.")
    try:
        result["accounts_deleted"] = account_deletion.purge_due()
    except Exception:
        log.exception("Couldn't check for accounts to delete.")
    return result
