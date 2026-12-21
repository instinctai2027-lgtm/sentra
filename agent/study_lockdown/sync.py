"""Authenticated, narrow command channel to the dashboard.

The dashboard can only send the fixed command vocabulary below. There is no
shell, no arbitrary path and no free-form payload execution.
"""

from __future__ import annotations

import json
import time
import urllib.error
from pathlib import Path

import urllib.parse
import urllib.request
from datetime import datetime, timezone

from . import __version__
from .classifier import ContentClassifier
from .config import AgentConfig, data_dir
from .state import StateStore

COMMANDS = {"start_session", "stop_session", "update_config", "ping", "enter_exam", "exit_exam", "classify_file", "ask_tutor"}


class SyncError(Exception):
    pass


class SyncClient:
    def __init__(self, config: AgentConfig, store: StateStore, engine, server_url: str | None = None,
                 timeout: float = 10.0, ollama=None):
        self.config = config
        self.store = store
        self.engine = engine
        self.server_url = (server_url or config.server_url).rstrip("/")
        self.timeout = timeout
        self.ollama = ollama

    # ------------------------------------------------------------------ http
    def _post(self, path: str, body: dict, auth: bool = True) -> dict:
        request = urllib.request.Request(
            f"{self.server_url}{path}",
            data=json.dumps(body).encode(),
            headers={"content-type": "application/json", "user-agent": f"study-lockdown/{__version__}"},
            method="POST",
        )
        if auth:
            request.add_header("authorization", f"Bearer {self.config.agent_id}.{self.config.token}")
        with urllib.request.urlopen(request, timeout=self.timeout) as response:
            return json.loads(response.read().decode() or "{}")

    def _headers(self) -> dict:
        return {
            "authorization": f"Bearer {self.config.agent_id}.{self.config.token}",
            "user-agent": f"study-lockdown/{__version__}",
        }

    # ---------------------------------------------------------------- enroll
    def enroll(self, code: str, name: str) -> dict:
        data = self._post(
            "/api/agent/enroll",
            {"code": code, "name": name, "platform": self.config.platform, "version": __version__},
            auth=False,
        )
        self.config.agent_id = data["agentId"]
        self.config.token = data["token"]
        self.config.signing_key = data.get("signingKey", "")
        self.config.device_name = name
        self.config.paired_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
        self.config.save()
        self.store.log("agent.paired", f"Paired as {name}")
        return data

    # ------------------------------------------------------------------ sync
    def sync_once(self) -> list[dict]:
        if not self.config.paired:
            raise SyncError("agent is not paired")
        status = self.engine.status()
        body = {"status": status, "version": __version__, "acks": self._pending_acks()}
        # The laptop's own event lines go up with the sync. During an exam this is how
        # a refused AI request reaches the dashboard and lands on the exam result.
        logs, cursor = self._pending_logs(status.get("sessionId"))
        body["logs"] = logs
        response = self._post("/api/agent/sync", body)
        # The cursor moves only after the server took the lines: a failed sync resends
        # them rather than dropping an integrity event on the floor.
        if cursor is not None:
            self.store.set("logs.cursor", str(cursor))
        self._pending_acks(clear=True)
        results = []
        for command in response.get("commands", []):
            results.append(self._execute(command))
        return results


    def _ask_tutor(self, payload: dict) -> dict:
        """A question from the Senna screen, answered by the laptop's own model.

        The dashboard cannot reach 127.0.0.1:8765, so the question travels down the
        same authenticated command channel as everything else and the answer travels
        back in the ack. The tutor still refuses during an exam: this method reports
        that refusal instead of working around it.
        """
        import json as _json
        import urllib.error
        import urllib.request
        import uuid as _uuid
        from datetime import datetime, timedelta, timezone

        from .authz import sign

        question = str(payload.get("question") or "").strip()[:2000]
        if not question:
            return {"error": "empty question"}
        session = self.store.active_session()
        expires = datetime.now(timezone.utc) + timedelta(minutes=2)
        token = {
            "sessionId": session.id if session else "senna-screen",
            "kind": "tutor",
            "nonce": str(_uuid.uuid4()),
            "expiresAt": expires.isoformat(timespec="seconds"),
        }
        token["signature"] = sign(self.config.signing_key, token)
        body = {
            "question": question,
            "token": token,
            "sessionId": session.id if session else None,
            "subject": payload.get("subject"),
        }
        request = urllib.request.Request(
            "http://127.0.0.1:8765/ask",
            data=_json.dumps(body).encode(),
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
            return {"error": "tutor_unreachable", "message": str(error)[:200]}

    def _pending_logs(self, session_id: str | None = None) -> tuple[list[dict], int | None]:
        cursor = int(self.store.get("logs.cursor", "0") or 0)
        rows = self.store.events_since(cursor, limit=40)
        if not rows:
            return [], None
        payload = []
        for row in rows:
            payload.append({
                "ts": row.get("ts"),
                "kind": row.get("kind"),
                "message": row.get("message"),
                "sessionId": session_id,
                "data": row.get("data") or {},
            })
        return payload, max(row["id"] for row in rows)

    def _pending_acks(self, clear: bool = False) -> list[dict]:
        acks = self.store.get_json("sync.acks", []) or []
        if clear:
            self.store.set_json("sync.acks", [])
        return acks

    def ack(self, command_id: str, ok: bool, result: dict | None = None, error: str | None = None) -> None:
        acks = self.store.get_json("sync.acks", []) or []
        acks.append({"id": command_id, "ok": ok, "result": result or {}, "error": error})
        self.store.set_json("sync.acks", acks[-20:])

    def _execute(self, command: dict) -> dict:
        command_type = command.get("type")
        payload = command.get("payload") or {}
        if command_type not in COMMANDS:
            self.ack(command["id"], False, error="unknown command")
            return {"id": command["id"], "ok": False}
        try:
            if command_type == "start_session":
                result = self.engine.start(payload)
            elif command_type == "stop_session":
                result = self.engine.stop_authorized(payload)
            elif command_type == "update_config":
                result = self._update_config(payload)
            elif command_type == "enter_exam":
                result = self.engine.enter_exam()
            elif command_type == "classify_file":
                result = self._classify_file(payload)
            elif command_type == "ask_tutor":
                result = self._ask_tutor(payload)
            elif command_type == "exit_exam":
                result = self.engine.exit_exam()
            else:
                result = {"pong": True, "status": self.engine.status()}
            self.ack(command["id"], True, result)
            return {"id": command["id"], "ok": True, "result": result}
        except Exception as error:  # noqa: BLE001 - report, never crash the loop
            self.ack(command["id"], False, error=str(error))
            self.store.log("command.failed", f"{command_type}: {error}")
            return {"id": command["id"], "ok": False, "error": str(error)}

    def _fetch_file(self, file_id: str) -> tuple[bytes, str]:
        """Reads a quarantined file with the agent token. The server only serves pending files."""
        url = f"{self.server_url}/api/agent/files?id={file_id}"
        request = urllib.request.Request(url, headers=self._headers())
        with urllib.request.urlopen(request, timeout=60) as response:
            name = urllib.parse.unquote(response.headers.get("x-file-name") or "file")
            return response.read(), name

    def _classify_file(self, payload: dict) -> dict:
        """Runs the content check locally and returns the verdict the server stores."""
        file_id = str(payload.get("fileId") or "")
        if not file_id:
            return {"study": False, "modelOffline": True, "reasonAr": "ملف غير معروف."}
        try:
            data, name = self._fetch_file(file_id)
        except Exception as error:  # noqa: BLE001 - a fetch failure must hold the file, never approve it
            self.store.log("file.fetch_failed", f"{file_id}: {error}")
            return {"study": False, "modelOffline": True,
                    "reasonAr": "الملف محتجز: تعذر تنزيله على اللابتوب."}

        target_dir = data_dir() / "study-files" / "incoming"
        target_dir.mkdir(parents=True, exist_ok=True)
        safe = Path(name).name or "file"
        path = target_dir / f"{file_id}-{safe}"
        path.write_bytes(data)

        classifier = ContentClassifier(self.ollama or OllamaClient())
        verdict = classifier.classify_file(path)
        verdict["fileId"] = file_id
        self.store.log("file.classified", f"{safe}: study={verdict.get('study')} kind={verdict.get('kind')}")
        return verdict

    def _refresh_adblock_if_due(self) -> None:
        """Keeps the lists fresh on a schedule, from the loop that already runs."""
        blocklists = getattr(self.engine, "blocklists", None)
        if blocklists is None or not self.engine.adblock_enabled():
            return
        if not blocklists.due():
            return
        result = self.engine.apply_adblock()
        self.store.log("adblock.refreshed", f"Lists refreshed: {result.get('domainsBlocked', 0)} domains")

    def _update_config(self, payload: dict) -> dict:
        if "adblock" in payload:
            result = self.engine.set_adblock(bool(payload["adblock"]))
            if not self.store.active_session():
                return {"updated": True, "adblock": result}
        session = self.store.active_session()
        if not session:
            return {"updated": False, "reason": "no_active_session"}
        current = self.store.get_json("session.config") or {}
        current.update({key: payload[key] for key in ("allowlist", "apps", "options") if key in payload})
        self.store.set_json("session.config", current)
        from .domain import Allowlist  # local import keeps module import cheap

        self.engine._apply(  # noqa: SLF001 - deliberate: same object owns enforcement
            Allowlist(current.get("allowlist") or []),
            current.get("apps") or [],
            current.get("options") or {},
        )
        return {"updated": True, "adblock": self.engine.adblock_status()}

    def run(self, interval: int = 5, stop_after: int | None = None) -> None:
        started = time.time()
        backoff = interval
        while True:
            try:
                self.sync_once()
                backoff = interval
            except (urllib.error.URLError, TimeoutError, OSError) as error:
                backoff = min(60, backoff * 2)
                self.store.log("sync.offline", f"Dashboard unreachable: {error}")
            except SyncError:
                raise
            try:
                self.engine.tick()
            except Exception as error:  # noqa: BLE001
                self.store.log("tick.failed", str(error))
            try:
                self._refresh_adblock_if_due()
            except Exception as error:  # noqa: BLE001 - a refresh must never stop the loop
                self.store.log("adblock.refresh_failed", str(error))
            if stop_after and time.time() - started > stop_after:
                return
            time.sleep(backoff)
