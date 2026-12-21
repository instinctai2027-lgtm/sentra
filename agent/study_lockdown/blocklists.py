"""Ad and tracker blocklists: fetch, cache, parse, and merge with the allowlist.

The lists are plain hosts-format files (StevenBlack, AdAway and friends). They
are stored on the data drive so a fetch failure never leaves the device without
a list, and the allowlist always wins: a domain an education site needs is never
blocked even when a list names it.
"""

from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

DEFAULT_SOURCES: tuple[tuple[str, str], ...] = (
    ("stevenblack-unified", "https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts"),
    ("adaway", "https://adaway.org/hosts.txt"),
    ("yoyo-adservers", "https://pgl.yoyo.org/adservers/serverlist.php?hostformat=hosts&showintro=0&mimetype=plaintext"),
)

# Hosts entries that are not blocking rules at all.
IGNORED_HOSTS = {
    "localhost", "localhost.localdomain", "local", "broadcasthost", "ip6-localhost",
    "ip6-loopback", "ip6-localnet", "ip6-mcastprefix", "ip6-allnodes", "ip6-allrouters",
    "ip6-allhosts", "0.0.0.0", "127.0.0.1", "::1",
}

HOST_RE = re.compile(r"^(?!-)[a-z0-9_-]{1,63}(?<!-)(\.(?!-)[a-z0-9_-]{1,63}(?<!-))+$")


def parse_hosts_list(text: str) -> set[str]:
    """Extracts blocked domains from a hosts-format file, ignoring comments and headers."""
    domains: set[str] = set()
    for raw in text.splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        parts = line.split()
        if len(parts) == 1:
            candidate = parts[0].lower()
        else:
            address, candidate = parts[0], parts[1].lower()
            if address not in {"0.0.0.0", "127.0.0.1", "::", "::1"}:
                continue
        candidate = candidate.rstrip(".")
        if candidate in IGNORED_HOSTS or not HOST_RE.match(candidate):
            continue
        domains.add(candidate)
    return domains


def covered_by_allowlist(domain: str, allowlist: set[str]) -> bool:
    """True when the allowlist names this domain or a parent of it."""
    labels = domain.split(".")
    for index in range(len(labels) - 1):
        if ".".join(labels[index:]) in allowlist:
            return True
    return domain in allowlist


@dataclass
class ListSource:
    name: str
    url: str
    count: int = 0
    fetched_at: float = 0.0
    stale: bool = False
    error: str = ""


@dataclass
class BlocklistStore:
    root: Path
    sources: tuple[tuple[str, str], ...] = DEFAULT_SOURCES
    refresh_hours: float = 24.0
    timeout: float = 20.0
    entries: dict[str, ListSource] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.root = Path(self.root)
        self.root.mkdir(parents=True, exist_ok=True)
        self._load_meta()

    # ------------------------------------------------------------------ meta
    @property
    def meta_path(self) -> Path:
        return self.root / "lists.json"

    def _load_meta(self) -> None:
        if not self.meta_path.exists():
            return
        try:
            data = json.loads(self.meta_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        for item in data.get("sources", []):
            source = ListSource(name=item.get("name", ""), url=item.get("url", ""),
                                count=int(item.get("count", 0)), fetched_at=float(item.get("fetched_at", 0)),
                                stale=bool(item.get("stale", False)), error=item.get("error", ""))
            if source.name:
                self.entries[source.name] = source

    def _save_meta(self) -> None:
        payload = {"sources": [vars(source) for source in self.entries.values()]}
        tmp = self.meta_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        tmp.replace(self.meta_path)

    def list_path(self, name: str) -> Path:
        return self.root / f"{name}.hosts"

    # --------------------------------------------------------------- fetching
    def due(self, now: float | None = None) -> bool:
        now = now if now is not None else time.time()
        if not self.entries:
            return True
        newest = max(source.fetched_at for source in self.entries.values())
        return (now - newest) >= self.refresh_hours * 3600

    def refresh(self, force: bool = False) -> dict:
        """Downloads every list. A failure keeps the previous copy and marks it stale."""
        if not force and not self.due():
            return self.stats()
        for name, url in self.sources:
            previous = self.entries.get(name)
            try:
                request = urllib.request.Request(url, headers={"User-Agent": "StudyLockdown/1.0"})
                with urllib.request.urlopen(request, timeout=self.timeout) as response:
                    body = response.read().decode("utf-8", errors="replace")
                domains = parse_hosts_list(body)
                if len(domains) < 100:
                    raise ValueError(f"list too small ({len(domains)} domains); refusing to replace the cached copy")
                tmp = self.list_path(name).with_suffix(".tmp")
                tmp.write_text("\n".join(sorted(domains)), encoding="utf-8")
                tmp.replace(self.list_path(name))
                self.entries[name] = ListSource(name=name, url=url, count=len(domains), fetched_at=time.time())
            except (urllib.error.URLError, TimeoutError, ValueError, OSError) as error:
                kept = self.list_path(name).exists()
                self.entries[name] = ListSource(
                    name=name, url=url,
                    count=previous.count if previous else (len(self.domains_for(name)) if kept else 0),
                    fetched_at=previous.fetched_at if previous else 0.0,
                    stale=True, error=str(error)[:200],
                )
        self._save_meta()
        return self.stats()

    # --------------------------------------------------------------- reading
    def domains_for(self, name: str) -> set[str]:
        path = self.list_path(name)
        if not path.exists():
            return set()
        return parse_hosts_list(path.read_text(encoding="utf-8", errors="replace"))

    def domains(self, allowlist: set[str] | None = None) -> set[str]:
        blocked: set[str] = set()
        for name in [source.name for source in self.entries.values()] or [name for name, _ in self.sources]:
            blocked |= self.domains_for(name)
        if allowlist:
            blocked = {domain for domain in blocked if not covered_by_allowlist(domain, allowlist)}
        return blocked

    def stats(self, allowlist: set[str] | None = None) -> dict:
        lists = []
        for name in [source.name for source in self.entries.values()] or [name for name, _ in self.sources]:
            entry = self.entries.get(name)
            lists.append({
                "name": name,
                "url": entry.url if entry else "",
                "domains": len(self.domains_for(name)),
                "fetchedAt": entry.fetched_at if entry else 0,
                "stale": entry.stale if entry else True,
                "error": entry.error if entry else "",
            })
        return {
            "domains": len(self.domains(allowlist)),
            "lists": lists,
            "refreshHours": self.refresh_hours,
            "storedIn": str(self.root),
        }
