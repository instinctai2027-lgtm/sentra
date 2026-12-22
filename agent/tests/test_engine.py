import unittest
from datetime import datetime, timedelta, timezone

from study_lockdown.authz import sign
from tests.helpers import make_engine, payload


class EngineTests(unittest.TestCase):
    def test_start_applies_enforcement_and_reports_status(self):
        engine, store, _, runner, dns, _ = make_engine()
        result = engine.start(payload())
        self.assertTrue(dns.running)
        self.assertTrue(any("firewallpolicy" in " ".join(call) for call in runner.calls))
        status = engine.status()
        self.assertTrue(status["enforcing"])
        self.assertEqual(status["mode"], "STUDY_MODE")
        self.assertEqual(result["sessionId"], status["sessionId"])

    def test_second_start_is_refused(self):
        engine, *_ = make_engine()
        engine.start(payload())
        with self.assertRaises(Exception):
            engine.start(payload())

    def test_emergency_exit_restores_everything(self):
        engine, store, _, runner, dns, _ = make_engine()
        engine.start(payload())
        result = engine.emergency("medical", "test")
        self.assertFalse(dns.running)
        self.assertTrue(result["restored"])
        self.assertFalse(engine.status()["enforcing"])
        self.assertEqual(store.get("mode"), "NORMAL_MODE")
        # Our rules are removed with PowerShell now: netsh ignores a wildcard in name=.
        self.assertTrue(any("Remove-NetFirewallRule" in " ".join(call) for call in runner.calls))

    def test_recovery_code_stop(self):
        engine, _, _, _, _, code = make_engine()
        engine.start(payload())
        result = engine.stop_authorized({"recoveryCode": code})
        self.assertEqual(result["reason"], "recovery_code")

    def test_wrong_recovery_code_rejected(self):
        engine, *_ = make_engine()
        engine.start(payload())
        with self.assertRaises(Exception):
            engine.stop_authorized({"recoveryCode": "WRONG-CODE"})

    def test_plain_stop_without_authorization_rejected(self):
        engine, *_ = make_engine()
        engine.start(payload())
        with self.assertRaises(Exception):
            engine.stop_authorized({})

    def test_signed_authorization_stops_session(self):
        engine, _, config, _, _, _ = make_engine()
        engine.start(payload())
        session_id = engine.status()["sessionId"]
        token = {
            "sessionId": session_id,
            "kind": "achievement",
            "nonce": "n-42",
            "expiresAt": (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat(timespec="seconds"),
        }
        token["signature"] = sign(config.signing_key, token)
        result = engine.stop_authorized({"authorization": token})
        self.assertEqual(result["reason"], "authorized:achievement")

    def test_scheduled_end_when_deadline_passed(self):
        engine, store, *_ = make_engine()
        engine.start(payload(minutes=5))
        session = store.active_session()
        store.set_deadline(session.id, datetime.now(timezone.utc) - timedelta(seconds=1))
        tick = engine.tick()
        self.assertEqual(tick.get("ended"), "scheduled")
        self.assertFalse(engine.status()["enforcing"])

    def test_resume_reapplies_after_reboot(self):
        engine, store, config, runner, dns, _ = make_engine()
        engine.start(payload(minutes=30))
        engine._restore_all()
        self.assertFalse(dns.running)
        result = engine.resume()
        self.assertTrue(result["resumed"])
        self.assertTrue(dns.running)

    def test_exam_mode_blocks_everything(self):
        engine, *_ = make_engine()
        engine.start(payload())
        engine.enter_exam()
        self.assertEqual(engine.status()["mode"], "EXAM_MODE")
        self.assertEqual(engine.dns.allowlist.patterns(), [])
        engine.exit_exam()
        self.assertEqual(engine.status()["mode"], "STUDY_MODE")

    def test_unlisted_process_is_killed_system_is_not(self):
        processes = [(100, "notepad.exe", r"C:\Windows\notepad.exe"), (4, "System", ""), (200, "code.exe", r"C:\Code\code.exe")]
        engine, store, *_ = make_engine(processes=lambda: processes)
        engine.start(payload(apps=("code.exe",)))
        killed = engine.appguard.tick()
        self.assertIn("notepad.exe", killed)
        self.assertNotIn("System", killed)
        self.assertNotIn("code.exe", killed)

    def test_status_reports_a_tutor_that_is_not_running(self):
        # The Senna screen learns the tutor's state from the sync status. A tutor that
        # is down is a normal state: the report must say so rather than fail.
        engine, *_ = make_engine()
        status = engine.status()
        self.assertIn("tutor", status)
        self.assertIn("reachable", status["tutor"])
        self.assertFalse(status["tutor"]["reachable"])
        self.assertFalse(status["tutor"]["modelAvailable"])
