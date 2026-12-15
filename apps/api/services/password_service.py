"""apps/api/services/password_service.py
Password hashing and verification with PBKDF2-HMAC-SHA256, using only the Python standard library.
Imports nothing from the application, so database.py can use it without an import cycle.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
from typing import Optional

PBKDF2_ALGORITHM = "pbkdf2_sha256"
PBKDF2_ITERATIONS = 600_000
PBKDF2_MAX_ITERATIONS = 10_000_000
SALT_BYTES = 16
HASH_BYTES = 32

# Encoded hash of a discarded random value (nobody knows a matching password). Login verifies
# against it when the account is unknown or has no password, so a failed attempt costs the same
# PBKDF2 work either way. Keep its iteration count equal to PBKDF2_ITERATIONS.
DUMMY_PASSWORD_HASH = (
    "pbkdf2_sha256$600000$Pdf4tbH7x57uXCffY2q4Mw==$4VwqaGP5tEQzCLZmUcbB5EDdqVy/iwMRafjB+5T3vEo="
)


def _derive(password: str, salt: bytes, iterations: int) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)


def hash_password(password: str) -> str:
    """Hash a password with a fresh random salt.
    Returns ``pbkdf2_sha256$<iterations>$<salt_b64>$<hash_b64>``.
    """
    iterations = PBKDF2_ITERATIONS
    salt = secrets.token_bytes(SALT_BYTES)
    digest = _derive(password, salt, iterations)
    return "$".join((
        PBKDF2_ALGORITHM,
        str(iterations),
        base64.b64encode(salt).decode("ascii"),
        base64.b64encode(digest).decode("ascii"),
    ))


def verify_password(password: str, encoded: Optional[str]) -> bool:
    """Check a password against an encoded hash in constant time.
    The iteration count is read from the encoded string, not from PBKDF2_ITERATIONS.
    Returns False for None or malformed input and never raises.
    """
    if not isinstance(password, str) or not isinstance(encoded, str):
        return False
    try:
        algorithm, iterations_text, salt_b64, hash_b64 = encoded.split("$")
        if algorithm != PBKDF2_ALGORITHM:
            return False
        iterations = int(iterations_text)
        if not 1 <= iterations <= PBKDF2_MAX_ITERATIONS:
            return False
        salt = base64.b64decode(salt_b64.encode("ascii"), validate=True)
        expected = base64.b64decode(hash_b64.encode("ascii"), validate=True)
        if not salt or len(expected) != HASH_BYTES:
            return False
        actual = _derive(password, salt, iterations)
    except ValueError:
        # Wrong field count, non-numeric iterations, invalid Base64, or an unencodable string.
        return False
    return hmac.compare_digest(actual, expected)
