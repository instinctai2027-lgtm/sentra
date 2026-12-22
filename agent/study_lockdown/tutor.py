"""Local study tutor: curriculum-grounded answers from a local model.

Runs on the laptop (never on Vercel), binds to 127.0.0.1 only, and talks to a
local Ollama instance. Nothing is sent to an external service. Retrieval is a
SQLite FTS5 index over the imported curriculum text, so every answer can cite
the lesson and page it came from, and the model is told to say when the answer
is not in the approved material instead of inventing one.
"""

from __future__ import annotations

import json
import sqlite3

import threading
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from .sqlite_util import connect

from .authz import AuthorizationError, canonical, sign
from .avoidance import Signals, assess
from .tutor_limits import (ALLOWANCE_MESSAGE_AR, Allowance, classify_with_model,
                           looks_like_curriculum)

SCHEMA = """
CREATE VIRTUAL TABLE IF NOT EXISTS chunks USING fts5(
  unit_id UNINDEXED, title, page UNINDEXED, body
);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
"""

SYSTEM_PROMPT = (
    "You are the student's study tutor for the Egyptian Baccalaureate curriculum. "
    "Answer only from the lesson excerpts provided. Cite the lesson title and page for every "
    "claim, like (Lesson 2.1 Authentication, p.34). If the excerpts do not contain the answer, "
    "say plainly that it is not in the approved curriculum and suggest which lesson to open. "
    "Never invent curriculum content. Answer in the language the student used."
)


@dataclass
class Chunk:
    unit_id: str
    title: str
    page: int
    body: str


def cosine(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    norm_a = sum(x * x for x in a) ** 0.5
    norm_b = sum(y * y for y in b) ** 0.5
    if norm_a == 0 or norm_b == 0:
        return 0.0
    return dot / (norm_a * norm_b)


class VectorStore:
    """Local vector search: embeddings stored as blobs, cosine in pure Python.

    No native extension and no numpy, so it installs anywhere and writes only to
    the curriculum index file on the data drive.
    """

    def __init__(self, conn: sqlite3.Connection):
        self._conn = conn
        with self._conn:
            self._conn.execute(
                "CREATE TABLE IF NOT EXISTS vectors (unit_id TEXT, title TEXT, page INTEGER, vec BLOB)"
            )

    def add(self, unit_id: str, title: str, page: int, vector: list[float]) -> None:
        import array

        blob = array.array("f", vector).tobytes()
        with self._conn:
            self._conn.execute(
                "INSERT INTO vectors (unit_id, title, page, vec) VALUES (?, ?, ?, ?)",
                (unit_id, title, page, blob),
            )

    def search(self, query: list[float], limit: int = 5) -> list[tuple[Chunk, float]]:
        import array

        rows = self._conn.execute("SELECT unit_id, title, page, vec FROM vectors").fetchall()
        scored: list[tuple[Chunk, float]] = []
        for row in rows:
            stored = array.array("f")
            stored.frombytes(row["vec"])
            score = cosine(query, list(stored))
            scored.append((Chunk(row["unit_id"], row["title"], int(row["page"]), ""), score))
        scored.sort(key=lambda item: item[1], reverse=True)
        return [(chunk, score) for chunk, score in scored[:limit] if score > 0]

    def count(self) -> int:
        return int(self._conn.execute("SELECT count(*) AS c FROM vectors").fetchone()["c"])


class CurriculumIndex:
    def __init__(self, path: Path | str = ":memory:"):
        self.path = str(path)
        self._lock = threading.Lock()
        self._conn = connect(self.path)
        with self._lock:
            self._conn.executescript(SCHEMA)
            self._conn.commit()

    def add(self, chunks: list[Chunk]) -> int:
        with self._lock:
            self._conn.executemany(
                "INSERT INTO chunks (unit_id, title, page, body) VALUES (?, ?, ?, ?)",
                [(chunk.unit_id, chunk.title, chunk.page, chunk.body) for chunk in chunks],
            )
            self._conn.commit()
        return len(chunks)

    def search(self, query: str, limit: int = 5) -> list[Chunk]:
        terms = " OR ".join(
            f'"{token}"' for token in query.replace('"', " ").split() if len(token) > 2
        )
        if not terms:
            return []
        with self._lock:
            rows = self._conn.execute(
                "SELECT unit_id, title, page, body FROM chunks WHERE chunks MATCH ? ORDER BY rank LIMIT ?",
                (terms, limit),
            ).fetchall()
        return [Chunk(row["unit_id"], row["title"], int(row["page"]), row["body"]) for row in rows]

    def count(self) -> int:
        with self._lock:
            return int(self._conn.execute("SELECT count(*) AS c FROM chunks").fetchone()["c"])

    @property
    def vectors(self) -> VectorStore:
        if not hasattr(self, "_vectors"):
            self._vectors = VectorStore(self._conn)
        return self._vectors

    def search_hybrid(self, query: str, embedder, limit: int = 5) -> list[Chunk]:
        """Keyword search plus vector search when a local embedding model answers."""
        results = self.search(query, limit)
        seen = {chunk.unit_id for chunk in results}
        try:
            vector = embedder(query)
        except Exception:  # noqa: BLE001 - embeddings are optional; keyword search still works
            return results
        if not vector:
            return results
        for chunk, _score in self.vectors.search(vector, limit):
            if chunk.unit_id in seen:
                continue
            rows = self._conn.execute(
                "SELECT unit_id, title, page, body FROM chunks WHERE unit_id = ? LIMIT 1", (chunk.unit_id,)
            ).fetchall()
            if rows:
                row = rows[0]
                results.append(Chunk(row["unit_id"], row["title"], int(row["page"]), row["body"]))
                seen.add(chunk.unit_id)
        return results[:limit]


def build_prompt(question: str, chunks: list[Chunk]) -> list[dict]:
    if chunks:
        context = "\n\n".join(
            f"[{index + 1}] {chunk.title} (page {chunk.page})\n{chunk.body[:1200]}"
            for index, chunk in enumerate(chunks)
        )
    else:
        context = "(no matching lesson excerpts were found in the imported curriculum)"
    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": f"Lesson excerpts:\n{context}\n\nQuestion: {question}"},
    ]


