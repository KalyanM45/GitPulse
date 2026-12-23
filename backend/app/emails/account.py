"""Verification and password reset emails, in GitPulse's design.

Firebase makes the link and still handles the click; only the email is ours. If
Resend can't send one, Firebase is asked to send its own instead.
"""

import logging
import uuid

from ..auth import firebase_admin
from . import sender, templates

log = logging.getLogger(__name__)

_MESSAGES = {
    "VERIFY_EMAIL": {
        "subject": "Verify your email for GitPulse", "heading": "Verify your email",
        "message": "Hi {name},\n\nPress the button to confirm this is your email address. Then go back to GitPulse to "
                   "continue.\n\nIf you didn't sign up, ignore this email.",
        "button": "Verify email", "reason": "this address was used to sign up for GitPulse"},
    "PASSWORD_RESET": {
        "subject": "Reset your GitPulse password", "heading": "Choose a new password",
        "message": "Hi {name},\n\nPress the button to choose a new password.\n\nIf you didn't ask for this, ignore this "
                   "email. Your password stays the same.",
        "button": "Reset password", "reason": "someone asked to reset the password of this account"},
}


def available() -> bool:
    return sender.available() and firebase_admin.available()


def send(kind: str, email: str, name: str = "") -> None:
    """Does nothing when Firebase has no account with this email."""
    link = firebase_admin.email_link(kind, email)
    if link is None:
        return
    m = _MESSAGES[kind]
    subject, html, text = templates.render({**m, "link": link}, name, reason=m["reason"])
    try:
        sender.send([sender.message(email, subject, html, text)], str(uuid.uuid4()))
    except sender.EmailError:
        log.warning("Resend couldn't send a %s email; Firebase sends its own.", kind)
        firebase_admin.email_link(kind, email, firebase_sends=True)
