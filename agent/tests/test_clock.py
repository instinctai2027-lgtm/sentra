import unittest
from datetime import datetime, timedelta, timezone

from study_lockdown.clock import HighWaterClock
from tests.helpers import make_engine


class ClockTests(unittest.TestCase):
    def test_backwards_clock_does_not_gain_time(self):
        _, store, _, _, _, _ = make_engine()
        clock = HighWaterClock(store)
        future = datetime.now(timezone.utc) + timedelta(hours=2)
        store.set("clock.high_water", future.isoformat(timespec="seconds"))
        effective, tamper = clock.observe()
        self.assertTrue(tamper)
        self.assertGreaterEqual(effective + timedelta(seconds=1), future)

    def test_remaining_never_grows_after_rollback(self):
        _, store, _, _, _, _ = make_engine()
        clock = HighWaterClock(store)
        deadline = datetime.now(timezone.utc) + timedelta(minutes=30)
        store.set("clock.high_water", (deadline - timedelta(minutes=5)).isoformat(timespec="seconds"))
        remaining = clock.remaining_seconds(deadline)
        self.assertLessEqual(remaining, 5 * 60 + 1)

    def test_forward_jump_is_logged(self):
        _, store, _, _, _, _ = make_engine()
        clock = HighWaterClock(store)
        store.set("clock.high_water", (datetime.now(timezone.utc) - timedelta(hours=3)).isoformat(timespec="seconds"))
        clock.observe()
        kinds = [event["kind"] for event in store.recent_events()]
        self.assertIn("clock.jump_forward", kinds)
