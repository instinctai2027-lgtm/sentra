"""Command execution seam so every Windows mutation is testable off-Windows."""

from __future__ import annotations

import subprocess


class Runner:
    def run(self, args: list[str], timeout: int = 30) -> tuple[int, str]:
        raise NotImplementedError


class RealRunner(Runner):
    def run(self, args: list[str], timeout: int = 30) -> tuple[int, str]:
        try:
            completed = subprocess.run(args, capture_output=True, text=True, timeout=timeout, check=False)
            return completed.returncode, (completed.stdout or "") + (completed.stderr or "")
        except FileNotFoundError:
            return 127, f"command not found: {args[0]}"
        except subprocess.TimeoutExpired:
            return 124, "timeout"


class RecordingRunner(Runner):
    """Used by the simulation backend and the test suite."""

    def __init__(self) -> None:
        self.calls: list[list[str]] = []
        self.responses: dict[str, tuple[int, str]] = {}

    def run(self, args: list[str], timeout: int = 30) -> tuple[int, str]:
        self.calls.append(list(args))
        key = " ".join(args[:3])
        return self.responses.get(key, (0, ""))
