"""Where the tutor's answers come from: this laptop, or a provider the student pays for.

Two paths, chosen in the app's settings:

* ``local`` — Ollama on the machine. The default, and the only one that costs nothing.
* ``hosted`` — an OpenAI-compatible endpoint with a key the student pastes himself.

The key is his, it is stored on his machine in the app's data folder, and it never leaves
that folder except as the Authorization header of his own request. Nothing here ever
returns the key to the window: the window only learns whether one is set.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

DEFAULT_BASE_URL = "https://api.openai.com/v1"
MODES = ("local", "hosted")


class AiSettings:
    def __init__(self, directory: Path | str):
        self.directory = Path(directory)
        self.path = self.directory / "ai.json"
        self._cache: dict | None = None

    # ------------------------------------------------------------------ storage
    def load(self) -> dict:
        if self._cache is not None:
            return self._cache
        settings = {"mode": "local", "baseUrl": DEFAULT_BASE_URL, "model": "", "apiKey": ""}
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8") or "{}")
        except (OSError, json.JSONDecodeError):
            raw = {}
        if isinstance(raw, dict):
            for key in ("mode", "baseUrl", "model", "apiKey"):
                value = raw.get(key)
                if isinstance(value, str):
                    settings[key] = value
        if settings["mode"] not in MODES:
            settings["mode"] = "local"
        self._cache = settings
        return settings

    def save(self, *, mode: str | None = None, base_url: str | None = None,
             model: str | None = None, api_key: str | None = None,
             clear_key: bool = False) -> dict:
        settings = dict(self.load())
        if mode is not None:
            settings["mode"] = mode if mode in MODES else "local"
        if base_url is not None:
            settings["baseUrl"] = base_url.strip().rstrip("/") or DEFAULT_BASE_URL
        if model is not None:
            settings["model"] = model.strip()
        if clear_key:
            settings["apiKey"] = ""
        elif api_key is not None:
            settings["apiKey"] = api_key.strip()
        self.directory.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(settings, indent=2), encoding="utf-8")
        try:
            os.chmod(self.path, 0o600)
        except OSError:
            pass
        self._cache = settings
        return settings

    # ------------------------------------------------------------------ views
    def public(self) -> dict:
        """Everything the window may know. Never the key itself."""
        settings = self.load()
        return {
            "mode": settings["mode"],
            "baseUrl": settings["baseUrl"],
            "model": settings["model"],
            "hasKey": bool(settings.get("apiKey")),
            "keyHint": _hint(settings.get("apiKey") or ""),
        }

    def ready(self) -> tuple[bool, str]:
        """Whether the hosted path can be used right now, and why not when it cannot."""
        settings = self.load()
        if settings["mode"] != "hosted":
            return False, "local"
        if not settings.get("apiKey"):
            return False, "no_key"
        if not settings.get("model"):
            return False, "no_model"
        if not settings.get("baseUrl"):
            return False, "no_base_url"
        return True, "ok"


def _hint(key: str) -> str:
    """Last four characters only, so the window can say which key is stored."""
    if len(key) < 8:
        return ""
    return f"…{key[-4:]}"
