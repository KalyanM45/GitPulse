"""The call to Resend. Up to 100 emails go in one request."""

import logging

import requests

from .. import config

log = logging.getLogger(__name__)

MAX_PER_SEND = 100


class EmailError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def available() -> bool:
    # The messages invite replies, so there has to be somewhere for them to go.
    return bool(config.RESEND_API_KEY and config.EMAIL_FROM and config.EMAIL_REPLY_TO)


def message(to: str, subject: str, html: str, text: str, headers: dict | None = None) -> dict:
    m = {"from": f"GitPulse <{config.EMAIL_FROM}>", "to": [to], "reply_to": config.EMAIL_REPLY_TO,
         "subject": subject, "html": html, "text": text}
    if headers:
        m["headers"] = headers
    return m


def send(messages: list[dict], key: str) -> list[str]:
    """Send them all; returns Resend's id for each, in order. `key` names this send:
    repeating it within a day (after a timeout, say) doesn't send twice."""
    if not available():
        raise EmailError(503, "email_unavailable", "Sending isn't set up yet: add the Resend key, the sender address and the reply address.")
    try:
        r = requests.post("https://api.resend.com/emails/batch", json=messages, timeout=15, headers={
            "Authorization": f"Bearer {config.RESEND_API_KEY}", "Idempotency-Key": key, "User-Agent": "gitpulse/1.0"})
    except requests.RequestException:
        raise EmailError(502, "email_no_answer", "Resend didn't answer. Press Send again: nobody gets it twice.")
    body = r.json() if "json" in r.headers.get("content-type", "") else {}
    if r.status_code == 200:
        return [d.get("id", "") for d in body.get("data", [])]
    reason = str(body.get("message") or "")[:200]
    log.error("Resend refused a send: %s %s", r.status_code, reason)
    if r.status_code == 429:
        raise EmailError(429, "email_limit", reason or "Resend's sending limit is reached. Try again later.")
    raise EmailError(502, "email_refused", f"Resend refused it: {reason or r.status_code}")
