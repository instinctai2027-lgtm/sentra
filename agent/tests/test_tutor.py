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


class VectorTests(unittest.TestCase):
    def test_cosine_ordering(self):
        from study_lockdown.tutor import cosine

        self.assertAlmostEqual(cosine([1, 0], [1, 0]), 1.0)
        self.assertAlmostEqual(cosine([1, 0], [0, 1]), 0.0)
        self.assertEqual(cosine([1, 0], [1, 0, 0]), 0.0)

    def test_vector_search_finds_a_chunk_with_no_shared_keyword(self):
        from study_lockdown.tutor import VectorStore

        index = CurriculumIndex()
        index.add([Chunk("u1", "2.1 Authentication", 34, "passwords and tokens")])
        store = index.vectors
        store.add("u1", "2.1 Authentication", 34, [1.0, 0.0, 0.0])
        store.add("u2", "9.9 Cooking", 3, [0.0, 1.0, 0.0])
        hits = store.search([0.9, 0.1, 0.0], limit=2)
        self.assertEqual(hits[0][0].unit_id, "u1")
        self.assertGreater(hits[0][1], 0.9)

    def test_hybrid_adds_a_vector_hit_that_keywords_missed(self):
        index = CurriculumIndex()
        index.add([Chunk("u1", "2.1 Authentication", 34, "passwords and tokens")])
        index.vectors.add("u1", "2.1 Authentication", 34, [1.0, 0.0])

        def embedder(_text):
            return [1.0, 0.0]

        results = index.search_hybrid("identity verification", embedder)
        self.assertTrue(any(chunk.unit_id == "u1" for chunk in results))

    def test_hybrid_falls_back_to_keywords_when_embeddings_fail(self):
        index = CurriculumIndex()
        index.add([Chunk("u1", "2.1 Authentication", 34, "passwords and tokens")])

        def broken(_text):
            raise RuntimeError("ollama down")

        results = index.search_hybrid("authentication", broken)
        self.assertEqual(results[0].unit_id, "u1")


class FakeOpenRouter(BaseHTTPRequestHandler):
    requests: list[dict] = []
    status = 200

    def do_POST(self):  # noqa: N802
        length = int(self.headers.get("content-length", "0"))
        FakeOpenRouter.requests.append(json.loads(self.rfile.read(length)))
        if FakeOpenRouter.status != 200:
            self.send_response(FakeOpenRouter.status)
            self.end_headers()
            self.wfile.write(b'{"error":{"message":"rate limited"}}')
            return
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"choices": [{"message": {"content": "answer from the internet"}}]}).encode())

    def log_message(self, *args):
        return


class ExternalProviderTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), FakeOpenRouter)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.endpoint = f"http://127.0.0.1:{cls.server.server_address[1]}/chat"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def setUp(self):
        FakeOpenRouter.requests = []
        FakeOpenRouter.status = 200

    def provider(self, **kwargs):
        from study_lockdown.tutor import ExternalProvider

        defaults = dict(api_key="k", enabled=True, send_context=False, endpoint=self.endpoint)
        defaults.update(kwargs)
        return ExternalProvider(**defaults)

    def test_disabled_by_default_and_refused(self):
        from study_lockdown.tutor import ExternalProvider

        provider = ExternalProvider(endpoint=self.endpoint)
        ok, reason = provider.available()
        self.assertFalse(ok)
        self.assertIn("disabled", reason)

    def test_refuses_without_a_key_or_with_a_paid_model(self):
        self.assertFalse(self.provider(api_key="").available()[0])
        paid = self.provider(model="openai/gpt-4o")
        ok, reason = paid.available()
        self.assertFalse(ok)
        self.assertIn("free", reason)

    def test_sends_only_the_question_by_default_and_says_it_is_external(self):
        provider = self.provider()
        result = provider.ask("explain authentication", [Chunk("u1", "2.1 Authentication", 34, "SECRET CURRICULUM TEXT")])
        self.assertEqual(result["answer"], "answer from the internet")
        self.assertTrue(result["external"])
        self.assertIn("third-party", result["notice"])
        sent = json.dumps(FakeOpenRouter.requests[0])
        self.assertNotIn("SECRET CURRICULUM TEXT", sent)

    def test_sends_context_only_when_enabled(self):
        provider = self.provider(send_context=True)
        provider.ask("explain authentication", [Chunk("u1", "2.1 Authentication", 34, "CURRICULUM TEXT")])
        self.assertIn("CURRICULUM TEXT", json.dumps(FakeOpenRouter.requests[0]))

    def test_provider_error_is_surfaced_once_without_retrying(self):
        FakeOpenRouter.status = 429
        result = self.provider().ask("q", [])
        self.assertEqual(result["error"], "provider_error")
        self.assertEqual(result["status"], 429)
        self.assertEqual(len(FakeOpenRouter.requests), 1)

    def test_service_returns_409_when_external_is_requested_but_off(self):
        index = CurriculumIndex()
        service = TutorService(index, OllamaClient(host="http://127.0.0.1:9"), KEY)
        status, payload = service.handle_ask(
            {"question": "q", "token": tutor_token(KEY), "provider": "external"}
        )
        self.assertEqual(status, 409)
        self.assertIn("disabled", payload["message"])
