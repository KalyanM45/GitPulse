"""Firebase Admin actions: an admin setting a member's password.

Needs a Firebase service account key (Firebase console → Project settings →
Service accounts → Generate new private key). Locally, put the JSON in
FIREBASE_ADMIN_KEY; on Lambda it lives in SSM Parameter Store as a SecureString
named by FIREBASE_ADMIN_KEY_PARAM (it's too big for Lambda's environment). With
neither, admins can still send password reset emails, just not set a password.

Firebase only ever stores a one-way hash of a password, so nobody can read one.
"""

import json
import logging
import threading
import time
from datetime import datetime, timezone

import jwt
import requests

from .. import config

log = logging.getLogger(__name__)

_TOKEN_URL = "https://oauth2.googleapis.com/token"
_SCOPES = "https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/cloud-platform"

_lock = threading.Lock()
_key: dict | None = None
_key_checked_at = 0.0  # when _key was last looked up; 0 = never
# A missing key is looked for again after this long, so one added later is
# picked up without a redeploy.
_RECHECK_MISSING = 300
_token: tuple[str, float] | None = None  # (access token, expiry)


class AdminError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _load_key() -> dict | None:
    global _key, _key_checked_at
    with _lock:
        if _key_checked_at and (_key is not None or time.time() - _key_checked_at < _RECHECK_MISSING):
            return _key
        raw = config.FIREBASE_ADMIN_KEY
        if not raw and config.FIREBASE_ADMIN_KEY_PARAM:
            try:
                import boto3  # in the Lambda runtime; not needed locally

                raw = boto3.client("ssm").get_parameter(
                    Name=config.FIREBASE_ADMIN_KEY_PARAM, WithDecryption=True)["Parameter"]["Value"]
            except Exception as e:  # noqa: BLE001
                if type(e).__name__ != "ParameterNotFound":
                    log.warning("Couldn't read the Firebase admin key from SSM: %s", e)
                    return None  # try again next time
        try:
            _key = json.loads(raw) if raw else None
        except ValueError:
            log.error("The Firebase admin key isn't valid JSON.")
            _key = None
        _key_checked_at = time.time()
        return _key


def available() -> bool:
    return _load_key() is not None


def _access_token(key: dict) -> str:
    global _token
    if _token and _token[1] > time.time() + 60:
        return _token[0]
    now = int(time.time())
    assertion = jwt.encode(
        {"iss": key["client_email"], "scope": _SCOPES, "aud": _TOKEN_URL, "iat": now, "exp": now + 3600},
        key["private_key"], algorithm="RS256")
    r = requests.post(_TOKEN_URL, data={"grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
                                        "assertion": assertion}, timeout=10)
    if r.status_code != 200:
        log.error("Firebase admin sign-in failed: %s %s", r.status_code, r.text[:200])
        raise AdminError(502, "firebase_admin_failed", "Couldn't reach Firebase. Try again.")
    body = r.json()
    _token = (body["access_token"], now + int(body.get("expires_in", 3600)))
    return _token[0]


def set_password(firebase_uid: str, password: str) -> None:
    """Replace a user's password. Firebase signs them out on their other devices."""
    key = _load_key()
    if key is None:
        raise AdminError(503, "password_admin_unavailable",
                         "Setting passwords isn't switched on. Send a reset email instead.")
    project = config.FIREBASE_PROJECT_ID or key.get("project_id")
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/projects/{project}/accounts:update",
        json={"localId": firebase_uid, "password": password},
        headers={"Authorization": f"Bearer {_access_token(key)}"}, timeout=10)
    if r.status_code == 200:
        return
    reason = ((r.json() if r.headers.get("content-type", "").startswith("application/json") else {})
              .get("error", {}).get("message", ""))
    if reason.startswith("WEAK_PASSWORD") or reason.startswith("PASSWORD_DOES_NOT_MEET_REQUIREMENTS"):
        raise AdminError(400, "weak_password",
                         "That password doesn't meet the password rules. Try a longer one with mixed characters.")
    if reason.startswith("USER_NOT_FOUND"):
        raise AdminError(404, "not_a_member", "That account no longer exists in Firebase.")
    log.error("Firebase password update failed: %s %s", r.status_code, reason or r.text[:200])
    raise AdminError(502, "firebase_admin_failed", "Firebase didn't accept the change. Try again.")


def check_password(email: str, password: str) -> bool:
    """Whether this email and password sign in to Firebase. Used to let people sign
    in with their GitHub username: the email is only looked up, never revealed,
    and only handed back once the password matched."""
    key = _load_key()
    if key is None:
        raise AdminError(503, "password_signin_unavailable",
                         "Signing in with a username isn't available right now. Use your email instead.")
    project = config.FIREBASE_PROJECT_ID or key.get("project_id")
    try:
        r = requests.post(
            "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword",
            json={"email": email, "password": password, "returnSecureToken": False},
            headers={"Authorization": f"Bearer {_access_token(key)}", "x-goog-user-project": project},
            timeout=10)
    except requests.RequestException:
        raise AdminError(502, "firebase_admin_failed", "Couldn't reach Firebase. Try again.")
    if r.status_code == 200:
        return True
    reason = ((r.json() if r.headers.get("content-type", "").startswith("application/json") else {})
              .get("error", {}).get("message", ""))
    if r.status_code == 400 and reason.split(" ")[0] in {
            "INVALID_LOGIN_CREDENTIALS", "INVALID_PASSWORD", "EMAIL_NOT_FOUND", "USER_DISABLED",
            "MISSING_PASSWORD"}:
        return False
    if reason.startswith("TOO_MANY_ATTEMPTS"):
        raise AdminError(429, "too_many_attempts", "Too many attempts. Wait a few minutes and try again.")
    log.error("Firebase password check failed: %s %s", r.status_code, reason or r.text[:200])
    raise AdminError(502, "firebase_admin_failed", "Couldn't check that sign-in. Try again.")


