"""Points Windows' DNS at the local filter for the length of a session.

The filter only matters if the machine actually asks it. Before this, a session blocked
port 53 outbound and left Windows pointed at the router, so name resolution simply died
for every program — including the filter's own upstream lookups. That is how a session
took the whole internet down instead of filtering it.

This keeps the original servers, switches every IPv4 interface to 127.0.0.1, and puts
them back on restore. The baseline is written to the store first, so a crash mid-session
still leaves enough behind for recovery to restore the machine.
"""

from __future__ import annotations

import json

QUERY = (
    "Get-DnsClientServerAddress -AddressFamily IPv4 "
    "| Select-Object InterfaceIndex,InterfaceAlias,ServerAddresses "
    "| ConvertTo-Json -Compress"
)


class InterfaceDNS:
    def __init__(self, runner, store=None):
        self.runner = runner
        self.store = store

    # ------------------------------------------------------------------ snapshot
    def snapshot(self) -> list[dict]:
        code, output = self.runner.run([
            "powershell", "-NoProfile", "-NonInteractive", "-Command", QUERY,
        ])
        servers: list[dict] = []
        if code == 0 and output.strip():
            try:
                parsed = json.loads(output)
            except json.JSONDecodeError:
                parsed = []
            if isinstance(parsed, dict):
                parsed = [parsed]
            for item in parsed:
                index = item.get("InterfaceIndex")
                if index is None:
                    continue
                addresses = item.get("ServerAddresses") or []
                if isinstance(addresses, str):
                    addresses = [addresses]
                servers.append({
                    "index": int(index),
                    "alias": item.get("InterfaceAlias") or "",
                    "servers": [address for address in addresses if address],
                })
        if self.store:
            self.store.set_json("dns.baseline", servers)
        return servers

    # ------------------------------------------------------------------ apply
    def apply(self, server: str = "127.0.0.1") -> dict:
        baseline = self.snapshot()
        results = []
        for item in baseline:
            results.append(self.runner.run([
                "powershell", "-NoProfile", "-NonInteractive", "-Command",
                f"Set-DnsClientServerAddress -InterfaceIndex {item['index']} "
                f"-ServerAddresses {server}",
            ]))
        failures = [result for result in results if result[0] != 0]
        if self.store:
            self.store.log("dns.pointed", f"DNS on {len(baseline)} interface(s) now goes through the filter")
        return {"interfaces": len(baseline), "server": server, "failed": len(failures)}

    # ------------------------------------------------------------------ restore
    def restore(self) -> dict:
        baseline = self.store.get_json("dns.baseline") if self.store else None
        if baseline is None:
            return {"restored": False, "reason": "no baseline"}
        restored = 0
        for item in baseline:
            servers = item.get("servers") or []
            if servers:
                command = (
                    f"Set-DnsClientServerAddress -InterfaceIndex {item['index']} "
                    f"-ServerAddresses {','.join(servers)}"
                )
            else:
                # No static servers were set: hand the interface back to DHCP.
                command = f"Set-DnsClientServerAddress -InterfaceIndex {item['index']} -ResetServerAddresses"
            code, _ = self.runner.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", command])
            if code == 0:
                restored += 1
        if self.store:
            self.store.set_json("dns.baseline", None)
            self.store.log("dns.restored", f"DNS restored on {restored} interface(s)")
        return {"restored": True, "interfaces": restored}
