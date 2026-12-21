from __future__ import annotations

import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

from study_lockdown.backends import AppGuard, BrowserPolicies, Firewall, RecordingRunner
from study_lockdown.config import AgentConfig
from study_lockdown.engine import EnforcementEngine
from study_lockdown.recovery import hash_code
from study_lockdown.state import StateStore


class StubDNS:
    def __init__(self):
        self.allowlist = None
        self.running = False
        self.blocked = 0
        self.allowed = 0
        self.resolved = {}
        self.port = 53

    def set_allowlist(self, allowlist):
        self.allowlist = allowlist

    def start(self):
        self.running = True

    def stop(self):
        self.running = False


class StubPolicies:
    def __init__(self):
        self.applied = False

    def apply(self, blocked, allowed):
        self.applied = True
        return {"browsers": ["chrome"], "applied": True}

    def restore(self):
        self.applied = False
        return True

    def verify(self):
        return {"browsers": ["chrome"], "applied": self.applied}


def make_engine(processes=None, recovery_code="AAAAA-BBBBB-CCCCC-DDDDD"):
    directory = Path(tempfile.mkdtemp(prefix="sl-test-"))
    store = StateStore(directory)
    salt, digest = hash_code(recovery_code)
    config = AgentConfig(signing_key="test-signing-key", recovery_salt=salt, recovery_hash=digest)
    runner = RecordingRunner()
    dns = StubDNS()
    firewall = Firewall(runner, store)
    policies = StubPolicies()
    appguard = AppGuard(runner, store, processes=processes or (lambda: []), dry_run=True)
    engine = EnforcementEngine(store, config, dns=dns, firewall=firewall, policies=policies, appguard=appguard)
    return engine, store, config, runner, dns, recovery_code


def payload(minutes=60, allow=("example.com",), apps=("code.exe",)):
    return {
        "category": "programming",
        "plannedMinutes": minutes,
        "deadlineAt": (datetime.now(timezone.utc) + timedelta(minutes=minutes)).isoformat(timespec="seconds"),
        "allowlist": [{"pattern": pattern, "kind": "exact"} for pattern in allow],
        "apps": [{"match": match, "name": match} for match in apps],
        "options": {"enforceApps": True, "blockQuic": True, "blockDoh": True, "allowSystemApps": True},
    }
