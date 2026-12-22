"""The desktop window's only door to the laptop: the local service on 127.0.0.1."""

import json
import unittest
import urllib.error
import urllib.request

from study_lockdown.localapi import LOCAL_TOKEN_HEADER, LocalService
from tests.helpers import make_engine, payload

TOKEN = "local-token-for-tests"


def start_service(bank=None):
    engine, store, config, *_ = make_engine()
    service = LocalService(engine, store, TOKEN, config, bank=bank)
    port = service.start_background(port=0)
    return service, store, engine, port


def raw(port, method, path, headers=None):
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method=method)
    for key, value in (headers or {}).items():
        request.add_header(key, value)
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            return response.status, dict(response.headers), response.read().decode()
    except urllib.error.HTTPError as error:
        return error.code, dict(error.headers), error.read().decode()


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

    def test_the_window_is_allowed_to_call_the_service(self):
        # The webview runs on tauri.localhost and sends a custom header, so the browser
        # sends an OPTIONS preflight first. A 501 there was "Failed to fetch" on a healthy
        # service: the window could not talk to its own brain.
        status, headers, body = raw(self.port, "OPTIONS", "/health", {
            "Origin": "http://tauri.localhost",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": LOCAL_TOKEN_HEADER,
        })
        self.assertEqual(status, 204)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), "http://tauri.localhost")
        self.assertIn(LOCAL_TOKEN_HEADER, headers.get("Access-Control-Allow-Headers", ""))
        self.assertIn("GET", headers.get("Access-Control-Allow-Methods", ""))

    def test_a_preflight_needs_no_token(self):
        status, _, _ = raw(self.port, "OPTIONS", "/session", {"Origin": "http://tauri.localhost"})
        self.assertEqual(status, 204)

    def test_a_real_response_carries_the_origin_too(self):
        status, headers, _ = raw(self.port, "GET", "/health", {
            "Origin": "http://tauri.localhost",
            LOCAL_TOKEN_HEADER: TOKEN,
        })
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), "http://tauri.localhost")

    def test_a_stranger_origin_gets_no_cors_pass(self):
        status, headers, _ = raw(self.port, "GET", "/health", {
            "Origin": "https://evil.example",
            LOCAL_TOKEN_HEADER: TOKEN,
        })
        self.assertEqual(status, 200)
        self.assertNotIn("Access-Control-Allow-Origin", headers)

    def test_health_says_which_process_and_build_is_answering(self):
        # The window decides whether to adopt the service on 8766 or replace it from
        # these fields alone, so they have to be there and be real.
        status, body = call(self.port, "GET", "/health")
        self.assertEqual(status, 200)
        self.assertEqual(body["service"], "sentra-service")
        self.assertIsInstance(body["pid"], int)
        self.assertEqual(body["port"], self.port)
        self.assertTrue(body["version"])
        self.assertTrue(body["startedAt"])
        self.assertEqual(body["appVersion"], "unknown")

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


class ExamRouteTests(unittest.TestCase):
    """An exam is a paper plus a lockdown. The route has to do both, and the lockdown
    has to lift when the paper is in."""

    def setUp(self):
        import tempfile
        from pathlib import Path

        from study_lockdown.questions import QuestionBank

        self.bank = QuestionBank(Path(tempfile.mkdtemp(prefix="sl-exam-")))
        for index in range(4):
            self.bank.add_item("history", f"سؤال رقم {index}؟", kind="mcq",
                               choices=["أ", "ب", "ج"], answer="1")
        self.service, self.store, self.engine, self.port = start_service(bank=self.bank)

    def tearDown(self):
        self.service.stop_background()

    def test_starting_an_exam_locks_the_laptop_for_the_paper(self):
        status, body = call(self.port, "POST", "/exams/start",
                            {"subject": "history", "count": 2, "minutes": 20})
        self.assertEqual(status, 200)
        self.assertEqual(body["attempt"]["total"], 2)
        self.assertEqual(self.store.get("mode"), "EXAM_MODE")
        self.assertEqual(self.engine.status()["mode"], "EXAM_MODE")

    def test_submitting_the_paper_lifts_the_lockdown_and_records_the_score(self):
        _, body = call(self.port, "POST", "/exams/start", {"subject": "history", "count": 2, "minutes": 20})
        attempt = body["attempt"]
        answers = [{"itemId": item["id"], "choice": "1"} for item in attempt["items"]]
        status, review = call(self.port, "POST", "/exams/submit",
                              {"attemptId": attempt["attemptId"], "answers": answers})
        self.assertEqual(status, 200)
        self.assertEqual(review["autoScore"], 2)
        self.assertEqual(self.store.get("mode"), "NORMAL_MODE")
        self.assertIsNone(self.store.active_session())

    def test_an_exam_cannot_start_on_an_empty_bank(self):
        status, body = call(self.port, "POST", "/exams/start",
                            {"subject": "arabic", "count": 2, "minutes": 20})
        self.assertEqual(status, 409)
        self.assertEqual(self.store.get("mode") or "NORMAL_MODE", "NORMAL_MODE")

    def test_the_tutor_refuses_while_the_exam_runs(self):
        from study_lockdown.tutor import TutorService

        call(self.port, "POST", "/exams/start", {"subject": "history", "count": 1, "minutes": 20})
        tutor = TutorService.__new__(TutorService)   # only the refusal path is under test here
        tutor.store = self.store
        self.assertTrue(tutor.exam_active())
        status, body = tutor.handle_ask({"question": "إيه إجابة السؤال الأول؟"})
        self.assertEqual(status, 423)
        self.assertEqual(body["error"], "exam_in_progress")
        refusals = [event for event in self.store.recent_events(50) if event["kind"] == "exam.ai_attempt"]
        self.assertEqual(len(refusals), 1)

    def test_a_question_written_by_hand_lands_in_the_bank(self):
        status, body = call(self.port, "POST", "/questions", {
            "subject": "english", "prompt": "Choose the correct form: He ___ to school.",
            "kind": "mcq", "choices": ["go", "goes", "going"], "answer": "1",
        })
        self.assertEqual(status, 200)
        self.assertTrue(body["id"])
        self.assertEqual(self.bank.summary()["total"], 5)

    def test_the_report_route_carries_attempts_and_sessions(self):
        status, body = call(self.port, "GET", "/report")
        self.assertEqual(status, 200)
        self.assertIn("bank", body)
        self.assertIn("sessions", body)
        self.assertIn("studyMinutes", body)


