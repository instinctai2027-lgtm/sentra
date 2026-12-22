"""Authoritative session engine: the laptop follows this, never the dashboard."""

from __future__ import annotations

import json
import time
from datetime import datetime
from typing import Any

from . import __version__
from .authz import AuthorizationError, verify as verify_authorization
from .clock import HighWaterClock
from .domain import Allowlist
from .recovery import verify_code
from .privileges import elevation_hint, is_elevated
from .state import Session, StateStore, iso, utcnow

DEFAULT_BLOCKED_URLS = [
    "youtube.com", "facebook.com", "instagram.com", "tiktok.com", "x.com", "twitter.com",
    "reddit.com", "netflix.com", "twitch.tv", "discord.com", "web.telegram.org",
    "open.spotify.com", "9gag.com", "pinterest.com",
]

MODES = ("NORMAL_MODE", "STUDY_MODE", "EXAM_MODE", "SCHEDULED_EXIT", "ACHIEVEMENT_EXIT", "EMERGENCY_RECOVERY")


class EngineError(Exception):
    pass


class PrivilegeError(EngineError):
    """The session needs rights this process does not have."""


class EnforcementEngine:
    def __init__(self, store: StateStore, config, *, dns, firewall, policies, appguard,
                 clock: HighWaterClock | None = None, dry_run: bool = False,
                 blocklists=None, hosts=None, require_elevation: bool = False,
                 interface_dns=None):
        self.store = store
        self.config = config
        self.dns = dns
        self.firewall = firewall
        self.policies = policies
        self.appguard = appguard
        self.clock = clock or HighWaterClock(store)
        self.dry_run = dry_run
        # Only the real service asks for this: tests and the simulated stack never do.
        self.require_elevation = require_elevation
        # Without this the filter is a server nobody asks: Windows keeps using the router.
        self.interface_dns = interface_dns
        self.blocklists = blocklists
        self.hosts = hosts
        self.last_error: str | None = None
        self.started_monotonic = time.monotonic()
        self._last_app_tick = 0.0
        self._last_ip_refresh = 0.0

    # --------------------------------------------------------------- ad block
    def adblock_enabled(self) -> bool:
        return (self.store.get("adblock.enabled", "0") or "0") == "1"

    def set_adblock(self, enabled: bool) -> dict:
        """The dashboard toggle. On applies immediately, off restores the hosts file."""
        self.store.set("adblock.enabled", "1" if enabled else "0")
        return self.apply_adblock() if enabled else self.remove_adblock()

    def apply_adblock(self, allowlist: Allowlist | None = None) -> dict:
        """Always-on blocking: works outside a study session, never inside the allowlist."""
        if self.blocklists is None or self.hosts is None:
            return {"applied": False, "reason": "adblock_unavailable"}
        if not self.adblock_enabled():
            return {"applied": False, "reason": "disabled"}
        refresh = self.blocklists.refresh()
        allowed = set(allowlist.patterns()) if allowlist else set(self._allowlist_patterns())
        domains = self.blocklists.domains(allowed)
        result = self.hosts.apply(domains)
        stats = self.blocklists.stats(allowed)
        stats["domainsBlocked"] = result["domains"]
        stats["appliedAt"] = iso(utcnow())
        self.store.set_json("adblock.stats", stats)
        self.store.log("adblock.applied", f"Blocking {result['domains']} ad and tracker domains")
        return {"applied": True, **stats, "refresh": refresh}

    def remove_adblock(self) -> dict:
        if self.hosts is None:
            return {"applied": False, "reason": "adblock_unavailable"}
        result = self.hosts.restore()
        self.store.set_json("adblock.stats", {"domainsBlocked": 0, "lists": [], "restoredAt": iso(utcnow())})
        self.store.log("adblock.removed", "Ad blocking removed and hosts file restored")
        return {"applied": False, **result}

    def adblock_status(self) -> dict:
        stats = self.store.get_json("adblock.stats") or {}
        return {"enabled": self.adblock_enabled(), **stats}

    def _allowlist_patterns(self) -> list[str]:
        config = self.store.get_json("session.config") or {}
        return [rule.get("pattern", "") for rule in config.get("allowlist", []) if rule.get("pattern")]

    # ------------------------------------------------------------------ start
    def start(self, payload: dict) -> dict:
        if self.store.active_session():
            raise EngineError("a session is already active")
        # A session without elevation is a promise the app cannot keep: the firewall and
        # DNS commands fail with access denied, so the student is told they are locked in
        # while the network is wide open. Refuse now, with a message the window can show.
        if self.require_elevation and not is_elevated():
            raise PrivilegeError(elevation_hint())
        allowlist_payload = payload.get("allowlist") or []
        apps = payload.get("apps") or []
        options = payload.get("options") or {}
        allowlist = Allowlist(allowlist_payload)
        session = self.store.start_session(payload.get("category", "custom"), int(payload.get("plannedMinutes", 60)))
        if payload.get("deadlineAt"):
            deadline = datetime.fromisoformat(str(payload["deadlineAt"]))
            self.store.set_deadline(session.id, deadline)
            session.deadline_at = deadline

        self.store.set_json("session.config", {
            "sessionId": session.id,
            "allowlist": [{"pattern": rule.get("pattern", ""), "kind": rule.get("kind", "exact")} for rule in allowlist_payload],
            "apps": apps,
            "options": options,
        })
        self.store.set("mode", "STUDY_MODE")
        try:
            self._apply(allowlist, apps, options)
        except Exception as error:  # noqa: BLE001 - never leave a half-applied session
            self.last_error = str(error)
            self._restore_all()
            self.store.finish_session(session.id, "failed", f"apply_failed: {error}", 0)
            raise
        return {
            "sessionId": session.id,
            "startedAt": iso(session.started_at),
            "deadlineAt": iso(session.deadline_at),
            "verified": self.verify(),
        }

    def _apply(self, allowlist: Allowlist, apps: list[dict], options: dict) -> None:
        self.dns.set_allowlist(allowlist)
        if not self.dns.running:
            self.dns.start()
        patterns = [app.get("match", "") for app in apps if app.get("match")]
        self.appguard.set_allowlist(patterns, options.get("allowSystemApps", True))
        self.policies.apply(DEFAULT_BLOCKED_URLS, allowlist.patterns())
        ips = sorted({ip for values in self.dns.resolved.values() for ip in values})
        self.firewall.apply(ips, self._network_programs(patterns), options.get("blockQuic", True))
        if self.interface_dns is not None:
            self.interface_dns.apply()

    @staticmethod
    def _network_programs(patterns: list[str]) -> list[str]:
        return [pattern for pattern in patterns if pattern.lower().startswith("c:\\")]

    # ------------------------------------------------------------------- tick
    def tick(self) -> dict:
        session = self.store.active_session()
        if not session:
            return {"active": False}
        now = time.monotonic()
        effective, tamper = self.clock.observe()
        remaining = int((session.deadline_at - effective).total_seconds())

        if self.store.get_json("session.config") and now - self._last_ip_refresh > 20:
            self._last_ip_refresh = now
            self._refresh_ips()
        if now - self._last_app_tick > 2:
            self._last_app_tick = now
            self.appguard.tick()
        if remaining <= 0:
            self.end("scheduled", "scheduled_end")
            return {"active": False, "ended": "scheduled"}
        return {"active": True, "remainingSeconds": remaining, "clockTamper": tamper}

    def _refresh_ips(self) -> None:
        config = self.store.get_json("session.config") or {}
        allowlist = Allowlist(config.get("allowlist") or [])
        self.dns.set_allowlist(allowlist)
        ips = sorted({ip for values in self.dns.resolved.values() for ip in values})
        patterns = [app.get("match", "") for app in config.get("apps") or []]
        try:
            self.firewall.apply(ips, self._network_programs(patterns), True)
        except Exception as error:  # noqa: BLE001
            self.last_error = f"firewall refresh: {error}"

    # -------------------------------------------------------------------- end
    def end(self, kind: str, reason: str) -> dict:
        session = self.store.active_session()
        if not session:
            raise EngineError("no active session")
        effective, _ = self.clock.observe()
        elapsed = max(0, int((effective - session.started_at).total_seconds()))
        restored = self._restore_all()
        stats = {
            "blockedRequests": getattr(self.dns, "blocked", 0),
            "allowedRequests": getattr(self.dns, "allowed", 0),
            "blockedApps": self.appguard.killed[-20:],
            "adblock": self.adblock_status(),
            "restored": restored,
            "kind": kind,
        }
        status = "completed" if kind in ("scheduled", "exam") else "aborted"
        self.store.finish_session(session.id, status, reason, elapsed, stats)
        self.store.set_json("session.config", None)
        self.store.set("last_exit", kind)
        # A successful restore always returns the device to NORMAL_MODE; a failed one
        # keeps the exit mode visible so the failure cannot be missed.
        if restored:
            self.store.set("mode", "NORMAL_MODE")
        else:
            self.store.set("mode", "SCHEDULED_EXIT" if kind == "scheduled" else
                           "EMERGENCY_RECOVERY" if kind == "emergency" else "ACHIEVEMENT_EXIT")
        return {"sessionId": session.id, "enforcedSeconds": elapsed, "reason": reason,
                "restored": restored, "stats": stats}

    def _restore_then_reapply_adblock(self) -> dict | None:
        """Restores the original hosts file, then re-applies blocking at once.

        The user must never be left with ad blocking off after an emergency, so the
        re-apply uses the lists already on disk and never waits for the network.
        """
        if self.hosts is None:
            return None
        restored = self.hosts.restore()
        if not self.adblock_enabled() or self.blocklists is None:
            return restored
        allowed = set(self._allowlist_patterns())
        reapplied = self.hosts.apply(self.blocklists.domains(allowed))
        stats = self.blocklists.stats(allowed)
        stats["domainsBlocked"] = reapplied["domains"]
        stats["reappliedAfterRestore"] = True
        self.store.set_json("adblock.stats", stats)
        self.store.log("adblock.reapplied", f"Re-applied {reapplied['domains']} domains right after a restore")
        return {**restored, "reapplied": reapplied["domains"]}

    def _restore_all(self) -> bool:
        ok = True
        actions = (
            # Interface DNS first: the machine must be able to resolve names again even if
            # a firewall rule lingers for a moment.
            ("interface-dns", lambda: self.interface_dns.restore() if self.interface_dns else None),
            ("dns", lambda: self.dns.stop()),
            ("firewall", lambda: self.firewall.restore()),
            ("policies", lambda: self.policies.restore()),
            ("apps", lambda: setattr(self.appguard, "allowed_patterns", [])),
            ("adblock", self._restore_then_reapply_adblock),
        )
        for name, action in actions:
            try:
                action()
            except Exception as error:  # noqa: BLE001
                ok = False
                self.last_error = f"restore {name}: {error}"
                self.store.log("restore.failed", f"{name}: {error}")
        if ok:
            self.store.set("mode", "NORMAL_MODE")
        return ok

    # ------------------------------------------------------------- exit paths
    def stop_authorized(self, payload: dict) -> dict:
        session = self.store.active_session()
        if not session:
            raise EngineError("no active session")
        authorization = payload.get("authorization")
        if authorization:
            try:
                verify_authorization(self.config.signing_key, authorization, self.store)
            except AuthorizationError as error:
                raise EngineError(f"invalid authorization: {error}") from error
            return self.end(authorization["kind"], f"authorized:{authorization['kind']}")
        if payload.get("recoveryCode"):
            if not verify_code(str(payload["recoveryCode"]), self.config.recovery_salt, self.config.recovery_hash):
                raise EngineError("invalid recovery code")
            return self.end("emergency", "recovery_code")
        raise EngineError("stop requires an authorization or recovery code")

    def emergency(self, reason: str, note: str = "") -> dict:
        """Always available, never needs the network, never bricks Windows."""
        session = self.store.active_session()
        result = self.end("emergency", f"emergency:{reason}") if session else {"enforcedSeconds": 0, "reason": reason}
        self.store.log("exit.emergency", f"Emergency exit: {reason}", session.id if session else None, {"note": note})
        result["emergency"] = {"reason": reason, "note": note, "at": iso(utcnow())}
        return result

    # ------------------------------------------------------------ exam modes
    def enter_exam(self) -> dict:
        session = self.store.active_session()
        if not session:
            raise EngineError("no active session")
        self.store.update_session_status(session.id, "exam")
        self.store.set("mode", "EXAM_MODE")
        self.dns.set_allowlist(Allowlist([]))
        self.appguard.set_allowlist([])
        self.firewall.apply([], [], True)
        self.store.log("exam.entered", "Examination lockdown enabled", session.id)
        return {"mode": "EXAM_MODE", "internetBlocked": True}

    def exit_exam(self) -> dict:
        session = self.store.active_session()
        if not session:
            raise EngineError("no active session")
        self.store.update_session_status(session.id, "active")
        self.store.set("mode", "STUDY_MODE")
        config = self.store.get_json("session.config") or {}
        self._apply(Allowlist(config.get("allowlist") or []), config.get("apps") or [], config.get("options") or {})
        self.store.log("exam.exited", "Back to study mode", session.id)
        return {"mode": "STUDY_MODE"}

    def finish_exam(self) -> dict:
        """A submitted paper ends the session cleanly.

        The lockdown lifts because the exam is over, not because anyone talked their way
        out of it: the paper is recorded first, then the machine goes back to normal.
        """
        session = self.store.active_session()
        if not session:
            raise EngineError("no active session")
        return self.end("exam", "exam:submitted")

    # -------------------------------------------------------------- reporting
    def tutor_health(self) -> dict:
        """What the laptop's tutor says about itself, read locally and cheaply.

        The dashboard cannot reach 127.0.0.1:8765, so the Senna screen learns the
        tutor's state from here. A probe is cached for a few seconds: the sync loop
        runs often, and the tutor must not be hammered.
        """
        import time as _time
        import urllib.request

        now = _time.monotonic()
        cached = getattr(self, "_tutor_probe", None)
        if cached and now - cached[0] < 10:
            return cached[1]
        payload: dict = {"reachable": False, "model": None, "modelAvailable": False, "chunks": 0,
                         "allowance": None}
        try:
            with urllib.request.urlopen("http://127.0.0.1:8765/health", timeout=1.5) as response:
                data = json.loads(response.read().decode() or "{}")
            payload.update({
                "reachable": True,
                "model": data.get("model"),
                "modelAvailable": bool(data.get("modelAvailable")),
                "chunks": int(data.get("chunks") or 0),
                "allowance": data.get("offTopicAllowance"),
            })
        except Exception:  # noqa: BLE001 - a tutor that is down is a normal state, not an error
            payload["reachable"] = False
        self._tutor_probe = (now, payload)
        return payload

    def status(self) -> dict:
        session = self.store.active_session()
        remaining = None
        if session:
            effective, _ = self.clock.observe()
            remaining = int((session.deadline_at - effective).total_seconds())
        return {
            "mode": self.store.get("mode", "NORMAL_MODE"),
            "sessionId": session.id if session else None,
            "enforcing": bool(session),
            "category": session.category if session else None,
            "remainingSeconds": remaining,
            "deadlineAt": iso(session.deadline_at) if session else None,
            "firewall": self.firewall.verify(),
            "dns": {"active": getattr(self.dns, "running", False), "port": getattr(self.dns, "port", 0),
                    "blockedToday": getattr(self.dns, "blocked", 0)},
            "apps": self.appguard.status(),
            "policies": self.policies.verify(),
            "tutor": self.tutor_health(),
            "agentVersion": __version__,
            "uptimeSeconds": int(time.monotonic() - self.started_monotonic),
            "lastError": self.last_error,
            "verifiedAt": iso(utcnow()),
        }

    def verify(self) -> dict:
        firewall = self.firewall.verify()
        policies = self.policies.verify()
        dns = {"active": getattr(self.dns, "running", False)}
        ok = bool(firewall.get("active") and policies.get("applied") and dns["active"])
        return {"firewall": firewall, "policies": policies, "dns": dns, "ok": ok}

    # --------------------------------------------------------------- resume
    def resume(self) -> dict:
        """Called on service start: re-applies an unfinished session after a reboot."""
        session = self.store.active_session()
        if not session:
            self._restore_all()
            return {"resumed": False}
        effective, _ = self.clock.observe()
        if session.deadline_at <= effective:
            return {"resumed": False, "ended": self.end("scheduled", "scheduled_end_after_reboot")}
        config = self.store.get_json("session.config") or {}
        self._apply(Allowlist(config.get("allowlist") or []), config.get("apps") or [], config.get("options") or {})
        self.store.log("session.resumed", "Re-applied enforcement after restart", session.id)
        return {"resumed": True, "sessionId": session.id}
