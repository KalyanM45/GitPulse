"""Custom CloudWatch metrics, written as log lines (Embedded Metric Format).

On Lambda, a JSON line in the EMF shape printed to stdout becomes a CloudWatch
metric: no SDK, no API call, nothing to wait on, and no extra permission. Off Lambda
the same call is just a debug log, so local runs and tests don't print EMF noise.

The metrics carry no dimensions on purpose. A per-user dimension would create a
separately billed metric for every user; the per-user detail is already in the
logs, where CloudWatch Logs Insights can find it.

Metrics (namespace GitPulse), alarmed on in template.yaml:
  SyncSucceeded, SyncFailed, SyncReconnectNeeded   one per user sync
  SyncDurationSeconds                              how long a user sync took
  BillingWebhookFailed                             a payment webhook we couldn't apply
"""

import json
import logging
import time

from .config import IS_LAMBDA

NAMESPACE = "GitPulse"

log = logging.getLogger(__name__)

_UNITS = {"SyncDurationSeconds": "Seconds"}


def emit(**values: float) -> None:
    """emit(SyncSucceeded=1, SyncDurationSeconds=42.5)"""
    if not values:
        return
    if not IS_LAMBDA:
        log.debug("metrics %s", values)
        return
    record = {
        "_aws": {
            "Timestamp": int(time.time() * 1000),
            "CloudWatchMetrics": [
                {
                    "Namespace": NAMESPACE,
                    "Dimensions": [[]],
                    "Metrics": [{"Name": k, "Unit": _UNITS.get(k, "Count")} for k in values],
                }
            ],
        },
        **values,
    }
    # print, not logging: the line must reach the log stream as bare JSON for
    # CloudWatch to read it as metrics.
    print(json.dumps(record), flush=True)