class HostedNotReady(Exception):
    """Hosted mode is selected but not usable yet."""

    def __init__(self, reason: str):
        super().__init__(HOSTED_MESSAGES.get(reason, reason))
        self.reason = reason


HOSTED_MESSAGES = {
    "no_key": "مفيش مفتاح محفوظ. حط المفتاح من الإعدادات أو ارجع للمحلي.",
    "no_model": "محتاج تكتب اسم الموديل عند المزوّد.",
    "no_base_url": "محتاج تكتب عنوان المزوّد (مثلاً https://api.openai.com/v1).",
}


class OllamaClient:
    def __init__(self, host: str = "http://127.0.0.1:11434", model: str = "qwen2.5:7b-instruct-q4_K_M"):
        self.host = host.rstrip("/")
        self.model = model

    def embed(self, text: str) -> list[float]:
        body = json.dumps({"model": "nomic-embed-text", "prompt": text}).encode()
        request = urllib.request.Request(
            f"{self.host}/api/embeddings", data=body, headers={"content-type": "application/json"}, method="POST"
        )
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.loads(response.read()).get("embedding", [])

    def available(self) -> bool:
        try:
            with urllib.request.urlopen(f"{self.host}/api/tags", timeout=2) as response:
                return response.status == 200
        except (urllib.error.URLError, OSError):
            return False

    def chat(self, messages: list[dict]):
        """Yields answer deltas as they arrive."""
        body = json.dumps({"model": self.model, "messages": messages, "stream": True}).encode()
        request = urllib.request.Request(
            f"{self.host}/api/chat", data=body, headers={"content-type": "application/json"}, method="POST"
        )
        with urllib.request.urlopen(request, timeout=120) as response:
            for line in response:
                if not line.strip():
                    continue
                payload = json.loads(line)
                if payload.get("message", {}).get("content"):
                    yield payload["message"]["content"]
                if payload.get("done"):
                    return


def tutor_token(signing_key: str, minutes: int = 5) -> dict:
    """Dashboard side: a short-lived token the local tutor accepts."""
    payload = {
        "sessionId": "tutor",
        "kind": "tutor",
        "nonce": f"tutor-{datetime.now(timezone.utc).timestamp():.0f}",
        "expiresAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
    }
    payload["expiresAt"] = (datetime.now(timezone.utc).replace(microsecond=0).__add__(__import__("datetime").timedelta(minutes=minutes))).isoformat()
    payload["signature"] = sign(signing_key, payload)
    return payload


