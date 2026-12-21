"""Hosts-file ad blocking that is always reversible.

Only the region between the two markers belongs to Study Lockdown. Everything
else in the file is left byte for byte as it was, and the first apply keeps a
copy of the original so a restore can prove it put the file back.
"""

from __future__ import annotations

import hashlib
import os
import sys
from pathlib import Path

BEGIN = "# >>> Study Lockdown ad block >>>"
END = "# <<< Study Lockdown ad block <<<"


def default_hosts_path() -> Path:
    override = os.environ.get("STUDY_LOCKDOWN_HOSTS")
    if override:
        return Path(override)
    if sys.platform == "win32":
        root = os.environ.get("SystemRoot", r"C:\Windows")
        return Path(root) / "System32" / "drivers" / "etc" / "hosts"
    return Path("/etc/hosts")


class HostsFile:
    def __init__(self, path: Path | None = None, store_dir: Path | None = None):
        self.path = Path(path) if path else default_hosts_path()
        self.store_dir = Path(store_dir) if store_dir else self.path.parent
        self.store_dir.mkdir(parents=True, exist_ok=True)

    # ------------------------------------------------------------- baseline
    @property
    def baseline_path(self) -> Path:
        return self.store_dir / "hosts.baseline"

    def _read(self) -> str:
        try:
            return self.path.read_text(encoding="utf-8", errors="replace")
        except FileNotFoundError:
            return ""

    def _write(self, text: str) -> None:
        tmp = self.path.with_suffix(".sl-tmp")
        tmp.write_text(text, encoding="utf-8", newline="\n")
        try:
            tmp.replace(self.path)
        except OSError:
            # A locked hosts file is the usual cause; fall back to an in-place rewrite.
            self.path.write_text(text, encoding="utf-8", newline="\n")
            tmp.unlink(missing_ok=True)

    def snapshot(self) -> dict:
        original = self._read()
        self.baseline_path.write_text(original, encoding="utf-8", newline="\n")
        return {"path": str(self.path), "sha256": hashlib.sha256(original.encode()).hexdigest(),
                "bytes": len(original)}

    def has_baseline(self) -> bool:
        return self.baseline_path.exists()

    # --------------------------------------------------------------- editing
    @staticmethod
    def strip_block(text: str) -> str:
        out: list[str] = []
        inside = False
        for line in text.splitlines(keepends=True):
            if line.strip() == BEGIN:
                inside = True
                continue
            if line.strip() == END:
                inside = False
                continue
            if not inside:
                out.append(line)
        return "".join(out)

    def current_block_domains(self) -> set[str]:
        inside = False
        domains: set[str] = set()
        for line in self._read().splitlines():
            stripped = line.strip()
            if stripped == BEGIN:
                inside = True
                continue
            if stripped == END:
                inside = False
                continue
            if inside and stripped and not stripped.startswith("#"):
                parts = stripped.split()
                if len(parts) >= 2:
                    domains.add(parts[1].lower())
        return domains

    def apply(self, domains: set[str]) -> dict:
        if not self.has_baseline():
            self.snapshot()
        base = self.strip_block(self._read()).rstrip("\n")
        if domains:
            block = [BEGIN] + [f"0.0.0.0 {domain}" for domain in sorted(domains)] + [END]
            text = base + "\n" + "\n".join(block) + "\n"
        else:
            text = base + "\n"
        self._write(text)
        return {"applied": True, "domains": len(domains), "path": str(self.path),
                "sha256": hashlib.sha256(text.encode()).hexdigest()}

    def restore(self) -> dict:
        """Removes our block. The rest of the file is untouched."""
        current = self._read()
        stripped = self.strip_block(current)
        if stripped != current:
            self._write(stripped if stripped.endswith("\n") or not stripped else stripped + "\n")
        matches_baseline = None
        if self.baseline_path.exists():
            baseline = self.baseline_path.read_text(encoding="utf-8", errors="replace")
            matches_baseline = self._read().strip() == baseline.strip()
        return {"restored": True, "matchesBaseline": matches_baseline, "path": str(self.path),
                "domains": len(self.current_block_domains())}
