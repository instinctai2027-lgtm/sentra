"""The desktop window's only door to the laptop: the local service on 127.0.0.1."""

import json
import unittest
import urllib.error
import urllib.request

from study_lockdown.localapi import LOCAL_TOKEN_HEADER, LocalService
from tests.helpers import make_engine, payload

TOKEN = "local-token-for-tests"


def start_service():
    engine, store, config, *_ = make_engine()
    service = LocalService(engine, store, TOKEN, config)
    port = service.start_background(port=0)
    return service, store, engine, port


def call(port, method, path, body=None, token=TOKEN):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, method=method)
    if token is not None:
        request.add_header(LOCAL_TOKEN_HEADER, token)
    if data is not None:
        request.add_header("content-type", "application/json")
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            return response.status, json.loads(response.read().decode() or "{}")
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read().decode() or "{}")


class LocalServiceTests(unittest.TestCase):
    def setUp(self):
        self.service, self.store, self.engine, self.port = start_service()

    def tearDown(self):
        self.service.stop_background()

    def test_a_request_without_the_local_token_is_refused(self):
        status, body = call(self.port, "GET", "/health", token=None)
        self.assertEqual(status, 401)
        self.assertEqual(body["error"], "unauthorized")

    def test_health_reports_the_mode(self):
        status, body = call(self.port, "GET", "/health")
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        self.assertEqual(body["mode"], "NORMAL_MODE")
        self.assertFalse(body["examActive"])

    def test_a_session_runs_end_to_end_through_the_service(self):
        status, started = call(self.port, "POST", "/session/start",
                               {"minutes": 30, "category": "programming",
                                "allowlist": [{"pattern": "example.com", "kind": "exact"}]})
        self.assertEqual(status, 200)
        self.assertTrue(started["sessionId"])

        status, live = call(self.port, "GET", "/session")
        self.assertEqual(status, 200)
        self.assertTrue(live["enforcing"])
        self.assertEqual(live["category"], "programming")
        self.assertGreater(live["remainingSeconds"], 0)

        status, stopped = call(self.port, "POST", "/session/stop",
                               {"recoveryCode": "AAAAA-BBBBB-CCCCC-DDDDD"})
        self.assertEqual(status, 200)
        self.assertEqual(stopped["reason"], "recovery_code")

        status, after = call(self.port, "GET", "/session")
        self.assertFalse(after["enforcing"])

    def test_a_second_session_is_refused_while_one_is_running(self):
        self.assertEqual(call(self.port, "POST", "/session/start", {"minutes": 20})[0], 200)
        status, body = call(self.port, "POST", "/session/start", {"minutes": 20})
        self.assertEqual(status, 409)
        self.assertIn("already active", body["error"])

    def test_minutes_outside_the_allowed_range_are_refused(self):
        self.assertEqual(call(self.port, "POST", "/session/start", {"minutes": 1})[0], 400)
        self.assertEqual(call(self.port, "POST", "/session/start", {"minutes": 900})[0], 400)
        self.assertEqual(call(self.port, "POST", "/session/start", {"minutes": "abc"})[0], 400)

    def test_emergency_exit_is_always_available(self):
        call(self.port, "POST", "/session/start", {"minutes": 60})
        status, result = call(self.port, "POST", "/session/emergency", {"reason": "medical"})
        self.assertEqual(status, 200)
        self.assertTrue(result["restored"])
        status, after = call(self.port, "GET", "/session")
        self.assertFalse(after["enforcing"])

    def test_unknown_routes_are_not_executed(self):
        status, body = call(self.port, "POST", "/shell", {"command": "whoami"})
        self.assertEqual(status, 404)
        self.assertEqual(body["error"], "unknown route")

    def test_the_event_log_is_readable_for_the_window(self):
        call(self.port, "POST", "/session/start", {"minutes": 15})
        status, body = call(self.port, "GET", "/events")
        self.assertEqual(status, 200)
        self.assertTrue(any(event["kind"] == "session.started" for event in body["events"]))
