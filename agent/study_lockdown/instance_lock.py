"""A lock that makes sure one data folder has one running service.

The port was never a guard: a second copy of the app, or the old install still alive,
opens the same SQLite files before it ever tries to bind. Two writers on one database is
what produced "database is locked" on the laptop, so the lock has to be taken before the
database is opened, and it has to be released by the operating system when the process
dies (no stale lock to clean up by hand).

Windows uses msvcrt.locking, everything else flock. Both are advisory per process and
both drop the lock when the handle closes, including on a crash.
"""

from __future__ import annotations

import os
from pathlib import Path

try:  # Windows
    import msvcrt
except ImportError:  # pragma: no cover - POSIX
    msvcrt = None  # type: ignore[assignment]

try:  # POSIX
    import fcntl
except ImportError:  # pragma: no cover - Windows
    fcntl = None  # type: ignore[assignment]


class InstanceLock:
    """Exclusive, non-blocking lock on a file inside the data folder."""

    def __init__(self, path: Path | str):
        self.path = Path(path)
        self._handle = None

    def acquire(self) -> bool:
        """True when this process now owns the folder; False when another one does."""
        self.path.parent.mkdir(parents=True, exist_ok=True)
        handle = open(self.path, "a+b")
        try:
            if msvcrt is not None:
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            elif fcntl is not None:
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            handle.close()
            return False
        # Who holds it, for a human reading the folder later.
        try:
            handle.seek(0)
            handle.truncate()
            handle.write(f"{os.getpid()}\n".encode())
            handle.flush()
        except OSError:
            pass
        self._handle = handle
        return True

    def release(self) -> None:
        if self._handle is None:
            return
        try:
            if msvcrt is not None:
                self._handle.seek(0)
                msvcrt.locking(self._handle.fileno(), msvcrt.LK_UNLCK, 1)
            elif fcntl is not None:
                fcntl.flock(self._handle.fileno(), fcntl.LOCK_UN)
        except OSError:
            pass
        try:
            self._handle.close()
        finally:
            self._handle = None