class ProfileRouteTests(unittest.TestCase):
    """Setup and activation through the same local service the window talks to."""

    def setUp(self):
        import tempfile
        from pathlib import Path

        from study_lockdown.profile import LocalProfile

        self.profile = LocalProfile(Path(tempfile.mkdtemp(prefix="sl-profile-route-")))
        engine, store, config, *_ = make_engine()
        self.service = LocalService(engine, store, TOKEN, config, profile=self.profile)
        self.store = store
        self.port = self.service.start_background(port=0)

    def tearDown(self):
        self.service.stop_background()

    def test_a_new_install_reports_setup_missing(self):
        status, body = call(self.port, "GET", "/profile")
        self.assertEqual(status, 200)
        self.assertFalse(body["setupComplete"])

    def test_setup_saves_the_account_and_an_optional_code(self):
        status, body = call(self.port, "POST", "/profile", {
            "name": "إياد", "subjects": ["history", "programming"], "dailyGoalMinutes": 120,
        })
        self.assertEqual(status, 200)
        self.assertTrue(body["setupComplete"])
        status, body = call(self.port, "POST", "/activation", {"code": "A1B2C-3D4E5-F6G7H"})
        self.assertEqual(status, 200)
        self.assertTrue(body["activation"]["activated"])

    def test_a_bad_code_is_refused_with_a_message(self):
        status, body = call(self.port, "POST", "/activation", {"code": "nope"})
        self.assertEqual(status, 400)
        self.assertIn("error", body)


class AiSetupRouteTests(unittest.TestCase):
    """The assistant sets itself up through the same local service the window drives."""

    def setUp(self):
        import tempfile
        from pathlib import Path

        from study_lockdown.provision import Provisioner

        self.dir = Path(tempfile.mkdtemp(prefix="sl-ai-route-"))
        engine, store, config, *_ = make_engine()
        self.provisioner = Provisioner(self.dir, store=store,
                                       opener=lambda request: (_ for _ in ()).throw(OSError("offline")))
        self.service = LocalService(engine, store, TOKEN, config, provisioner=self.provisioner)
        self.port = self.service.start_background(port=0)

    def tearDown(self):
        self.service.stop_background()

    def test_the_ai_route_names_the_model_and_the_reason(self):
        status, body = call(self.port, "GET", "/ai")
        self.assertEqual(status, 200)
        self.assertIn(body["phase"], ("idle",))
        self.assertTrue(body["reason"])
        self.assertIn("tutor", body)

    def test_a_failed_setup_reports_instead_of_spinning(self):
        import time

        status, body = call(self.port, "POST", "/ai/start", {})
        self.assertEqual(status, 200)
        # The request that starts the download answers at once; the job reports after.
        self.assertIn(body["phase"], ("checking", "downloading", "offline", "failed"))
        phase = body["phase"]
        for _ in range(30):
            if phase in ("offline", "failed", "ready"):
                break
            time.sleep(0.5)
            _, state = call(self.port, "GET", "/ai")
            phase = state["phase"]
        self.assertIn(phase, ("offline", "failed"), f"setup stayed in {phase}")
