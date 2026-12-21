"""His account, on the laptop.

The app has to be usable end to end with no website, so the account lives here: a name,
the subjects he actually studies, and a daily goal. An activation code is optional and
only matters when he later wants this laptop to talk to the console; until then the app
runs on the local profile alone.

Nothing here reaches the network. A code is checked for shape and kept on disk, and the
link is made later, when he asks for it.
"""

from __future__ import annotations

import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

from .config import _restrict

SUBJECTS = ("arabic", "english", "history", "programming")
COURSE_TRACKS = ("german", "cisco")
CODE_PATTERN = re.compile(r"^[A-Z0-9]{4,5}(-[A-Z0-9]{4,5}){2,3}$")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class ProfileError(ValueError):
    pass


class LocalProfile:
    def __init__(self, directory: Path):
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        self.path = self.directory / "profile.json"

    # ------------------------------------------------------------------ read
    def load(self) -> dict:
        if not self.path.exists():
            return self.defaults()
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return self.defaults()
        profile = self.defaults()
        profile.update({key: value for key, value in data.items() if key in profile})
        profile["activation"] = {**self.defaults()["activation"], **(data.get("activation") or {})}
        return profile

    @staticmethod
    def defaults() -> dict:
        return {
            "name": "",
            "subjects": list(SUBJECTS),
            "tracks": [],
            "dailyGoalMinutes": 120,
            "setupComplete": False,
            "createdAt": None,
            "activation": {"activated": False, "code": "", "activatedAt": None, "source": None},
        }

    def status(self) -> dict:
        profile = self.load()
        # The code itself never leaves the laptop: the screen only needs to know one is set.
        activation = dict(profile["activation"])
        code = activation.pop("code", "")
        activation["codeSet"] = bool(code)
        activation["codeHint"] = f"...{code[-5:]}" if code else ""
        profile["activation"] = activation
        return profile

    # ----------------------------------------------------------------- write
    def save(self, payload: dict) -> dict:
        if not isinstance(payload, dict):
            raise ProfileError("body must be an object")
        name = str(payload.get("name") or "").strip()
        if not name:
            raise ProfileError("الاسم مطلوب")
        if len(name) > 60:
            raise ProfileError("الاسم طويل أوي")
        subjects = [str(subject) for subject in (payload.get("subjects") or []) if str(subject) in SUBJECTS]
        if not subjects:
            raise ProfileError("اختار مادة واحدة على الأقل")
        tracks = [str(track) for track in (payload.get("tracks") or []) if str(track) in COURSE_TRACKS]
        try:
            goal = int(payload.get("dailyGoalMinutes") or 120)
        except (TypeError, ValueError):
            raise ProfileError("الهدف اليومي لازم يكون رقم")
        if not 15 <= goal <= 720:
            raise ProfileError("الهدف اليومي بين 15 و720 دقيقة")
        profile = self.load()
        profile.update({
            "name": name,
            "subjects": subjects,
            "tracks": tracks,
            "dailyGoalMinutes": goal,
            "setupComplete": True,
            "createdAt": profile.get("createdAt") or _now(),
        })
        self._write(profile)
        return self.status()

    def activate(self, code: str) -> dict:
        """Records an activation code. Shape only: the console is not reachable, and the
        app must work whether or not a code was ever entered."""
        cleaned = re.sub(r"\s+", "", str(code or "")).upper()
        if not cleaned:
            raise ProfileError("اكتب الكود أو سيبها فاضية")
        if not CODE_PATTERN.match(cleaned):
            raise ProfileError("شكل الكود غلط، لازم يكون زي A1B2C-3D4E5-F6G7H")
        profile = self.load()
        profile["activation"] = {
            "activated": True,
            "code": cleaned,
            "activatedAt": _now(),
            "source": "code",
        }
        self._write(profile)
        return self.status()

    def deactivate(self) -> dict:
        profile = self.load()
        profile["activation"] = {"activated": False, "code": "", "activatedAt": None, "source": None}
        self._write(profile)
        return self.status()

    def _write(self, profile: dict) -> None:
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(profile, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self.path)
        try:
            _restrict(self.path)
        except Exception:  # noqa: BLE001 - hardening must never break setup
            pass
