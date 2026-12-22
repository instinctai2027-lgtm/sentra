"""Windows Firewall enforcement with an exact, reversible baseline."""

from __future__ import annotations

import ipaddress
import sys

RULE_PREFIX = "SL-"
DOH_IPS = [
    "8.8.8.8", "8.8.4.4", "1.1.1.1", "1.0.0.1", "9.9.9.9", "149.112.112.112",
    "94.140.14.14", "94.140.15.15", "208.67.222.222", "208.67.220.220",
]


class Firewall:
    def __init__(self, runner, store=None):
        self.runner = runner
        self.store = store

    # --- baseline -------------------------------------------------------
    def snapshot(self) -> dict:
        code, output = self.runner.run(["netsh", "advfirewall", "show", "allprofiles"])
        baseline = {"firewallPolicy": {}, "raw": output[:4000], "capturedAt": None}
        for line in output.splitlines():
            if "Firewall Policy" in line and "," in line:
                # e.g. "Firewall Policy   BlockInbound,BlockOutbound"
                profile = "all"
                if "Profile Settings" in output:
                    profile = "all"
                baseline["firewallPolicy"][profile] = line.split()[-1]
        if self.store:
            self.store.set_json("firewall.baseline", baseline)
        return baseline

    def apply(self, allow_ips: list[str], allow_programs: list[str], block_quic: bool = True) -> list[list[str]]:
        commands: list[list[str]] = []
        if not self.store or not self.store.get_json("firewall.baseline"):
            self.snapshot()

        commands.append(["netsh", "advfirewall", "set", "allprofiles", "firewallpolicy", "blockinbound,blockoutbound"])
        self._delete_our_rules()
        commands.append(self._add_rule("SL-ALLOW-LOOPBACK", "remoteip=127.0.0.0/8,::1"))
        for program in allow_programs:
            commands.append(self._add_rule(f"SL-ALLOW-PROGRAM-{abs(hash(program)) % 10**6}", f'program="{program}"'))
        for ip in self._valid_ips(allow_ips):
            commands.append(self._add_rule(f"SL-ALLOW-IP-{ip.replace(':', '_')}", f"remoteip={ip}"))
        if block_quic:
            commands.append(
                ["netsh", "advfirewall", "firewall", "add", "rule", "name=SL-BLOCK-QUIC",
                 "dir=out", "action=block", "protocol=udp", "remoteport=443"]
            )
        for ip in DOH_IPS:
            commands.append(
                ["netsh", "advfirewall", "firewall", "add", "rule", f"name=SL-BLOCK-DOH-{ip}",
                 "dir=out", "action=block", "remoteip=" + ip]
            )
        # DNS leaves this machine through the filter and nothing else. A blanket block on
        # port 53 also cut the filter's own upstream lookups, which is what took the
        # machine's name resolution down with it; the filter's own process is allowed and
        # the default block policy covers every other program.
        filter_program = sys.executable
        for protocol in ("udp", "tcp"):
            commands.append(
                ["netsh", "advfirewall", "firewall", "add", "rule",
                 f"name=SL-ALLOW-DNS-FILTER-{protocol}", "dir=out", "action=allow",
                 f"protocol={protocol}", "remoteport=53", f'program="{filter_program}"']
            )
        commands.append(
            ["netsh", "advfirewall", "firewall", "add", "rule", "name=SL-BLOCK-DOT-OUT",
             "dir=out", "action=block", "protocol=tcp", "remoteport=853"]
        )
        commands.append(
            ["netsh", "advfirewall", "firewall", "add", "rule", "name=SL-ALLOW-DNS-LOCAL",
             "dir=out", "action=allow", "protocol=udp", "remoteport=53", "remoteip=127.0.0.1"]
        )

        results = [self.runner.run(command) for command in commands]
        if self.store:
            self.store.set_json("firewall.applied", {"ips": allow_ips, "programs": allow_programs})
        failures = [r for r in results if r[0] != 0]
        if failures:
            raise RuntimeError(f"firewall apply failed: {failures[0][1][:300]}")
        return commands

    def restore(self) -> bool:
        self._delete_our_rules()
        baseline = self.store.get_json("firewall.baseline") if self.store else None
        policy = (baseline or {}).get("firewallPolicy", {}).get("all", "BlockInbound,AllowOutbound")
        self.runner.run(["netsh", "advfirewall", "set", "allprofiles", "firewallpolicy", policy])
        self.runner.run(["netsh", "advfirewall", "set", "allprofiles", "state", "on"])
        if self.store:
            self.store.set_json("firewall.applied", None)
        return True

    def verify(self) -> dict:
        code, output = self.runner.run(["netsh", "advfirewall", "show", "allprofiles"])
        blocked = "BlockOutbound" in output
        rules = output.count(RULE_PREFIX)
        return {"active": bool(blocked and code == 0), "profile": "all", "ruleCount": rules}

    def _add_rule(self, name: str, extra: str) -> list[str]:
        return ["netsh", "advfirewall", "firewall", "add", "rule", f"name={name}", "dir=out", "action=allow", extra]

    def _delete_our_rules(self) -> None:
        # netsh does not accept a wildcard in name=, so the old delete silently matched
        # nothing and our rules piled up session after session. PowerShell's cmdlets do
        # take a wildcard on -DisplayName.
        self.runner.run([
            "powershell", "-NoProfile", "-NonInteractive", "-Command",
            f"Get-NetFirewallRule -DisplayName '{RULE_PREFIX}*' -ErrorAction SilentlyContinue "
            "| Remove-NetFirewallRule",
        ])

    @staticmethod
    def _valid_ips(ips: list[str]) -> list[str]:
        valid: list[str] = []
        for ip in ips:
            try:
                address = ipaddress.ip_address(ip)
            except ValueError:
                continue
            if address.is_loopback or address.is_multicast:
                continue
            valid.append(str(address))
        return sorted(set(valid))
