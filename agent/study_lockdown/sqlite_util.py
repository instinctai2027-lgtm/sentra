"""One way to open every SQLite database in Sentra.

Two copies of the app can meet on one laptop: the old install still running while the
new one starts, or a second window opening the same data folder. With sqlite3's defaults
a writer that finds the database locked raises ``sqlite3.OperationalError: database is
locked`` after five seconds, and in the service that exception came out of startup and
killed the process.

Two settings make that impossible to hit in practice:

* ``busy_timeout`` makes a blocked writer wait instead of raising.
* WAL lets a reader work while a writer is committing, instead of blocking each other.

Both are applied here, once, so no caller has to remember them.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

# Long enough for a curriculum import on a slow laptop, short enough that a genuinely
# stuck database still surfaces as an error rather than a hang.
DEFAULT_TIMEOUT_SECONDS = 30.0


def connect(path: Path | str, *, timeout: float = DEFAULT_TIMEOUT_SECONDS,
            check_same_thread: bool = False) -> sqlite3.Connection:
    """Opens a database with a wait-and-retry timeout and write-ahead logging."""
    conn = sqlite3.connect(str(path), timeout=timeout, check_same_thread=check_same_thread)
    conn.row_factory = sqlite3.Row
    # The pragma is per connection; sqlite3's timeout argument covers the C API's busy
    # handler, and this makes the same wait explicit for every statement.
    conn.execute(f"PRAGMA busy_timeout = {int(timeout * 1000)}")
    try:
        # Persistent in the file: once set, later connections keep it. A read-only or
        # foreign-owned file refuses this, which is not a reason to fail.
        conn.execute("PRAGMA journal_mode = WAL")
    except sqlite3.DatabaseError:
        pass
    try:
        conn.execute("PRAGMA synchronous = NORMAL")
    except sqlite3.DatabaseError:
        pass
    return conn
