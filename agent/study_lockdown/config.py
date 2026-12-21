"""Agent configuration: where state lives and how the device is paired."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path

APP_NAME = "StudyLockdown"


def data_dir() -> Path:
    override = os.environ.get("STUDY_LOCKDOWN_HOME")
    if override:
        return Path(override).expanduser()
    if sys.platform == "win32":
        base = os.environ.get("PROGRAMDATA", r"C:\ProgramData")
        return Path(base) / APP_NAME
    return Path.home() / ".study-lockdown"


@dataclass
class AgentConfig:
    server_url: str = ""
    agent_id: str = ""
    token: str = ""
    signing_key: str = ""
    device_name: str = ""
    platform: str = "windows" if sys.platform == "win32" else "sim"
    recovery_salt: str = ""
    recovery_hash: str = ""
    paired_at: str = ""
    version: str = "1.0.0"
    extra: dict = field(default_factory=dict)

    @classmethod
    def path(cls, directory: Path | None = None) -> Path:
        return (directory or data_dir()) / "agent.json"

    @classmethod
    def load(cls, directory: Path | None = None) -> "AgentConfig":
        path = cls.path(directory)
        if not path.exists():
            return cls()
        data = json.loads(path.read_text(encoding="utf-8"))
        known = {k: v for k, v in data.items() if k in cls.__dataclass_fields__}
        return cls(**known)

    def save(self, directory: Path | None = None) -> Path:
        directory = directory or data_dir()
        directory.mkdir(parents=True, exist_ok=True)
        path = self.path(directory)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(asdict(self), indent=2), encoding="utf-8")
        tmp.replace(path)
        _restrict(path)
        return path

    @property
    def paired(self) -> bool:
        return bool(self.agent_id and self.token)


def _restrict(path: Path) -> None:
    """Only SYSTEM/Administrators (and the current user on POSIX) may read secrets."""
    try:
        if sys.platform == "win32":
            subprocess.run(
                ["icacls", str(path), "/inheritance:r", "/grant:r", "SYSTEM:F", "Administrators:F"],
                check=False,
                capture_output=True,
            )
        else:
            path.chmod(0o600)
    except Exception:  # noqa: BLE001 - hardening must never crash the agent
        pass
