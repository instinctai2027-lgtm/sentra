"""Verification of exit authorisations issued by the dashboard.

The agent never trusts a frontend flag: it checks an HMAC over the canonical
payload with the per-device signing key it received at pairing time, plus
expiry and single-use nonce.
"""

from __future__ import annotations

import hashlib
import hmac
import json
from datetime import datetime, timedelta, timezone

KINDS = ("achievement", "emergency", "scheduled", "tutor")


def canonical(payload: dict) -> str:
    return json.dumps(
        [payload.get("sessionId"), payload.get("kind"), payload.get("nonce"), payload.get("expiresAt")],
        separators=(",", ":"),
    )


def sign(signing_key: str, payload: dict) -> str:
    return hmac.new(signing_key.encode(), canonical(payload).encode(), hashlib.sha256).hexdigest()


class AuthorizationError(Exception):
    pass


def verify(signing_key: str, payload: dict, store=None, now: datetime | None = None) -> dict:
    if not signing_key:
        raise AuthorizationError("agent has no signing key")
    for field in ("sessionId", "kind", "nonce", "expiresAt", "signature"):
        if not payload.get(field):
            raise AuthorizationError(f"missing {field}")
    if payload["kind"] not in KINDS:
        raise AuthorizationError("unknown authorization kind")

    expected = sign(signing_key, payload)
    if not hmac.compare_digest(expected, str(payload["signature"])):
        raise AuthorizationError("bad signature")

    now = now or datetime.now(timezone.utc)
    try:
        expires_at = datetime.fromisoformat(str(payload["expiresAt"]))
    except ValueError as error:
        raise AuthorizationError("bad expiry") from error
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    if expires_at < now:
        raise AuthorizationError("authorization expired")
    if expires_at > now + timedelta(minutes=30):
        raise AuthorizationError("authorization expiry too far in the future")

    if store is not None:
        if not store.consume_nonce(payload["nonce"]):
            raise AuthorizationError("authorization already used")
    return payload
