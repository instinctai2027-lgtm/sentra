"""Authenticated, narrow command channel to the dashboard.

The dashboard can only send the fixed command vocabulary below. There is no
shell, no arbitrary path and no free-form payload execution.
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

from . import __version__
from .config import AgentConfig
from .state import StateStore

COMMANDS = {"start_session", "stop_session", "update_config", "ping", "enter_exam", "exit_exam"}


class SyncError(Exception):
    pass


class SyncClient:
    def __init__(self, config: AgentConfig, store: StateStore, engine, server_url: str | None = None,
                 timeout: float = 10.0):
        self.config = config
        self.store = store
        self.engine = engine
        self.server_url = (server_url or config.server_url).rstrip("/")
        self.timeout = timeout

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
        body = {"status": self.engine.status(), "version": __version__, "acks": self._pending_acks()}
        response = self._post("/api/agent/sync", body)
        self._pending_acks(clear=True)
        results = []
        for command in response.get("commands", []):
            results.append(self._execute(command))
        return results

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
            if stop_after and time.time() - started > stop_after:
                return
            time.sleep(backoff)
