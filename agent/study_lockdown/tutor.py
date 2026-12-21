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

from .authz import AuthorizationError, sign, canonical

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


class CurriculumIndex:
    def __init__(self, path: Path | str = ":memory:"):
        self.path = str(path)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self.path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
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


class OllamaClient:
    def __init__(self, host: str = "http://127.0.0.1:11434", model: str = "qwen2.5:7b-instruct-q4_K_M"):
        self.host = host.rstrip("/")
        self.model = model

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


class TutorService:
    def __init__(self, index: CurriculumIndex, ollama: OllamaClient, signing_key: str,
                 host: str = "127.0.0.1", port: int = 8765):
        self.index = index
        self.ollama = ollama
        self.signing_key = signing_key
        self.host = host
        self.port = port
        self._server: ThreadingHTTPServer | None = None

    def handle_ask(self, body: dict) -> tuple[int, dict]:
        try:
            check_token(self.signing_key, body.get("token") or {})
        except AuthorizationError as error:
            return 401, {"error": f"unauthorized: {error}"}
        question = str(body.get("question", "")).strip()
        if not question:
            return 400, {"error": "empty question"}
        if len(question) > 2000:
            return 400, {"error": "question too long"}
        chunks = self.index.search(question)
        citations = [{"title": chunk.title, "page": chunk.page, "unitId": chunk.unit_id} for chunk in chunks]
        if not self.ollama.available():
            return 503, {
                "error": "local_model_unavailable",
                "message": "Ollama is not running on this laptop, so no answer can be generated. "
                           "Start it (ollama serve) or install it on the data drive first.",
                "citations": citations,
            }
        answer = "".join(self.ollama.chat(build_prompt(question, chunks)))
        return 200, {"answer": answer, "citations": citations, "grounded": bool(chunks)}

    def start(self) -> None:
        service = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                if self.path == "/health":
                    payload = {
                        "ok": True,
                        "model": service.ollama.model,
                        "modelAvailable": service.ollama.available(),
                        "chunks": service.index.count(),
                    }
                    self._send(200, payload)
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
