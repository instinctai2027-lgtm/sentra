"""A session has to end by itself, and the tool must never close itself.

The desktop service used to answer requests but never advance the engine: a session with
nobody watching ran forever. The heartbeat fixes that. The other half is the app guard,
which closes every program that is not allowed — and must never touch Sentra's own
processes, or a study session would uninstall itself.
"""

from __future__ import annotations

import sys
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from study_lockdown.backends.apps import AppGuard
from study_lockdown.localapi import LocalService


class _StubEngine:
    def __init__(self):
        self.calls = 0
        self._lock = threading.Lock()

    def tick(self):
        with self._lock:
            self.calls += 1
        return {"active": True}


class _StubStore:
    def log(self, *args, **kwargs):
        return None


class _StubRunner:
    def __init__(self):
        self.commands = []

    def run(self, command):
        self.commands.append(command)
        return 0, ""


def _bare_service():
    service = LocalService.__new__(LocalService)
    service.engine = _StubEngine()
    service.store = _StubStore()
    return service


class HeartbeatTests(unittest.TestCase):
    def test_the_engine_is_ticked_without_any_request(self):
        service = _bare_service()
        service._start_heartbeat(interval=0.02)
        time.sleep(0.2)
        self.assertGreaterEqual(service.engine.calls, 2)

    def test_a_failing_tick_does_not_stop_the_beat(self):
        class _Exploding(_StubEngine):
            def __init__(self):
                super().__init__()
                self.attempts = 0

            def tick(self):
                self.attempts += 1
                raise RuntimeError("clock jumped")

        engine = _Exploding()
        service = _bare_service()
        service.engine = engine
        service._start_heartbeat(interval=0.02)
        time.sleep(0.15)
        # It keeps trying after the failure instead of dying on the first one.
        self.assertGreaterEqual(engine.attempts, 2)


class SelfPreservationTests(unittest.TestCase):
    def test_the_window_and_the_service_are_never_closed(self):
        runner = _StubRunner()
        processes = [
            (11, "chrome.exe", r"C:\Program Files\Google\chrome.exe"),
            (22, "Sentra.exe", r"C:\Program Files\Sentra\Sentra.exe"),
            (33, "sentra-service.exe", r"C:\Program Files\Sentra\sentra-service.exe"),
        ]
        guard = AppGuard(runner, processes=lambda: processes)
        guard.set_allowlist([])
        killed = guard.tick()
        self.assertNotIn("Sentra.exe", killed)
        self.assertNotIn("sentra-service.exe", killed)
        self.assertIn("chrome.exe", killed)


if __name__ == "__main__":
    unittest.main()
