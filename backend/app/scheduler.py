"""In-process periodic followers & following check, for a long-running local server.

Followers and following only, together; full syncs come from `python -m app.cron`. On AWS Lambda this is
never started: EventBridge schedules run the sync worker instead (app/cron.py).
"""

import logging

from apscheduler.schedulers.background import BackgroundScheduler

from .config import SYNC_INTERVAL_MINUTES
from .github_account import iter_tenants, mark_token_revoked
from .services.sync_runner import is_unauthorized, run_audience_check
from .tenant import use

log = logging.getLogger(__name__)

_scheduler = BackgroundScheduler()


def _run_follower_sync():
    """Wrapped so a failure is logged rather than swallowed by APScheduler, and so
    the sync marker only moves when the sync actually succeeded."""
    for tenant in iter_tenants():
        with use(tenant):
            try:
                result = run_audience_check()
                log.info("Scheduled followers & following check for @%s: %s", tenant.github_login, result)
            except Exception as e:
                if is_unauthorized(e) and mark_token_revoked(tenant, e):
                    pass  # logged there; the user is asked to reconnect
                else:
                    log.exception("Scheduled followers & following check failed for @%s.", tenant.github_login)


def start_scheduler():
    _scheduler.add_job(
        _run_follower_sync, "interval", minutes=SYNC_INTERVAL_MINUTES, id="follower_sync"
    )
    _scheduler.start()


def stop_scheduler():
    if _scheduler.running:
        _scheduler.shutdown()