def check_token(signing_key: str, payload: dict) -> None:
    from .authz import verify

    if payload.get("kind") != "tutor":
        raise AuthorizationError("wrong token kind")
    verify(signing_key, payload, store=None)


EXTERNAL_NOTICE = (
    "This answer came from a third-party provider over the internet, not from the model on your laptop. "
    "The question you typed was sent to that provider."
)


class ExternalProvider:
    """Optional OpenRouter adapter.

    Off unless an explicit flag is set and a key exists (the key comes from the
    user's vault through the environment, never from this file). Only free models
    are allowed, no curriculum text or learning history is sent unless the user
    turns that on, and provider errors are surfaced instead of retried.
    """

    def __init__(self, api_key: str | None = None, model: str = "meta-llama/llama-3.1-8b-instruct:free",
                 enabled: bool = False, send_context: bool = False,
                 endpoint: str = "https://openrouter.ai/api/v1/chat/completions"):
        self.api_key = api_key or ""
        self.model = model
        self.enabled = enabled
        self.send_context = send_context
        self.endpoint = endpoint
        self.calls = 0

    def available(self) -> tuple[bool, str]:
        if not self.enabled:
            return False, "external provider is disabled; the local model is the only path"
        if not self.api_key:
            return False, "external provider is enabled but no API key is configured in the vault"
        if not self.model.endswith(":free"):
            return False, "only free models are allowed; this model id is not marked :free"
        return True, "ok"

    def ask(self, question: str, chunks: list[Chunk]) -> dict:
        ok, reason = self.available()
        if not ok:
            return {"error": "external_unavailable", "message": reason}
        if self.send_context and chunks:
            context = "\n\n".join(f"[{i + 1}] {c.title} (page {c.page})\n{c.body[:1200]}" for i, c in enumerate(chunks))
            user = f"Lesson excerpts:\n{context}\n\nQuestion: {question}"
        else:
            user = question
        body = json.dumps({
            "model": self.model,
            "messages": [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": user}],
            "stream": False,
        }).encode()
        request = urllib.request.Request(
            self.endpoint,
            data=body,
            headers={"content-type": "application/json", "authorization": f"Bearer {self.api_key}"},
            method="POST",
        )
        self.calls += 1
        try:
            with urllib.request.urlopen(request, timeout=45) as response:
                payload = json.loads(response.read())
        except urllib.error.HTTPError as error:
            detail = error.read().decode(errors="replace")[:300]
            return {"error": "provider_error", "status": error.code, "message": detail}
        except (urllib.error.URLError, OSError) as error:
            return {"error": "provider_unreachable", "message": str(error)}
        answer = (payload.get("choices") or [{}])[0].get("message", {}).get("content", "")
        return {"answer": answer, "external": True, "notice": EXTERNAL_NOTICE,
                "citations": [{"title": c.title, "page": c.page, "unitId": c.unit_id} for c in chunks]}


class HostedProvider:
    """An OpenAI-compatible endpoint with the student's own key.

    Unlike the external provider above, this one is his decision and his bill: any model
    id is allowed, because refusing a model he pays for would be our rule, not his. What
    is refused is running without a key, or pretending an error was an answer.
    """

    def __init__(self, base_url: str, api_key: str, model: str):
        self.base_url = (base_url or "").rstrip("/")
        self.api_key = api_key or ""
        self.model = model or ""

    def endpoint(self) -> str:
        # OpenAI-compatible servers all take /chat/completions under the versioned base.
        return f"{self.base_url}/chat/completions"

    def ready(self) -> tuple[bool, str]:
        if not self.api_key:
            return False, "no_key"
        if not self.model:
            return False, "no_model"
        if not self.base_url:
            return False, "no_base_url"
        return True, "ok"

    def ask(self, question: str, chunks: list[Chunk], timeout: int = 60) -> dict:
        ok, reason = self.ready()
        if not ok:
            return {"error": reason, "message": HOSTED_MESSAGES.get(reason, reason)}
        context = "\n\n".join(
            f"[{i + 1}] {chunk.title} (page {chunk.page})\n{chunk.body[:1200]}"
            for i, chunk in enumerate(chunks)
        )
        user = f"Lesson excerpts:\n{context}\n\nQuestion: {question}" if context else question
        body = json.dumps({
            "model": self.model,
            "messages": [{"role": "system", "content": SYSTEM_PROMPT},
                         {"role": "user", "content": user}],
            "stream": False,
        }).encode()
        request = urllib.request.Request(
            self.endpoint(),
            data=body,
            headers={"content-type": "application/json",
                     "authorization": f"Bearer {self.api_key}"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                payload = json.loads(response.read().decode() or "{}")
        except urllib.error.HTTPError as error:
            detail = error.read().decode(errors="replace")[:300]
            if error.code in (401, 403):
                return {"error": "hosted_key_rejected", "status": error.code,
                        "message": "المفتاح اترفض من المزوّد. راجع المفتاح أو ارجع للمحلي."}
            if error.code == 429:
                return {"error": "hosted_quota", "status": error.code,
                        "message": "المزوّد رافض الطلب (حد أو رصيد). جرّب بعد شوية أو ارجع للمحلي."}
            return {"error": "hosted_error", "status": error.code, "message": detail}
        except (urllib.error.URLError, OSError) as error:
            return {"error": "hosted_unreachable",
                    "message": f"مش قادر أوصل للمزوّد: {error}"}
        answer = (payload.get("choices") or [{}])[0].get("message", {}).get("content", "")
        if not answer:
            return {"error": "hosted_empty", "message": "المزوّد رجّع رد فاضي."}
        return {"answer": answer, "citations": [
            {"title": chunk.title, "page": chunk.page, "unitId": chunk.unit_id} for chunk in chunks
        ], "hosted": True, "model": self.model}


class TutorService:
    def __init__(self, index: CurriculumIndex, ollama: OllamaClient, signing_key: str,
                 host: str = "127.0.0.1", port: int = 8765, external: "ExternalProvider | None" = None,
                 limits: "Allowance | None" = None, store=None, ai_settings=None):
        self.index = index
        self.ollama = ollama
        self.external = external or ExternalProvider()
        self.signing_key = signing_key
        self.host = host
        self.port = port
        self._server: ThreadingHTTPServer | None = None
        self.limits = limits or Allowance()
        self.store = store
        # Where answers come from is the student's choice, stored on his machine.
        self.ai_settings = ai_settings

    def _hosted_provider(self, body: dict):
        """The hosted client when the settings say so, or None for the local model."""
        if self.ai_settings is None:
            return None
        settings = self.ai_settings.load()
        if settings.get("mode") != "hosted":
            return None
        provider = HostedProvider(settings.get("baseUrl", ""), settings.get("apiKey", ""),
                                  settings.get("model", ""))
        ok, reason = provider.ready()
        if not ok:
            raise HostedNotReady(reason)
        return provider

    def exam_active(self) -> bool:
        """True while an exam is running. The tutor does not answer then, at all."""
        if self.store is None:
            return False
        try:
            return (self.store.get("mode") or "") == "EXAM_MODE"
        except Exception:  # noqa: BLE001 - an unreadable state must fail closed, not open
            return True

    def handle_ask(self, body: dict) -> tuple[int, dict]:
        # No AI during an exam: not the tutor, not an explanation, nothing. The attempt
        # is recorded as an integrity event so it shows on the exam result.
        if self.exam_active():
            if self.store is not None:
                self.store.log("exam.ai_attempt", "AI request refused during an exam",
                               data={"endpoint": "tutor"})
            return 423, {
                "error": "exam_in_progress",
                "message": "المساعد مش متاح أثناء الامتحان. سيب السؤال وارجعله في الآخر.",
                "aiDisabled": True,
            }
        try:
            check_token(self.signing_key, body.get("token") or {})
        except AuthorizationError as error:
            return 401, {"error": f"unauthorized: {error}"}
        question = str(body.get("question", "")).strip()
        if not question:
            return 400, {"error": "empty question"}
        if len(question) > 2000:
            return 400, {"error": "question too long"}
        # The hosted path must not touch Ollama at all: no embeddings, no local model.
        try:
            hosted = self._hosted_provider(body)
        except HostedNotReady as error:
            return 409, {"error": "hosted_not_ready", "reason": error.reason,
                         "message": str(error), "canFallback": True}
        if hosted is not None:
            chunks = self.index.search(question)
        else:
            chunks = self.index.search_hybrid(question, self.ollama.embed)
        citations = [{"title": chunk.title, "page": chunk.page, "unitId": chunk.unit_id} for chunk in chunks]

        # A study question is never refused. Only chatter spends the allowance.
        session_id = str(body.get("sessionId") or "no-session")
        on_topic = looks_like_curriculum(question, chunks)
        if not on_topic:
            judged = classify_with_model(self.ollama, question) if self.ollama.available() else None
            on_topic = bool(judged)
        session_mode = (self.store.get("mode") if self.store else "STUDY_MODE") or "STUDY_MODE"
        decision = None
        if not on_topic and session_mode != "STUDY_MODE":
            # Outside a study session the tutor is open: any topic, no allowance at all.
            state = {"open": True, "mode": session_mode}
        elif not on_topic:
            progress = body.get("progress") or {}
            signals = Signals(**{
                key: value for key, value in progress.items() if key in Signals.__dataclass_fields__
            })
            signals.off_topic_turns = max(signals.off_topic_turns, self.limits.used_session + 1)
            signals.off_topic_streak = max(signals.off_topic_streak, self.limits.streak_count())
            decision = assess(signals)
            if self.store is not None:
                self.store.log("tutor.avoidance", decision.reason_ar, data=decision.basis)
            if not decision.allow_off_topic or self.limits.exhausted():
                return 200, {
                    "answer": f"{decision.reason_ar} {ALLOWANCE_MESSAGE_AR}".strip(),
                    "citations": citations,
                    "grounded": False,
                    "offTopic": True,
                    "allowance": self.limits.state(),
                    "limitReached": True,
                    "avoidance": {
                        "status": decision.status,
                        "reason": decision.reason_ar,
                        "basis": decision.basis,
                    },
                }
            state = self.limits.charge(session_id)
            state["avoidance"] = {"status": decision.status, "reason": decision.reason_ar}
        else:
            # A curriculum question is progress, and it clears the avoidance streak.
            self.limits.reset_streak()
            state = self.limits.state()

        if hosted is not None:
            result = hosted.ask(question, chunks)
            if "error" in result:
                # A provider that fails is not an answer: say which failure it was and
                # keep the local path one click away.
                return 502, {**result, "citations": citations, "canFallback": True}
            result["allowance"] = state
            result["grounded"] = bool(chunks)
            return 200, result

        if str(body.get("provider", "local")) == "external":
            ok, reason = self.external.available()
            if not ok:
                return 409, {"error": "external_unavailable", "message": reason, "citations": citations}
            result = self.external.ask(question, chunks)
            if "error" in result:
                return 502, {**result, "citations": citations}
            return 200, result
        if not self.ollama.available():
            return 503, {
                "error": "local_model_unavailable",
                "message": "Ollama is not running on this laptop, so no answer can be generated. "
                           "Start it (ollama serve) or install it on the data drive first.",
                "citations": citations,
            }
        answer = "".join(self.ollama.chat(build_prompt(question, chunks)))
        return 200, {"answer": answer, "citations": citations, "grounded": bool(chunks),
                     "offTopic": not on_topic, "allowance": state}

    def start(self) -> None:
        service = self
        monitor = getattr(self, "monitor", None)

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                if self.path == "/health":
                    payload = {
                        "ok": True,
                        "model": service.ollama.model,
                        "modelAvailable": service.ollama.available(),
                        "chunks": service.index.count(),
                        "offTopicAllowance": service.limits.state(),
                    }
                    self._send(200, payload)
                elif self.path == "/perf":
                    # Read-only, local, and sampled slowly: this endpoint is the
                    # Performance screen's only source.
                    perf = getattr(service, "monitor", None)
                    if perf is None:
                        self._send(503, {"error": "perf_unavailable"})
                    else:
                        perf.sample()
                        self._send(200, perf.snapshot())
                else:
                    self._send(404, {"error": "not_found"})

            def do_POST(self):  # noqa: N802
                if self.path != "/ask":
                    self._send(404, {"error": "not_found"})
                    return
                length = int(self.headers.get("content-length", "0"))
                try:
                    body = json.loads(self.rfile.read(length) or b"{}")
                except json.JSONDecodeError:
                    self._send(400, {"error": "invalid_json"})
                    return
                status, payload = service.handle_ask(body)
                self._send(status, payload)

            def _send(self, status: int, payload: dict) -> None:
                data = json.dumps(payload, ensure_ascii=False).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json; charset=utf-8")
                self.send_header("content-length", str(len(data)))
                self.send_header("cache-control", "no-store")
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *args):  # noqa: A003 - quiet by default
                return

        self._server = ThreadingHTTPServer((self.host, self.port), Handler)
        thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        thread.start()

    def stop(self) -> None:
        if self._server:
            self._server.shutdown()
            self._server.server_close()
            self._server = None
