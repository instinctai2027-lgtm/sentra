"""Deadline maths that survive clock changes and reboots.

The wall clock is only trusted in one direction: time never moves backwards.
Every observation raises a persisted high-water mark, so setting the system
clock back cannot buy extra session time, and a reboot resumes from the same
deadline because the deadline itself is stored as an absolute UTC instant.
"""

from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone

TOLERANCE_SECONDS = 120.0


class HighWaterClock:
    def __init__(self, store):
        self.store = store

    def now(self) -> datetime:
        return datetime.now(timezone.utc)

    def observe(self) -> tuple[datetime, bool]:
        """Returns (effective now, clock_tamper_detected)."""
        current = self.now()
        raw = self.store.get("clock.high_water")
        high_water = datetime.fromisoformat(raw) if raw else current
        tamper = False
        if current < high_water - timedelta(seconds=TOLERANCE_SECONDS):
            tamper = True
            self.store.log(
                "clock.tamper",
                "System clock moved backwards; using the stored high-water mark",
                data={"now": current.isoformat(), "highWater": high_water.isoformat()},
            )
        elif current > high_water + timedelta(seconds=TOLERANCE_SECONDS):
            # A large forward jump is also suspicious: it can only end a session early,
            # but it breaks elapsed-time reporting, so record it.
            self.store.log(
                "clock.jump_forward",
                "System clock jumped forward",
                data={"now": current.isoformat(), "highWater": high_water.isoformat()},
            )
        effective = max(current, high_water)
        self.store.set("clock.high_water", effective.isoformat())
        return effective, tamper

    def elapsed_seconds(self, started_at: datetime) -> int:
        effective, _ = self.observe()
        return max(0, int((effective - started_at).total_seconds()))

    def remaining_seconds(self, deadline_at: datetime) -> int:
        effective, _ = self.observe()
        return int((deadline_at - effective).total_seconds())


def monotonic_uptime() -> float:
    """Seconds since boot where available; used only for diagnostics."""
    return time.monotonic()
