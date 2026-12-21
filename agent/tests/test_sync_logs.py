"""The laptop's event lines go up with the sync, so a refused AI request during an
exam reaches the dashboard and lands on the exam result."""

import unittest

from study_lockdown.sync import SyncClient
from tests.helpers import make_engine


def make_client():
    engine, store, config, *_ = make_engine()
    client = SyncClient(config, store, engine, server_url="https://example.invalid")
    return client, store


class EventForwardingTests(unittest.TestCase):
    def test_first_sync_sends_the_lines_that_exist(self):
        client, store = make_client()
        store.log("exam.ai_attempt", "AI request refused during an exam", data={"endpoint": "tutor"})
        logs, cursor = client._pending_logs("session-1")
        self.assertEqual(len(logs), 1)
        self.assertEqual(logs[0]["kind"], "exam.ai_attempt")
        self.assertEqual(logs[0]["sessionId"], "session-1")
        self.assertEqual(logs[0]["data"]["endpoint"], "tutor")
        self.assertIsNotNone(cursor)

    def test_cursor_stops_a_line_being_sent_twice(self):
        client, store = make_client()
        store.log("session.started", "programming for 60 min")
        first, cursor = client._pending_logs(None)
        self.assertEqual(len(first), 1)
        store.set("logs.cursor", str(cursor))
        again, _ = client._pending_logs(None)
        self.assertEqual(again, [])

    def test_a_failed_sync_resends_instead_of_dropping(self):
        client, store = make_client()
        store.log("exam.ai_attempt", "AI request refused during an exam")
        # No post happens here: the cursor is only moved by sync_once after a 200.
        logs, cursor = client._pending_logs(None)
        self.assertEqual(len(logs), 1)
        retried, _ = client._pending_logs(None)
        self.assertEqual(len(retried), 1)
        self.assertEqual(store.get("logs.cursor", "0"), "0")

    def test_lines_are_capped_so_a_sync_stays_small(self):
        client, store = make_client()
        for index in range(60):
            store.log("test.line", f"line {index}")
        logs, _ = client._pending_logs(None)
        self.assertEqual(len(logs), 40)
        self.assertEqual(logs[0]["message"], "line 0")
