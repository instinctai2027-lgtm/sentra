"""Durable local state. The agent, not the dashboard, is the source of truth."""

from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config import data_dir

SCHEMA = """
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  planned_minutes INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  deadline_at TEXT NOT NULL,
  status TEXT NOT NULL,
  ended_at TEXT,
  ended_reason TEXT,
  enforced_seconds INTEGER NOT NULL DEFAULT 0,
  stats TEXT
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  session_id TEXT,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  data TEXT
);
CREATE TABLE IF NOT EXISTS authorizations (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  kind TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  nonce TEXT NOT NULL UNIQUE,
  signature TEXT NOT NULL,
  consumed_at TEXT
);
CREATE INDEX IF NOT EXISTS events_ts ON events (ts DESC);
CREATE TABLE IF NOT EXISTS auth_nonces (nonce TEXT PRIMARY KEY, consumed_at TEXT NOT NULL);
"""


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat(timespec="seconds")


def parse(value: str | None) -> datetime | None:
    if not value:
        return None
    return datetime.fromisoformat(value)


@dataclass
class Session:
    id: str
    category: str
    planned_minutes: int
    started_at: datetime
    deadline_at: datetime
    status: str
    ended_at: datetime | None = None
    ended_reason: str | None = None
    enforced_seconds: int = 0
    stats: dict | None = None

    @property
    def active(self) -> bool:
        return self.status in ("active", "stopping", "exam")


