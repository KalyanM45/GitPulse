"""
Scheduled syncs, without the web server.

On AWS Lambda the sync worker (lambda_handler.worker) runs these on EventBridge
schedules (template.yaml):

    dispatch()               every 5 minutes: start the background syncs that are
                             due, each account at its own time in its plan's cycle
                             (schedule.py: Pro Max every 12h, Pro every 24h, Free
                             every 48h), highest plan first
    sync_followers_for_pro() hourly: followers only, for accounts with a paid user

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

from . import metrics, schedule
from .billing import plans
from .github_account import iter_accounts, iter_tenants, mark_token_revoked
from .indexes import ensure_indexes
from .services import sync_log, sync_runner
from .services.follower_service import sync_followers
from .services.sync_runner import is_unauthorized, run_full_sync
from .services.sync_state import mark_synced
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


def dispatch() -> dict:
    """Start the syncs that are due (schedule.dispatch).

    Each sync runs in its own worker invocation (sync_runner.start_job), so one large
    account can use its full 15 minutes without holding up anyone else, and an
    account whose sync is already running (someone pressed Sync) is skipped.
    """
    global _indexed
    if not _indexed:  # once per worker instance, not every 5 minutes
        ensure_indexes()
        _indexed = True
    return schedule.dispatch()


def sync_followers_for_pro(remaining_ms: Callable[[], int] = lambda: 10**9) -> dict:
    """Followers only (a minute or so per account), for accounts with a Pro user,
    until time runs low."""
    done = failed = 0
    for users, tenants in iter_accounts():
        if not any(plans.limits(plans.plan_of(u))["hourly_followers"] for u in users):
            continue
        tenant = tenants[0]
        if remaining_ms() < 90_000:
            log.warning("Follower sync stopped early: out of time with %d done.", done)
            break
        run_id = sync_log.start(tenant.user_id, "scheduled", kind="followers")
        with use(tenant):
            try:
                sync_followers()
                mark_synced()
                sync_log.finish(run_id, failed=False)
                done += 1
            except Exception as e:
                if is_unauthorized(e) and mark_token_revoked(tenant, e):
                    metrics.emit(SyncReconnectNeeded=1)
                    sync_log.finish(run_id, failed=True, code="github_reconnect_required",
                                    error="GitHub access was revoked. Reconnect your GitHub account.")
                else:
                    failed += 1
                    metrics.emit(SyncFailed=1)
                    sync_log.finish(run_id, failed=True, error="The follower check failed. It runs again within the hour.")
                    log.exception("Follower sync failed for @%s.", tenant.github_login)
    log.info("Follower sync: %d accounts done, %d failed.", done, failed)
    return {"done": done, "failed": failed}


if __name__ == "__main__":
    main()
