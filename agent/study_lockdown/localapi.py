"""The local service the desktop shell drives.

The Tauri window is only a shell: everything that decides whether the laptop is
locked lives here, on 127.0.0.1, in the same code the Python agent already runs and
tests. The window asks this service; the web dashboard asks this service through the
sync channel. There is one implementation of a session, not two.

Nothing here trusts the window: every request carries the install's local token, the
socket is loopback only, and the service refuses to start a second session while one
is running.
"""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable

DEFAULT_PORT = 8766
LOCAL_TOKEN_HEADER = "x-sentra-local-token"


class LocalServiceError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


class LocalService:
    """Thin, explicit API over the enforcement engine. No free-form commands."""

    def __init__(self, engine, store, token: str, config: Any = None):
        self.engine = engine
        self.store = store
        self.token = token
        self.config = config
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    # ------------------------------------------------------------------ routes
    def health(self) -> dict:
        return {
            "ok": True,
            "mode": self.store.get("mode", "NORMAL_MODE"),
            "agentVersion": self.engine.status().get("agentVersion"),
            "examActive": (self.store.get("mode") or "") == "EXAM_MODE",
        }

    def session(self) -> dict:
        return self.engine.status()

    def start(self, body: dict) -> dict:
        if not isinstance(body, dict):
            raise LocalServiceError(400, "body must be an object")
        minutes = body.get("minutes", 60)
        try:
            minutes = int(minutes)
        except (TypeError, ValueError):
            raise LocalServiceError(400, "minutes must be a number")
        if not 5 <= minutes <= 480:
            raise LocalServiceError(400, "minutes out of range")
        category = str(body.get("category") or "custom")[:40]
        payload = {
            "category": category,
            "plannedMinutes": minutes,
            "allowlist": body.get("allowlist") or [],
            "apps": body.get("apps") or [],
            "options": body.get("options") or {},
        }
        if body.get("deadlineAt"):
            payload["deadlineAt"] = str(body["deadlineAt"])
        try:
            return self.engine.start(payload)
        except Exception as error:  # noqa: BLE001 - reported to the window as a refusal
            raise LocalServiceError(409, str(error))

    def stop(self, body: dict) -> dict:
        if not isinstance(body, dict):
            raise LocalServiceError(400, "body must be an object")
        try:
            return self.engine.stop_authorized(body)
        except Exception as error:  # noqa: BLE001
            raise LocalServiceError(409, str(error))

    def emergency(self, body: dict) -> dict:
        body = body if isinstance(body, dict) else {}
        reason = str(body.get("reason") or "manual")[:60]
        try:
            return self.engine.emergency(reason, "local_service")
        except Exception as error:  # noqa: BLE001
            raise LocalServiceError(409, str(error))

    def events(self, limit: int = 50) -> dict:
        return {"events": self.store.recent_events(limit)}

    def handle(self, method: str, path: str, body: dict) -> dict:
        if method == "GET" and path == "/health":
            return self.health()
        if method == "GET" and path == "/session":
            return self.session()
        if method == "GET" and path == "/events":
            return self.events()
        if method == "POST" and path == "/session/start":
            return self.start(body)
        if method == "POST" and path == "/session/stop":
            return self.stop(body)
        if method == "POST" and path == "/session/emergency":
            return self.emergency(body)
        raise LocalServiceError(404, "unknown route")

    # ------------------------------------------------------------------ server
    def _handler(self) -> Callable[..., BaseHTTPRequestHandler]:
        service = self

        class Handler(BaseHTTPRequestHandler):
            server_version = "SentraLocal/1.0"

            def log_message(self, *args: Any) -> None:  # keep the console quiet
                return

            def _send(self, status: int, payload: dict) -> None:
                data = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json; charset=utf-8")
                self.send_header("content-length", str(len(data)))
                self.send_header("cache-control", "no-store")
                self.end_headers()
                self.wfile.write(data)

            def _authorised(self) -> bool:
                # Loopback only, and the window has to present the install's token.
                return self.headers.get(LOCAL_TOKEN_HEADER, "") == service.token

            def _read_body(self) -> dict:
                length = int(self.headers.get("content-length") or 0)
                if length <= 0:
                    return {}
                if length > 64 * 1024:
                    raise LocalServiceError(413, "body too large")
                raw = self.rfile.read(length)
                try:
                    parsed = json.loads(raw.decode() or "{}")
                except json.JSONDecodeError:
                    raise LocalServiceError(400, "invalid json")
                return parsed if isinstance(parsed, dict) else {}

            def do_GET(self) -> None:  # noqa: N802 - http.server naming
                self._dispatch("GET")

            def do_POST(self) -> None:  # noqa: N802
                self._dispatch("POST")

            def _dispatch(self, method: str) -> None:
                if not self._authorised():
                    self._send(401, {"error": "unauthorized"})
                    return
                try:
                    body = self._read_body() if method == "POST" else {}
                    result = service.handle(method, self.path.split("?")[0], body)
                    self._send(200, result)
                except LocalServiceError as error:
                    self._send(error.status, {"error": error.message})
                except Exception as error:  # noqa: BLE001 - never crash the service
                    self._send(500, {"error": str(error)[:200]})

        return Handler

    def serve_forever(self, host: str = "127.0.0.1", port: int = DEFAULT_PORT) -> None:
        self._server = ThreadingHTTPServer((host, port), self._handler())
        self._server.serve_forever()

    def start_background(self, host: str = "127.0.0.1", port: int = DEFAULT_PORT) -> int:
        """Starts the service on a background thread and returns the bound port."""
        self._server = ThreadingHTTPServer((host, port), self._handler())
        bound = self._server.server_address[1]
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return int(bound)

    def stop_background(self) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
            self._server = None
