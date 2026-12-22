"""Builds the enforcement stack for the current platform."""

from __future__ import annotations

import sys
from pathlib import Path

from .backends import (AppGuard, BrowserPolicies, DNSFilter, Firewall, HostsFile, InterfaceDNS,
                       RealRunner, RecordingRunner)
from .blocklists import BlocklistStore
from .config import data_dir
from .domain import Allowlist
from .engine import EnforcementEngine


def build_engine(store, config, *, simulate: bool = False) -> EnforcementEngine:
    windows = sys.platform == "win32" and not simulate
    runner = RealRunner() if windows else RecordingRunner()
    dns = DNSFilter(Allowlist([]), port=53 if windows else 5353)
    firewall = Firewall(runner, store)
    policies = BrowserPolicies(runner, store, data_dir(), windows=windows)
    appguard = AppGuard(runner, store, dry_run=not windows)
    root = data_dir()
    blocklists = BlocklistStore(root / "blocklists")
    hosts = HostsFile(store_dir=root)
    return EnforcementEngine(store, config, dns=dns, firewall=firewall, policies=policies,
                             appguard=appguard, dry_run=not windows,
                             blocklists=blocklists, hosts=hosts,
                             # The desktop service must not pretend to enforce.
                             require_elevation=windows,
                             interface_dns=InterfaceDNS(runner, store))
