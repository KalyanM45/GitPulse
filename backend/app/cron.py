"""
Scheduled syncs, without the web server.

On AWS Lambda the sync worker (lambda_handler.worker) runs these on EventBridge
schedules (template.yaml):

    dispatch()               every 2h on the hour UTC: start a background sync for
                             each GitHub account that is due one (billing/plans.py:
                             Pro Max every 2h, Pro at 00:00 and 12:00 UTC, Free at
                             00:00 UTC on even dates), after stopping jobs that made
                             no progress for 10 min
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

from . import metrics
from .billing import plans
from .github_account import iter_accounts, iter_tenants, mark_token_revoked
from .indexes import ensure_indexes
from .services import sync_runner
from .services.follower_service import sync_followers
from .services.sync_runner import is_unauthorized, reap_stalled_jobs, run_full_sync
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


def dispatch() -> dict:
    """Start a background sync for every user who is due one.

    Each sync runs in its own worker invocation (sync_runner.start_job), so one large
    account can use its full 15 minutes without holding up anyone else, and a user
    whose sync is already running (they pressed Sync) is skipped.
    """
    ensure_indexes()
    reap_stalled_jobs()  # stuck jobs show as failed, and their accounts can start again
    started = skipped = running = 0
    for users, tenants in iter_accounts():
        if not any(plans.is_due(u) for u in users):
            skipped += 1
        elif sync_runner.start_job(tenants[0]):
            started += 1
        else:
            running += 1
    log.info("Dispatch: %d syncs started, %d not due yet, %d already running.", started, skipped, running)
    return {"started": started, "not_due": skipped, "already_running": running}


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
        with use(tenant):
            try:
                sync_followers()
                mark_synced()
                done += 1
            except Exception as e:
                if is_unauthorized(e) and mark_token_revoked(tenant, e):
                    metrics.emit(SyncReconnectNeeded=1)
                else:
                    failed += 1
                    metrics.emit(SyncFailed=1)
                    log.exception("Follower sync failed for @%s.", tenant.github_login)
    log.info("Follower sync: %d accounts done, %d failed.", done, failed)
    return {"done": done, "failed": failed}


if __name__ == "__main__":
    main()
