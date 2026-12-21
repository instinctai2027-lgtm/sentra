import json
import threading
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from study_lockdown.authz import AuthorizationError
from study_lockdown.tutor import (
    Chunk,
    CurriculumIndex,
    OllamaClient,
    TutorService,
    build_prompt,
    check_token,
    tutor_token,
)

KEY = "test-signing-key"


class FakeOllama(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        if self.path == "/api/tags":
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"models":[]}')

    def do_POST(self):  # noqa: N802
        length = int(self.headers.get("content-length", "0"))
        body = json.loads(self.rfile.read(length))
        assert body["stream"] is True
        self.send_response(200)
        self.send_header("content-type", "application/x-ndjson")
        self.end_headers()
        for piece in ("Authentication ", "uses factors ", "such as passwords."):
            self.wfile.write((json.dumps({"message": {"content": piece}, "done": False}) + "\n").encode())
        self.wfile.write((json.dumps({"done": True}) + "\n").encode())

    def log_message(self, *args):
        return


class IndexTests(unittest.TestCase):
    def setUp(self):
        self.index = CurriculumIndex()
        self.index.add([
            Chunk("u1", "2.1 Authentication", 34, "Authentication verifies identity using passwords and tokens."),
            Chunk("u2", "2.2 Network security", 41, "Firewalls filter traffic between networks."),
        ])

    def test_search_returns_the_right_lesson_with_citation(self):
        results = self.index.search("authentication factors")
        self.assertTrue(results)
        self.assertEqual(results[0].title, "2.1 Authentication")
        self.assertEqual(results[0].page, 34)

    def test_empty_query_returns_nothing(self):
        self.assertEqual(self.index.search("a"), [])

    def test_prompt_contains_citations_and_the_no_invention_rule(self):
        chunks = self.index.search("authentication")
        prompt = build_prompt("why do we need passwords?", chunks)
        self.assertIn("2.1 Authentication", prompt[1]["content"])
        self.assertIn("Never invent curriculum content", prompt[0]["content"])


class TokenTests(unittest.TestCase):
    def test_tutor_token_roundtrip(self):
        token = tutor_token(KEY)
        check_token(KEY, token)

    def test_wrong_key_rejected(self):
        with self.assertRaises(AuthorizationError):
            check_token("other-key", tutor_token(KEY))

    def test_wrong_kind_rejected(self):
        token = tutor_token(KEY)
        token["kind"] = "achievement"
        with self.assertRaises(AuthorizationError):
            check_token(KEY, token)


class ServiceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ollama_server = ThreadingHTTPServer(("127.0.0.1", 0), FakeOllama)
        threading.Thread(target=cls.ollama_server.serve_forever, daemon=True).start()
        cls.ollama_port = cls.ollama_server.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.ollama_server.shutdown()

    def make_service(self, port):
        index = CurriculumIndex()
        index.add([Chunk("u1", "2.1 Authentication", 34, "Authentication verifies identity.")])
        ollama = OllamaClient(host=f"http://127.0.0.1:{self.ollama_port}")
        return TutorService(index, ollama, KEY, port=port)

    def test_answers_with_citations_through_the_http_api(self):
        service = self.make_service(0)
        service.start()
        port = service._server.server_address[1]
        body = json.dumps({"question": "explain authentication", "token": tutor_token(KEY)}).encode()
        request = urllib.request.Request(
            f"http://127.0.0.1:{port}/ask", data=body, headers={"content-type": "application/json"}
        )
        with urllib.request.urlopen(request, timeout=10) as response:
            payload = json.loads(response.read())
        service.stop()
        self.assertIn("Authentication", payload["answer"])
        self.assertTrue(payload["grounded"])
        self.assertEqual(payload["citations"][0]["page"], 34)

    def test_rejects_a_request_without_a_valid_token(self):
        service = self.make_service(0)
        status, payload = service.handle_ask({"question": "hi", "token": {"kind": "tutor"}})
        self.assertEqual(status, 401)
        self.assertIn("unauthorized", payload["error"])

    def test_says_plainly_when_the_model_is_not_running(self):
        index = CurriculumIndex()
        service = TutorService(index, OllamaClient(host="http://127.0.0.1:9"), KEY)
        status, payload = service.handle_ask({"question": "explain authentication", "token": tutor_token(KEY)})
        self.assertEqual(status, 503)
        self.assertEqual(payload["error"], "local_model_unavailable")
