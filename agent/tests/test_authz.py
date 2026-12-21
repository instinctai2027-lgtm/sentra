import unittest
from datetime import datetime, timedelta, timezone

from study_lockdown.authz import AuthorizationError, sign, verify
from tests.helpers import make_engine

KEY = "test-signing-key"


def token(kind="achievement", minutes=5, nonce="n-1", session="s-1", key=KEY):
    payload = {
        "sessionId": session,
        "kind": kind,
        "nonce": nonce,
        "expiresAt": (datetime.now(timezone.utc) + timedelta(minutes=minutes)).isoformat(timespec="seconds"),
    }
    payload["signature"] = sign(key, payload)
    return payload


class AuthorizationTests(unittest.TestCase):
    def test_valid_token_passes_and_is_single_use(self):
        _, store, _, _, _, _ = make_engine()
        verify(KEY, token(), store)
        with self.assertRaises(AuthorizationError):
            verify(KEY, token(), store)

    def test_forged_signature_rejected(self):
        _, store, _, _, _, _ = make_engine()
        bad = token()
        bad["signature"] = "0" * 64
        with self.assertRaises(AuthorizationError):
            verify(KEY, bad, store)

    def test_expired_rejected(self):
        _, store, _, _, _, _ = make_engine()
        expired = token(minutes=-1)
        with self.assertRaises(AuthorizationError):
            verify(KEY, expired, store)

    def test_tampered_payload_rejected(self):
        _, store, _, _, _, _ = make_engine()
        tampered = token()
        tampered["sessionId"] = "another-session"
        with self.assertRaises(AuthorizationError):
            verify(KEY, tampered, store)

    def test_unknown_kind_rejected(self):
        _, store, _, _, _, _ = make_engine()
        with self.assertRaises(AuthorizationError):
            verify(KEY, token(kind="free_time"), store)
