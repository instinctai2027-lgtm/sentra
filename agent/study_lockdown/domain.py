"""Domain allowlist matching. Default deny: anything not matched is blocked."""

from __future__ import annotations

import ipaddress
import re

LABEL_RE = re.compile(r"^(?!-)[a-z0-9-]{1,63}(?<!-)$")
SECOND_LEVEL = {"co", "com", "net", "org", "gov", "edu", "ac", "or", "ne", "go", "nic"}
PUBLIC_SUFFIXES = {
    "com", "net", "org", "io", "co", "edu", "gov", "info", "biz", "dev", "app",
    "me", "tv", "xyz", "online", "site", "eg", "uk", "de", "us", "ru", "cn",
}


class DomainError(ValueError):
    pass


def normalize(value: str) -> tuple[str, str]:
    """Returns (pattern, kind) where kind is exact | suffix | ip."""
    if not isinstance(value, str):
        raise DomainError("domain must be a string")
    raw = value.strip().lower()
    if not raw:
        raise DomainError("empty domain")
    if raw.startswith("http://") or raw.startswith("https://"):
        raw = raw.split("://", 1)[1]
    raw = raw.split("/")[0].split("?")[0].split("#")[0]
    raw = re.sub(r":\d+$", "", raw).rstrip(".")
    if not raw:
        raise DomainError("empty domain")
    try:
        ipaddress.ip_address(raw)
        return raw, "ip"
    except ValueError:
        pass
    kind = "exact"
    if raw.startswith("*."):
        kind = "suffix"
        raw = raw[2:]
    if "*" in raw:
        raise DomainError("wildcard is only allowed as the leading label")
    labels = raw.split(".")
    if len(labels) < 2:
        raise DomainError("domain needs a dot")
    if not all(LABEL_RE.match(label) for label in labels):
        raise DomainError("invalid domain label")
    if kind == "suffix" and len(labels) == 2 and labels[-1] in PUBLIC_SUFFIXES and labels[0] in SECOND_LEVEL:
        raise DomainError("refusing to allowlist a public suffix")
    return raw, kind


class Allowlist:
    def __init__(self, entries: list[dict] | list[tuple[str, str]]):
        self.exact: set[str] = set()
        self.suffix: list[str] = []
        self.ips: set[str] = set()
        for entry in entries:
            if isinstance(entry, dict):
                pattern, kind = entry.get("pattern", ""), entry.get("kind", "exact")
            else:
                pattern, kind = entry
            pattern, kind = normalize(pattern) if kind not in ("exact", "suffix", "ip") else (pattern, kind)
            if kind == "ip":
                self.ips.add(pattern)
            elif kind == "suffix":
                self.suffix.append(pattern)
            else:
                self.exact.add(pattern)

    def allows(self, host: str) -> bool:
        if not host:
            return False
        host = host.strip().lower().rstrip(".")
        try:
            ipaddress.ip_address(host)
            return host in self.ips
        except ValueError:
            pass
        if host in self.exact:
            return True
        for suffix in self.suffix:
            if host == suffix or host.endswith("." + suffix):
                return True
        return False

    def patterns(self) -> list[str]:
        return sorted(self.exact) + ["*." + suffix for suffix in sorted(self.suffix)] + sorted(self.ips)
