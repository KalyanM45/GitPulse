"""AWS Lambda entry points (see template.yaml).

    app.lambda_handler.api      the FastAPI app, behind a Lambda Function URL
    app.lambda_handler.worker   syncs: one user's background job, or a scheduled run

The worker takes one of these events:

    {"task": "sync_user", "user_id": "<id>"}   sent by the API (sync_runner.start_job);
                                               user_id is the GitHub account's data id
    {"task": "pulse_generate", "user_id": "<id>", "year": 2026}
                                               Year in Pulse's Generate button
                                               (sync_runner.start_pulse)
    {"task": "developers"}                     the weekly refresh of the shared list
                                               behind ranks (developers_service)
    {"task": "sync_all"}                       EventBridge, every 5 minutes: start the
                                               full syncs that are due, then run the
                                               due followers & following checks
                                               (schedule.py)
"""

import logging

from mangum import Mangum

from . import cron
from .database import connect
from .main import app
from .services import developers_service, sync_runner
from .billing.service import to_object_id

# The Lambda runtime sets up the root logger (JSON lines into CloudWatch Logs, at
# the level chosen in template.yaml); only our own loggers' level is set here.
logging.getLogger("app").setLevel(logging.INFO)
log = logging.getLogger(__name__)

# Mangum would run the app's lifespan around *every* invocation, and its shutdown
# closes the MongoDB pool, so each request would reconnect (~0.5–1 s). Instead the
# pool is opened once here, during the instance's init phase, and reused by every
# request the instance serves.
connect()
api = Mangum(app, lifespan="off")


def worker(event: dict, context) -> dict:
    task = (event or {}).get("task")
    connect()

    if task == "sync_user":
        user_id = to_object_id(event.get("user_id"))
        if user_id is None:
            log.error("sync_user event without a valid user_id: %s", event)
            return {"ok": False}
        sync_runner.run_job(user_id, to_object_id(event.get("token_owner")))
        return {"ok": True}

    if task == "pulse_generate":
        user_id = to_object_id(event.get("user_id"))
        if user_id is None or not isinstance(event.get("year"), int):
            log.error("pulse_generate event without a valid user_id or year: %s", event)
            return {"ok": False}
        sync_runner.run_pulse(user_id, event["year"], to_object_id(event.get("token_owner")))
        return {"ok": True}

    if task == "developers":
        return developers_service.run(lambda: context.get_remaining_time_in_millis() / 1000)

    if task == "sync_all":
        return cron.dispatch(context.get_remaining_time_in_millis)

    log.error("Unknown worker task: %s", event)
    return {"ok": False}
