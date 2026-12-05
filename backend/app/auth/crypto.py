"""Encryption for secrets stored in MongoDB (users' GitHub tokens).

A GitHub token with the `repo` scope can read a user's private code, so it is never
stored in plain text: a database leak alone must not hand out access to anyone's
GitHub. Fernet = AES-128-CBC + HMAC-SHA256, authenticated, from `cryptography`.
"""

import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken, MultiFernet

from ..config import TOKEN_ENCRYPTION_KEY, TOKEN_ENCRYPTION_KEYS_OLD


def _key(secret: str) -> Fernet:
    # Any string works as the configured secret; it is stretched to a Fernet key
    # here so a platform's random "generate a value" secret can be used directly.
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(secret.encode()).digest()))


# Encrypts with the current key; decrypts with it or any old one (key rotation).
_fernet = (
    MultiFernet([_key(TOKEN_ENCRYPTION_KEY)] + [_key(k) for k in TOKEN_ENCRYPTION_KEYS_OLD])
    if TOKEN_ENCRYPTION_KEY
    else None
)


class EncryptionUnavailable(RuntimeError):
    pass


def encrypt(plaintext: str) -> str:
    if _fernet is None:
        raise EncryptionUnavailable("TOKEN_ENCRYPTION_KEY is not set.")
    return _fernet.encrypt(plaintext.encode()).decode()


def decrypt(ciphertext: str) -> str | None:
    """None if the key is missing/changed or the value was tampered with."""
    if _fernet is None:
        return None
    try:
        return _fernet.decrypt(ciphertext.encode()).decode()
    except InvalidToken:
        return None


def needs_rotation(ciphertext: str) -> bool:
    """True when a value decrypts only under an old key, so it should be stored again."""
    if _fernet is None or not TOKEN_ENCRYPTION_KEYS_OLD:
        return False
    try:
        _fernet._fernets[0].decrypt(ciphertext.encode())
        return False
    except InvalidToken:
        return decrypt(ciphertext) is not None