class StateStore:
    def __init__(self, directory: Path | None = None):
        self.directory = directory or data_dir()
        self.directory.mkdir(parents=True, exist_ok=True)
        self.path = self.directory / "state.db"
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self.path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.executescript(SCHEMA)
            self._conn.commit()

    # --- key/value -------------------------------------------------------
    def get(self, key: str, default: str | None = None) -> str | None:
        with self._lock:
            row = self._conn.execute("SELECT v FROM kv WHERE k = ?", (key,)).fetchone()
        return row["v"] if row else default

    def set(self, key: str, value: str) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
                (key, value),
            )
            self._conn.commit()

    def get_json(self, key: str, default: Any = None) -> Any:
        raw = self.get(key)
        if raw is None:
            return default
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return default

    def set_json(self, key: str, value: Any) -> None:
        self.set(key, json.dumps(value))

    # --- events ----------------------------------------------------------
    def log(self, kind: str, message: str, session_id: str | None = None, data: dict | None = None) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO events (ts, session_id, kind, message, data) VALUES (?, ?, ?, ?, ?)",
                (iso(utcnow()), session_id, kind, message, json.dumps(data) if data else None),
            )
            self._conn.commit()

    def recent_events(self, limit: int = 50) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT ts, session_id, kind, message, data FROM events ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
        return [dict(row) for row in rows]

    def events_since(self, last_id: int, limit: int = 40) -> list[dict]:
        """Event lines newer than a cursor, oldest first, so the dashboard can show
        the laptop's own integrity events (an AI request refused during an exam)."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, ts, session_id, kind, message, data FROM events"
                " WHERE id > ? ORDER BY id ASC LIMIT ?",
                (int(last_id or 0), limit),
            ).fetchall()
        out = []
        for row in rows:
            item = dict(row)
            raw = item.get("data")
            if raw:
                try:
                    item["data"] = json.loads(raw)
                except json.JSONDecodeError:
                    item["data"] = None
            out.append(item)
        return out

    # --- sessions --------------------------------------------------------
    def start_session(self, category: str, planned_minutes: int, now: datetime | None = None) -> Session:
        now = now or utcnow()
        session = Session(
            id=str(uuid.uuid4()),
            category=category,
            planned_minutes=planned_minutes,
            started_at=now,
            deadline_at=now + __import__("datetime").timedelta(minutes=planned_minutes),
            status="active",
        )
        with self._lock:
            self._conn.execute(
                "INSERT INTO sessions (id, category, planned_minutes, started_at, deadline_at, status)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                (session.id, category, planned_minutes, iso(session.started_at), iso(session.deadline_at), "active"),
            )
            self._conn.commit()
        self.log("session.started", f"{category} for {planned_minutes} min", session.id)
        return session

    def _row_to_session(self, row: sqlite3.Row) -> Session:
        return Session(
            id=row["id"],
            category=row["category"],
            planned_minutes=row["planned_minutes"],
            started_at=parse(row["started_at"]),
            deadline_at=parse(row["deadline_at"]),
            status=row["status"],
            ended_at=parse(row["ended_at"]),
            ended_reason=row["ended_reason"],
            enforced_seconds=row["enforced_seconds"],
            stats=json.loads(row["stats"]) if row["stats"] else None,
        )

    def active_session(self) -> Session | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM sessions WHERE status IN ('active','stopping','exam') ORDER BY started_at DESC LIMIT 1"
            ).fetchone()
        return self._row_to_session(row) if row else None

    def get_session(self, session_id: str) -> Session | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
        return self._row_to_session(row) if row else None

    def finish_session(
        self,
        session_id: str,
        status: str,
        reason: str,
        enforced_seconds: int,
        stats: dict | None = None,
        now: datetime | None = None,
    ) -> None:
        now = now or utcnow()
        with self._lock:
            self._conn.execute(
                "UPDATE sessions SET status = ?, ended_at = ?, ended_reason = ?, enforced_seconds = ?, stats = ?"
                " WHERE id = ?",
                (status, iso(now), reason, enforced_seconds, json.dumps(stats) if stats else None, session_id),
            )
            self._conn.commit()
        self.log(f"session.{status}", reason, session_id, {"enforcedSeconds": enforced_seconds})

    def set_deadline(self, session_id: str, deadline_at) -> None:
        with self._lock:
            self._conn.execute("UPDATE sessions SET deadline_at = ? WHERE id = ?", (iso(deadline_at), session_id))
            self._conn.commit()

    def update_session_status(self, session_id: str, status: str) -> None:
        with self._lock:
            self._conn.execute("UPDATE sessions SET status = ? WHERE id = ?", (status, session_id))
            self._conn.commit()

    def sessions_since(self, since: datetime) -> list[Session]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM sessions WHERE started_at >= ? ORDER BY started_at DESC", (iso(since),)
            ).fetchall()
        return [self._row_to_session(row) for row in rows]

    def recent_sessions(self, limit: int = 20) -> list[dict]:
        """The finished sessions, newest first, as plain rows for the report screen."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, category, planned_minutes, started_at, ended_at, status, ended_reason,"
                " enforced_seconds FROM sessions ORDER BY started_at DESC LIMIT ?", (int(limit),)
            ).fetchall()
        return [dict(row) for row in rows]

    # --- exit authorizations --------------------------------------------
    def store_authorization(
        self,
        session_id: str | None,
        kind: str,
        issued_at: datetime,
        expires_at: datetime,
        nonce: str,
        signature: str,
    ) -> str:
        auth_id = str(uuid.uuid4())
        with self._lock:
            self._conn.execute(
                "INSERT INTO authorizations (id, session_id, kind, issued_at, expires_at, nonce, signature)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                (auth_id, session_id, kind, iso(issued_at), iso(expires_at), nonce, signature),
            )
            self._conn.commit()
        return auth_id

    def consume_authorization(self, nonce: str) -> bool:
        """Marks a nonce used. Returns False when it was already used (replay)."""
        with self._lock:
            cursor = self._conn.execute(
                "UPDATE authorizations SET consumed_at = ? WHERE nonce = ? AND consumed_at IS NULL",
                (iso(utcnow()), nonce),
            )
            self._conn.commit()
            return cursor.rowcount == 1

    def consume_nonce(self, nonce: str) -> bool:
        """Atomically records a nonce. False means it was already used (replay)."""
        with self._lock:
            cursor = self._conn.execute(
                "INSERT INTO auth_nonces (nonce, consumed_at) VALUES (?, ?) ON CONFLICT(nonce) DO NOTHING",
                (nonce, iso(utcnow())),
            )
            self._conn.commit()
            return cursor.rowcount == 1

    def authorization_used(self, nonce: str) -> bool:
        with self._lock:
            row = self._conn.execute(
                "SELECT consumed_at FROM authorizations WHERE nonce = ?", (nonce,)
            ).fetchone()
        return bool(row and row["consumed_at"])
