"""Browser enterprise policies: kill DoH, QUIC, incognito and private profiles."""

from __future__ import annotations

import json
from pathlib import Path

CHROME_KEYS = {
    "DnsOverHttpsMode": ("REG_SZ", "off"),
    "QuicAllowed": ("REG_DWORD", "0"),
    "IncognitoModeAvailability": ("REG_DWORD", "1"),
    "BrowserSignin": ("REG_DWORD", "0"),
    "BuiltInDnsClientEnabled": ("REG_DWORD", "0"),
}

BROWSER_ROOTS = {
    "chrome": r"SOFTWARE\Policies\Google\Chrome",
    "edge": r"SOFTWARE\Policies\Microsoft\Edge",
    "brave": r"SOFTWARE\Policies\BraveSoftware\Brave",
}


class BrowserPolicies:
    def __init__(self, runner, store=None, data_dir: Path | None = None, windows: bool = True):
        self.runner = runner
        self.store = store
        self.data_dir = data_dir or Path(".")
        self.windows = windows

    def apply(self, blocked_urls: list[str], allowed_urls: list[str]) -> dict:
        state: dict = {"windows": self.windows, "browsers": [], "firefox": None}
        for name, root in BROWSER_ROOTS.items():
            if self.windows:
                for key, (kind, value) in CHROME_KEYS.items():
                    self.runner.run(["reg", "add", f"HKLM\\{root}", "/v", key, "/t", kind, "/d", value, "/f"])
                self._write_url_lists(root, blocked_urls, allowed_urls)
            state["browsers"].append(name)
        state["firefox"] = self._apply_firefox(blocked_urls, allowed_urls)
        if self.store:
            self.store.set_json("policies.applied", state)
        return state

    def _write_url_lists(self, root: str, blocked: list[str], allowed: list[str]) -> None:
        if not blocked:
            return
        for index, url in enumerate(blocked[:200]):
            self.runner.run(
                ["reg", "add", f"HKLM\\{root}\\URLBlocklist", "/v", str(index + 1), "/t", "REG_SZ", "/d", url, "/f"]
            )
        for index, url in enumerate(allowed[:200]):
            self.runner.run(
                ["reg", "add", f"HKLM\\{root}\\URLAllowlist", "/v", str(index + 1), "/t", "REG_SZ", "/d", url, "/f"]
            )

    def _apply_firefox(self, blocked: list[str], allowed: list[str]) -> str:
        policy = {
            "policies": {
                "DNSOverHTTPS": {"Enabled": False, "Locked": True},
                "OfferToSaveLogins": False,
                "DisablePrivateBrowsing": True,
                "WebsiteFilter": {"Block": blocked[:200], "Exceptions": allowed[:200]},
            }
        }
        target = self.data_dir / "firefox-policies.json"
        target.write_text(json.dumps(policy, indent=2), encoding="utf-8")
        return str(target)

    def restore(self) -> bool:
        for root in BROWSER_ROOTS.values():
            if self.windows:
                for key in CHROME_KEYS:
                    self.runner.run(["reg", "delete", f"HKLM\\{root}", "/v", key, "/f"])
                self.runner.run(["reg", "delete", f"HKLM\\{root}\\URLBlocklist", "/f"])
                self.runner.run(["reg", "delete", f"HKLM\\{root}\\URLAllowlist", "/f"])
        firefox = self.data_dir / "firefox-policies.json"
        if firefox.exists():
            firefox.unlink()
        if self.store:
            self.store.set_json("policies.applied", None)
        return True

    def verify(self) -> dict:
        applied = self.store.get_json("policies.applied") if self.store else None
        return {"browsers": (applied or {}).get("browsers", []), "applied": bool(applied)}