def mark_email_verified(firebase_uid: str, email: str, set_email: bool = False) -> None:
    """Mark an account's email as verified, after GitHub vouched for it (a GitHub
    sign-in: GitHub has verified the address, Firebase doesn't take its word).
    `set_email`: the account has no email yet (private on GitHub), so store it."""
    key = _load_key()
    if key is None:
        raise AdminError(503, "github_signin_unavailable",
                         "Signing in with GitHub isn't available right now. Please try again later.")
    project = config.FIREBASE_PROJECT_ID or key.get("project_id")
    body = {"localId": firebase_uid, "emailVerified": True, **({"email": email} if set_email else {})}
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/projects/{project}/accounts:update",
        json=body, headers={"Authorization": f"Bearer {_access_token(key)}"}, timeout=10)
    if r.status_code == 200:
        return
    reason = ((r.json() if r.headers.get("content-type", "").startswith("application/json") else {})
              .get("error", {}).get("message", ""))
    if reason.startswith("EMAIL_EXISTS"):
        raise AdminError(409, "email_in_use",
                         f"{email} already has a GitPulse account. Sign in with its password, then connect GitHub.")
    log.error("Firebase email verification failed: %s %s", r.status_code, reason or r.text[:200])
    raise AdminError(502, "firebase_admin_failed", "Couldn't finish signing in. Please try again.")


def list_accounts() -> list[dict]:
    """Every Firebase account with an email; none without the admin key."""
    key = _load_key()
    if key is None:
        return []
    project = config.FIREBASE_PROJECT_ID or key.get("project_id")
    out, page = [], ""
    while True:
        try:
            r = requests.get(f"https://identitytoolkit.googleapis.com/v1/projects/{project}/accounts:batchGet",
                             params={"maxResults": 1000, **({"nextPageToken": page} if page else {})},
                             headers={"Authorization": f"Bearer {_access_token(key)}"}, timeout=10)
        except requests.RequestException:
            raise AdminError(502, "firebase_admin_failed", "Couldn't reach Firebase. Try again.")
        if r.status_code != 200:
            raise AdminError(502, "firebase_admin_failed", f"Firebase answered {r.status_code}.")
        body = r.json()
        out += [{"uid": u["localId"], "email": u["email"].lower(), "name": u.get("displayName") or "",
                 "verified": bool(u.get("emailVerified")),
                 "created_at": datetime.fromtimestamp(int(u.get("createdAt") or 0) / 1000, timezone.utc)}
                for u in body.get("users") or [] if u.get("email") and not u.get("disabled")]
        page = body.get("nextPageToken") or ""
        if not page:
            return out


def email_link(kind: str, email: str, firebase_sends: bool = False) -> str | None:
    """The link for a VERIFY_EMAIL or PASSWORD_RESET email, to send ourselves; with
    `firebase_sends`, Firebase emails it instead. None when there's no such account."""
    key = _load_key()
    if key is None:
        raise AdminError(503, "email_unavailable", "The Firebase admin key isn't set.")
    project = config.FIREBASE_PROJECT_ID or key.get("project_id")
    try:
        r = requests.post(
            f"https://identitytoolkit.googleapis.com/v1/projects/{project}/accounts:sendOobCode",
            json={"requestType": kind, "email": email, **({} if firebase_sends else {"returnOobLink": True})},
            headers={"Authorization": f"Bearer {_access_token(key)}"}, timeout=10)
    except requests.RequestException:
        raise AdminError(502, "firebase_admin_failed", "Couldn't reach Firebase. Try again.")
    if r.status_code == 200:
        return r.json().get("oobLink", "")
    if "EMAIL_NOT_FOUND" in r.text or "USER_NOT_FOUND" in r.text:
        return None
    log.error("Firebase didn't make a %s link: %s %s", kind, r.status_code, r.text[:200])
    raise AdminError(502, "firebase_admin_failed", "Couldn't send the email. Try again.")


def delete_user(firebase_uid: str) -> None:
    """Delete an account's sign-in. Fine if it's already gone."""
    key = _load_key()
    if key is None:
        raise AdminError(503, "firebase_admin_unavailable", "The Firebase admin key isn't set.")
    project = config.FIREBASE_PROJECT_ID or key.get("project_id")
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/projects/{project}/accounts:delete",
        json={"localId": firebase_uid}, headers={"Authorization": f"Bearer {_access_token(key)}"}, timeout=10)
    if r.status_code == 200 or "USER_NOT_FOUND" in r.text:
        return
    log.error("Firebase account deletion failed: %s %s", r.status_code, r.text[:200])
    raise AdminError(502, "firebase_admin_failed", "Firebase didn't delete the account.")


def revoke_refresh_tokens(firebase_uid: str) -> bool:
    """Make Firebase refuse to refresh any of this user's existing sign-ins, so
    signed-out devices can't even get a new token. Best effort: without the
    admin key the app's own session check (sessions.py) still refuses them."""
    key = _load_key()
    if key is None:
        return False
    project = config.FIREBASE_PROJECT_ID or key.get("project_id")
    try:
        r = requests.post(
            f"https://identitytoolkit.googleapis.com/v1/projects/{project}/accounts:update",
            json={"localId": firebase_uid, "validSince": str(int(time.time()))},
            headers={"Authorization": f"Bearer {_access_token(key)}"}, timeout=10)
    except (requests.RequestException, AdminError) as e:
        log.warning("Couldn't revoke Firebase sign-ins: %s", e)
        return False
    if r.status_code != 200:
        log.warning("Firebase refused to revoke sign-ins: %s %s", r.status_code, r.text[:200])
    return r.status_code == 200
