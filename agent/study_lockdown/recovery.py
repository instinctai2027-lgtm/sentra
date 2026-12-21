"""Offline recovery code. Generated at install, stored only as a PBKDF2 hash."""

from __future__ import annotations

import hashlib
import hmac
import secrets

ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
ITERATIONS = 200_000


def generate(length: int = 20) -> str:
    raw = "".join(secrets.choice(ALPHABET) for _ in range(length))
    return "-".join(raw[i : i + 5] for i in range(0, length, 5))


def hash_code(code: str, salt: str | None = None) -> tuple[str, str]:
    salt = salt or secrets.token_hex(16)
    cleaned = normalize(code)
    digest = hashlib.pbkdf2_hmac("sha256", cleaned.encode(), bytes.fromhex(salt), ITERATIONS)
    return salt, digest.hex()


def verify_code(code: str, salt: str, expected: str) -> bool:
    if not salt or not expected:
        return False
    _, digest = hash_code(code, salt)
    return hmac.compare_digest(digest, expected)


def normalize(code: str) -> str:
    return "".join(ch for ch in code.upper() if ch.isalnum())
