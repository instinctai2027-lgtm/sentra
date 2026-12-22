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
import os
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable

from . import __version__
from .engine import PrivilegeError

DEFAULT_PORT = 8766
SERVICE_NAME = "sentra-service"
LOCAL_TOKEN_HEADER = "x-sentra-local-token"


class LocalServiceError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


class LocalService:
    """Thin, explicit API over the enforcement engine. No free-form commands."""

    def __init__(self, engine, store, token: str, config: Any = None, library=None, monitor=None,
                 tutor_url: str = "http://127.0.0.1:8765", bank=None, profile=None, provisioner=None,
                 app_version: str = "unknown", ai_settings=None):
        self.engine = engine
        # Which shell build started this service: a second window uses it to tell its own
        # sidecar apart from a leftover process still holding the port.
        self.app_version = app_version
        # Local model or the student's own hosted key: his choice, stored beside his data.
        self.ai_settings = ai_settings
        self.started_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
        self.store = store
        self.token = token
        self.config = config
        # The curriculum lives on the laptop now: the app reads its own copy, not the website.
        self.library = library
        self.monitor = monitor
        # The question bank is local SQLite as well: exams are set and marked with no network.
        self.bank = bank
        # His account lives on the laptop: the app has to work with no website at all.
        self.profile = profile
        # First-run AI setup: Ollama and the model are fetched by the app, not by hand.
        self.provisioner = provisioner
        self.tutor_url = tutor_url
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    # ------------------------------------------------------------------ routes
    def health(self) -> dict:
        # A window that finds this port already open needs to know what is answering on
        # it: the name, the pid, the build and the start time settle that in one request.
        port = None
        if self._server is not None:
            port = self._server.server_address[1]
        return {
            "ok": True,
            "service": SERVICE_NAME,
            "pid": os.getpid(),
            "port": port,
            "version": __version__,
            "appVersion": self.app_version,
            "startedAt": self.started_at,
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

    def curriculum(self, subject: str | None = None) -> dict:
        if self.library is None:
            return {"subjects": [], "documents": [], "units": [], "counts": {"documents": 0, "units": 0},
                    "note": "no curriculum imported"}
        return {
            "subjects": self.library.subjects(),
            "documents": self.library.documents(),
            "units": self.library.units(subject=subject),
            "counts": self.library.count(),
        }

    def performance(self) -> dict:
        if self.monitor is None:
            raise LocalServiceError(503, "performance_unavailable")
        self.monitor.sample()
        return self.monitor.snapshot()

    def senna(self, body: dict) -> dict:
        """The window's question to the local tutor, signed here so the token never
        leaves the laptop and the tutor's exam refusal is passed through unchanged."""
        import json as _json
        import urllib.error
        import urllib.request
        import uuid as _uuid
        from datetime import datetime, timedelta, timezone

        from .authz import sign

        question = str(body.get("question") or "").strip()[:2000]
        if not question:
            raise LocalServiceError(400, "empty question")
        session = self.store.active_session()
        expires = datetime.now(timezone.utc) + timedelta(minutes=2)
        token = {
            "sessionId": session.id if session else "senna-screen",
            "kind": "tutor",
            "nonce": str(_uuid.uuid4()),
            "expiresAt": expires.isoformat(timespec="seconds"),
        }
        token["signature"] = sign(self.config.signing_key, token)
        request = urllib.request.Request(
            f"{self.tutor_url}/ask",
            data=_json.dumps({"question": question, "token": token,
                              "sessionId": session.id if session else None}).encode(),
            headers={"content-type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=90) as response:
                return _json.loads(response.read().decode() or "{}")
        except urllib.error.HTTPError as error:
            detail = error.read().decode(errors="replace")
            try:
                parsed = _json.loads(detail or "{}")
            except _json.JSONDecodeError:
                parsed = {"error": detail[:200]}
            parsed["status"] = error.code
            return parsed
        except Exception as error:  # noqa: BLE001 - tutor down is a normal state
            raise LocalServiceError(503, f"tutor_unreachable: {error}"[:200])

    def tutor_state(self) -> dict:
        import json as _json
        import urllib.request

        try:
            with urllib.request.urlopen(f"{self.tutor_url}/health", timeout=1.5) as response:
                return _json.loads(response.read().decode() or "{}")
        except Exception:  # noqa: BLE001
            return {"ok": False, "modelAvailable": False, "model": None, "chunks": 0}

    # -------------------------------------------------------------------- exams
    def _require_bank(self):
        if self.bank is None:
            raise LocalServiceError(503, "question_bank_unavailable")
        return self.bank

    def exam_state(self) -> dict:
        bank = self._require_bank()
        return {
            "bank": bank.summary(),
            "open": bank.open_attempt(),
            "attempts": bank.attempts(10),
            "examActive": (self.store.get("mode") or "") == "EXAM_MODE",
        }

    def start_exam(self, body: dict) -> dict:
        """Sets a paper and locks the laptop for it.

        The paper comes from the local bank only. The exam itself is what the lockdown
        exists for: no internet, no apps, and the tutor refuses for as long as the exam
        runs.
        """
        bank = self._require_bank()
        if not isinstance(body, dict):
            raise LocalServiceError(400, "body must be an object")
        subject = str(body.get("subject") or "").strip()
        if not subject:
            raise LocalServiceError(400, "subject is required")
        try:
            count = int(body.get("count") or 10)
            minutes = int(body.get("minutes") or 30)
        except (TypeError, ValueError):
            raise LocalServiceError(400, "count and minutes must be numbers")
        if not 1 <= count <= 50:
            raise LocalServiceError(400, "count out of range")
        if not 5 <= minutes <= 240:
            raise LocalServiceError(400, "minutes out of range")
        if (self.store.get("mode") or "") == "EXAM_MODE":
            raise LocalServiceError(409, "an exam is already running")
        if not bank.compose(subject, count):
            raise LocalServiceError(409, "no questions for this subject yet")
        session = self.store.active_session()
        if not session:
            self.engine.start({
                "category": subject,
                "plannedMinutes": minutes,
                "allowlist": [],
                "apps": [],
                "options": {},
            })
            session = self.store.active_session()
        self.engine.enter_exam()
        attempt = bank.start_attempt(subject, count, minutes=minutes, session_id=session.id if session else None)
        self.store.log("exam.started", f"Exam started: {attempt['total']} questions, {subject}",
                       session.id if session else None, {"attemptId": attempt["attemptId"], "subject": subject})
        return {"attempt": attempt, "mode": self.store.get("mode")}

    def submit_exam(self, body: dict) -> dict:
        bank = self._require_bank()
        if not isinstance(body, dict):
            raise LocalServiceError(400, "body must be an object")
        attempt_id = str(body.get("attemptId") or "").strip()
        if not attempt_id:
            raise LocalServiceError(400, "attemptId is required")
        answers = body.get("answers") or []
        if not isinstance(answers, list):
            raise LocalServiceError(400, "answers must be a list")
        try:
            review = bank.submit(attempt_id, answers, integrity=self._exam_integrity())
        except ValueError as error:
            raise LocalServiceError(409, str(error)[:200])
        session = self.store.active_session()
        if (self.store.get("mode") or "") == "EXAM_MODE":
            try:
                self.engine.finish_exam()
            except Exception as error:  # noqa: BLE001 - a finished paper must still be recorded
                self.store.log("exam.finish_failed", f"could not lift the lockdown: {error}"[:200])
        self.store.log("exam.submitted",
                       f"Exam submitted: {review['autoScore']} of {review['total']} marked automatically",
                       session.id if session else None,
                       {"attemptId": attempt_id, "autoScore": review["autoScore"],
                        "pendingMarking": review["pendingMarking"]})
        return review

    def mark_exam(self, body: dict) -> dict:
        bank = self._require_bank()
        if not isinstance(body, dict):
            raise LocalServiceError(400, "body must be an object")
        attempt_id = str(body.get("attemptId") or "").strip()
        item_id = str(body.get("itemId") or "").strip()
        if not attempt_id or not item_id:
            raise LocalServiceError(400, "attemptId and itemId are required")
        try:
            return bank.mark(attempt_id, item_id, bool(body.get("correct")))
        except ValueError as error:
            raise LocalServiceError(409, str(error)[:200])

    def add_question(self, body: dict) -> dict:
        """A question he writes himself, with his own answer. The only source of an
        answer the book did not print is him."""
        bank = self._require_bank()
        if not isinstance(body, dict):
            raise LocalServiceError(400, "body must be an object")
        try:
            result = bank.add_item(
                str(body.get("subject") or "").strip(),
                str(body.get("prompt") or ""),
                kind=str(body.get("kind") or "mcq"),
                choices=[str(choice) for choice in (body.get("choices") or [])],
                answer=body.get("answer"),
                source="manual",
            )
        except ValueError as error:
            raise LocalServiceError(400, str(error)[:200])
        self.store.log("exam.question_added", "Question added to the local bank", None, {"itemId": result["id"]})
        return result

    def report(self) -> dict:
        bank = self._require_bank()
        report = bank.report()
        report["curriculum"] = self.library.count() if self.library is not None else {"documents": 0, "units": 0}
        sessions = self.store.recent_sessions(20) if hasattr(self.store, "recent_sessions") else []
        report["sessions"] = sessions
        report["studyMinutes"] = sum(int(row.get("enforced_seconds") or 0) for row in sessions) // 60
        return report

    def _exam_integrity(self) -> dict:
        """What the exam saw: the tutor's refusals are counted, because an attempt to
        get an answer during a paper belongs on the result."""
        events = self.store.recent_events(200)
        refusals = [event for event in events if event.get("kind") == "exam.ai_attempt"]
        session = self.store.active_session()
        return {
            "aiRefusals": len(refusals),
            "lastRefusalAt": refusals[0]["ts"] if refusals else None,
            "sessionId": session.id if session else None,
        }

    # ------------------------------------------------------------------ profile
    def _require_profile(self):
        if self.profile is None:
            raise LocalServiceError(503, "profile_unavailable")
        return self.profile

    def profile_state(self) -> dict:
        profile = self._require_profile()
        return profile.status()

    def save_profile(self, body: dict) -> dict:
        profile = self._require_profile()
        try:
            saved = profile.save(body)
        except ValueError as error:
            raise LocalServiceError(400, str(error)[:200])
        self.store.log("profile.saved", f"Account set up on this laptop: {saved['name']}")
        return saved

    def activate(self, body: dict) -> dict:
        """An activation code is optional: it only matters when he later links this laptop
        to the console. The app runs on the local profile without one."""
        profile = self._require_profile()
        code = str((body or {}).get("code") or "")
        try:
            result = profile.activate(code)
        except ValueError as error:
            raise LocalServiceError(400, str(error)[:200])
        self.store.log("profile.activated", "Activation code stored on this laptop")
        return result

    def deactivate(self) -> dict:
        profile = self._require_profile()
        result = profile.deactivate()
        self.store.log("profile.deactivated", "Activation code removed")
        return result

    # ----------------------------------------------------------------------- ai
    def _require_provisioner(self):
        if self.provisioner is None:
            raise LocalServiceError(503, "ai_setup_unavailable")
        return self.provisioner

    def _require_ai_settings(self):
        if self.ai_settings is None:
            raise LocalServiceError(503, "ai_settings_unavailable")
        return self.ai_settings

    def ai_config_state(self) -> dict:
        settings = self._require_ai_settings()
        ready, reason = settings.ready()
        return {**settings.public(), "ready": ready, "reason": reason}

    def save_ai_config(self, body: dict) -> dict:
        settings = self._require_ai_settings()
        if not isinstance(body, dict):
            raise LocalServiceError(400, "body must be an object")
        mode = body.get("mode")
        if mode is not None and mode not in ("local", "hosted"):
            raise LocalServiceError(400, "mode must be local or hosted")
        saved = settings.save(
            mode=mode,
            base_url=body.get("baseUrl"),
            model=body.get("model"),
            api_key=body.get("apiKey"),
            clear_key=bool(body.get("clearKey")),
        )
        self.store.log("ai.config_saved", f"tutor source set to {saved['mode']}")
        ready, reason = settings.ready()
        return {**settings.public(), "ready": ready, "reason": reason}

    def test_ai_config(self) -> dict:
        """One tiny call to the provider, so a wrong key is caught here, not mid-answer."""
        from .tutor import HostedProvider

        settings = self._require_ai_settings()
        provider = HostedProvider(settings.load()["baseUrl"], settings.load()["apiKey"],
                                  settings.load()["model"])
        ok, reason = provider.ready()
        if not ok:
            return {"ok": False, "reason": reason, "message": "الإعدادات ناقصة."}
        result = provider.ask("قول كلمة واحدة: تمام", [])
        if "error" in result:
            return {"ok": False, "reason": result["error"], "message": result.get("message", "")}
        self.store.log("ai.hosted_ok", "the hosted provider answered a test question")
        return {"ok": True, "model": result.get("model"), "sample": (result.get("answer") or "")[:120]}

    def ai_state(self) -> dict:
        state = self._require_provisioner().state()
        state["tutor"] = self.tutor_state()
        if self.ai_settings is not None:
            settings = self.ai_settings.public()
            ready, reason = self.ai_settings.ready()
            state["config"] = {**settings, "ready": ready, "reason": reason}
            if settings["mode"] == "hosted":
                # A hosted key means there is nothing to install on this laptop.
                state["phase"] = "hosted" if ready else "hosted_needs_setup"
                state["reason"] = (
                    f"بتستخدم مزوّد خارجي بمفتاحك ({settings['model'] or 'من غير موديل'})."
                    if ready else "اخترت المزوّد الخارجي، بس الإعدادات ناقصة."
                )
        return state

    def ai_start(self) -> dict:
        provisioner = self._require_provisioner()
        state = provisioner.state()
        if state["phase"] in ("ready",):
            return self.ai_state()
        self.store.log("ai.provision_started", "AI setup started from the app")
        provisioner.start()
        # A snapshot, not a probe: the request that starts the download must answer at once.
        return {**provisioner.snapshot(), "tutor": self.tutor_state()}

    def ai_cancel(self) -> dict:
        provisioner = self._require_provisioner()
        provisioner.cancel()
        self.store.log("ai.provision_cancelled", "AI setup cancelled from the app")
        return {**provisioner.snapshot(), "tutor": self.tutor_state()}

    def handle(self, method: str, path: str, body: dict, query: dict | None = None) -> dict:
        query = query or {}
        if method == "GET" and path == "/health":
            return self.health()
        if method == "GET" and path == "/curriculum":
            return self.curriculum(query.get("subject"))
        if method == "GET" and path == "/performance":
            return self.performance()
        if method == "GET" and path == "/senna":
            return {"tutor": self.tutor_state(), "examActive": (self.store.get("mode") or "") == "EXAM_MODE"}
        if method == "POST" and path == "/senna/ask":
            return self.senna(body)
        if method == "GET" and path == "/session":
            return self.session()
        if method == "GET" and path == "/events":
            return self.events()
        if method == "POST" and path == "/session/start":
            return self.start(body)
        if method == "POST" and path == "/session/stop":
            return self.stop(body)
        if method == "GET" and path == "/ai":
            return self.ai_state()
        if method == "POST" and path == "/ai/start":
            return self.ai_start()
        if method == "POST" and path == "/ai/cancel":
            return self.ai_cancel()
        if method == "GET" and path == "/ai/config":
            return self.ai_config_state()
        if method == "POST" and path == "/ai/config":
            return self.save_ai_config(body)
        if method == "POST" and path == "/ai/test":
            return self.test_ai_config()
        if method == "GET" and path == "/profile":
            return self.profile_state()
        if method == "POST" and path == "/profile":
            return self.save_profile(body)
        if method == "POST" and path == "/activation":
            return self.activate(body)
        if method == "POST" and path == "/activation/remove":
            return self.deactivate()
        if method == "GET" and path == "/exams":
            return self.exam_state()
        if method == "POST" and path == "/exams/start":
            return self.start_exam(body)
        if method == "POST" and path == "/exams/submit":
            return self.submit_exam(body)
        if method == "POST" and path == "/exams/mark":
            return self.mark_exam(body)
        if method == "POST" and path == "/questions":
            return self.add_question(body)
        if method == "GET" and path == "/report":
            return self.report()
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

            # The window is a webview: it runs on tauri.localhost, sends a custom header,
            # so the browser asks with OPTIONS first. Answering 501 there is what made a
            # healthy service look like "Failed to fetch" on his laptop.
            ALLOWED_ORIGINS = {
                "http://tauri.localhost",
                "https://tauri.localhost",
                "tauri://localhost",
                "http://localhost:1420",
            }

            def _cors(self) -> None:
                origin = self.headers.get("Origin", "")
                if origin in self.ALLOWED_ORIGINS:
                    self.send_header("Access-Control-Allow-Origin", origin)
                    self.send_header("Vary", "Origin")
                # Chrome's private network access asks before a page may call loopback.
                if self.headers.get("Access-Control-Request-Private-Network") == "true":
                    self.send_header("Access-Control-Allow-Private-Network", "true")

            def do_OPTIONS(self) -> None:  # noqa: N802 - http.server naming
                # No token on a preflight: the browser never sends custom headers there.
                self.send_response(204)
                self._cors()
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header(
                    "Access-Control-Allow-Headers", f"content-type, {LOCAL_TOKEN_HEADER}"
                )
                self.send_header("Access-Control-Max-Age", "600")
                self.send_header("content-length", "0")
                self.end_headers()

            def _send(self, status: int, payload: dict) -> None:
                data = json.dumps(payload).encode()
                self.send_response(status)
                self._cors()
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
                    raw_path, _, raw_query = self.path.partition("?")
                    query = {}
                    for pair in raw_query.split("&"):
                        if "=" in pair:
                            key, _, value = pair.partition("=")
                            query[key] = value
                    result = service.handle(method, raw_path, body, query)
                    self._send(200, result)
                except LocalServiceError as error:
                    self._send(error.status, {"error": error.message})
                except PrivilegeError as error:
                    # The window turns this into "run as administrator", not a red blob.
                    self._send(409, {"error": str(error), "code": "needs_admin"})
                except Exception as error:  # noqa: BLE001 - never crash the service
                    self._send(500, {"error": str(error)[:200]})

        return Handler

    def _start_heartbeat(self, interval: float = 5.0) -> None:
        """Ends a session when its time is up, even if no window is open.

        The engine only advances when someone asks it to, and the desktop window cannot
        be the only thing asking: a session that nobody watches would run forever.
        """
        def beat() -> None:
            while True:
                try:
                    self.engine.tick()
                except Exception as error:  # noqa: BLE001 - a bad tick must not stop the beat
                    try:
                        self.store.log("service.tick_failed", str(error)[:300])
                    except Exception:  # noqa: BLE001
                        pass
                time.sleep(interval)

        threading.Thread(target=beat, name="sentra-heartbeat", daemon=True).start()

    def serve_forever(self, host: str = "127.0.0.1", port: int = DEFAULT_PORT) -> None:
        self._server = ThreadingHTTPServer((host, port), self._handler())
        self._start_heartbeat()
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
