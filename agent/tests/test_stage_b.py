"""Stage B: the parts that actually change the machine.

Three claims to prove here, because each one was a way the app could look like it worked
while enforcing nothing, or enforce something it should not:

* a session refuses to start without the rights to enforce it;
* our firewall rules are really deleted (netsh never understood the wildcard);
* DNS is pointed at the filter during a session and put back afterwards.
"""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from study_lockdown.backends import Firewall, InterfaceDNS
from study_lockdown.engine import PrivilegeError
from tests.helpers import make_engine, payload


class FakeRunner:
    """Records commands and answers PowerShell queries with canned JSON."""

    def __init__(self, baseline=None):
        self.calls = []
        self.baseline = baseline if baseline is not None else [
            {"InterfaceIndex": 4, "InterfaceAlias": "Wi-Fi", "ServerAddresses": ["192.168.1.1"]},
        ]

    def run(self, command):
        self.calls.append(list(command))
        joined = " ".join(command)
        if "Get-DnsClientServerAddress" in joined:
            return 0, json.dumps(self.baseline)
        return 0, ""


class ElevationTests(unittest.TestCase):
    def test_a_session_without_rights_is_refused(self):
        engine, store, *_ = make_engine()
        engine.require_elevation = True
        # is_elevated() is patched so the test does not depend on how CI runs.
        import study_lockdown.engine as module

        original = module.is_elevated
        module.is_elevated = lambda: False
        try:
            with self.assertRaises(PrivilegeError):
                engine.start(payload())
        finally:
            module.is_elevated = original
        # Nothing was half-applied: no session, and the mode was never switched on.
        self.assertFalse(store.active_session())
        self.assertNotEqual(store.get("mode"), "STUDY_MODE")

    def test_with_rights_the_session_starts(self):
        engine, store, *_ = make_engine()
        engine.require_elevation = True
        import study_lockdown.engine as module

        original = module.is_elevated
        module.is_elevated = lambda: True
        try:
            engine.start(payload())
        finally:
            module.is_elevated = original
        self.assertTrue(store.active_session())


class FirewallCleanupTests(unittest.TestCase):
    def test_our_rules_are_deleted_with_a_command_that_understands_the_wildcard(self):
        runner = FakeRunner()
        firewall = Firewall(runner)
        firewall._delete_our_rules()
        joined = " ".join(runner.calls[-1])
        self.assertIn("Get-NetFirewallRule", joined)
        self.assertIn("SL-*", joined)
        self.assertIn("Remove-NetFirewallRule", joined)

    def test_the_filter_may_reach_upstream_dns_and_nothing_else_may(self):
        runner = FakeRunner()
        firewall = Firewall(runner)
        firewall.apply([], [], block_quic=False)
        rules = [" ".join(call) for call in runner.calls]
        self.assertTrue(any("SL-ALLOW-DNS-FILTER-udp" in rule for rule in rules))
        # The blanket block that took the machine's own name resolution down is gone.
        self.assertFalse(any("SL-BLOCK-DNS-OUT" in rule for rule in rules))


class InterfaceDNSTests(unittest.TestCase):
    def test_a_session_points_dns_at_the_filter_and_restores_it(self):
        runner = FakeRunner()
        store = _MemoryStore()
        dns = InterfaceDNS(runner, store)
        dns.apply()
        joined = [" ".join(call) for call in runner.calls]
        self.assertTrue(any("Set-DnsClientServerAddress -InterfaceIndex 4 -ServerAddresses 127.0.0.1" in c for c in joined))
        self.assertEqual(store.get_json("dns.baseline")[0]["servers"], ["192.168.1.1"])

        runner.calls.clear()
        dns.restore()
        joined = [" ".join(call) for call in runner.calls]
        self.assertTrue(any("Set-DnsClientServerAddress -InterfaceIndex 4 -ServerAddresses 192.168.1.1" in c for c in joined))

    def test_an_interface_without_static_servers_goes_back_to_dhcp(self):
        runner = FakeRunner(baseline=[{"InterfaceIndex": 9, "InterfaceAlias": "Ethernet", "ServerAddresses": []}])
        store = _MemoryStore()
        dns = InterfaceDNS(runner, store)
        dns.apply()
        runner.calls.clear()
        dns.restore()
        joined = [" ".join(call) for call in runner.calls]
        self.assertTrue(any("-ResetServerAddresses" in c for c in joined))


class _MemoryStore:
    def __init__(self):
        self.json = {}
        self.logs = []

    def get_json(self, key):
        return self.json.get(key)

    def set_json(self, key, value):
        self.json[key] = value

    def log(self, *args, **kwargs):
        self.logs.append(args)


if __name__ == "__main__":
    unittest.main()
