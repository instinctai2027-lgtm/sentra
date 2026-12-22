"""The service must survive two copies of itself meeting on one laptop.

These tests cover the three pieces that make that true: a database connection that waits
instead of raising, a lock that keeps one data folder to one service, and a startup that
treats a failed import as a warning rather than a death.
"""

from __future__ import annotations

import logging
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from study_lockdown.instance_lock import InstanceLock
from study_lockdown.sqlite_util import DEFAULT_TIMEOUT_SECONDS, connect


class ConnectionSettingsTests(unittest.TestCase):
    def test_every_connection_waits_and_uses_wal(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state.db"
            conn = connect(path)
            try:
                busy = conn.execute("PRAGMA busy_timeout").fetchone()[0]
                mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
            finally:
                conn.close()
        self.assertEqual(busy, int(DEFAULT_TIMEOUT_SECONDS * 1000))
        self.assertEqual(mode.lower(), "wal")

    def test_a_second_writer_waits_instead_of_raising(self):
        # The failure on the laptop was "database is locked" after five seconds. With the
        # timeout in place the second writer waits and then writes.
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state.db"
            first = connect(path)
            second = connect(path)
            try:
                first.execute("CREATE TABLE t (v INTEGER)")
                first.commit()
                first.execute("BEGIN IMMEDIATE")
                first.execute("INSERT INTO t VALUES (1)")
                # While the first holds the write lock, the second must block, not raise.
                import threading
                done = threading.Event()

                def writer():
                    second.execute("INSERT INTO t VALUES (2)")
                    second.commit()
                    done.set()

                worker = threading.Thread(target=writer, daemon=True)
                worker.start()
                self.assertFalse(done.wait(0.3))
                first.commit()
                self.assertTrue(done.wait(10))
                total = second.execute("SELECT count(*) FROM t").fetchone()[0]
            finally:
                first.close()
                second.close()
        self.assertEqual(total, 2)

    def test_a_connection_reports_database_errors_the_normal_way(self):
        with tempfile.TemporaryDirectory() as tmp:
            conn = connect(Path(tmp) / "state.db")
            try:
                with self.assertRaises(sqlite3.OperationalError):
                    conn.execute("SELECT * FROM table_that_does_not_exist")
            finally:
                conn.close()


class InstanceLockTests(unittest.TestCase):
    def test_the_second_owner_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "service.lock"
            first = InstanceLock(path)
            second = InstanceLock(path)
            self.assertTrue(first.acquire())
            try:
                self.assertFalse(second.acquire())
            finally:
                first.release()
            # Once the first releases, the folder is free again.
            self.assertTrue(second.acquire())
            second.release()

    def test_releasing_twice_is_safe(self):
        with tempfile.TemporaryDirectory() as tmp:
            lock = InstanceLock(Path(tmp) / "service.lock")
            self.assertTrue(lock.acquire())
            lock.release()
            lock.release()


class StartupSurvivesALockedDatabaseTests(unittest.TestCase):
    def test_the_service_exits_quietly_when_another_one_owns_the_folder(self):
        # Running main() here would serve forever if the lock were free, so the lock is
        # held first: the only correct outcome is a clean return.
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp) / "data"
            logs = Path(tmp) / "logs"
            data.mkdir()
            logs.mkdir()
            token_file = data / "local-service.token"
            token_file.write_text("t" * 64, encoding="utf-8")
            held = InstanceLock(data / "service.lock")
            self.assertTrue(held.acquire())
            try:
                import sentra_service_entry

                code = sentra_service_entry.main([
                    "--token-file", str(token_file),
                    "--data-dir", str(data),
                    "--log-dir", str(logs),
                    "--port", "0",
                ])
            finally:
                held.release()
                # The service opens a log file; on Windows an open handle keeps the temp
                # folder from being removed, which is a test problem, not a product one.
                logger = logging.getLogger("sentra-service")
                for handler in list(logger.handlers):
                    handler.close()
                    logger.removeHandler(handler)
        self.assertEqual(code, 0)


if __name__ == "__main__":
    unittest.main()
