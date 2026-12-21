"""Getting the local AI onto the laptop without asking him to do anything.

The installer must stay small, so the model is not bundled: on first run the app finds
out what the machine can carry, installs Ollama quietly if it is missing, pulls the
model with a progress screen, and only then turns the tutor on. No console, no manual
step, and everything else in the app keeps working while it happens.

If the laptop is offline the answer is a plain sentence, not a spinner: the rest of
Sentra does not need the model.
"""

from __future__ import annotations

import ctypes
import json
import os
import platform
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Callable

OLLAMA_WINDOWS_INSTALLER = "https://ollama.com/download/OllamaSetup.exe"
OLLAMA_API = "http://127.0.0.1:11434"

SMALL_MODEL = "qwen2.5:3b"
LARGE_MODEL = "qwen2.5:7b"
SMALL_RAM_GB = 8.0


def total_ram_gb() -> float:
    """How much memory the machine has, without adding a dependency."""
    if sys.platform == "win32":
        class MemoryStatus(ctypes.Structure):
            _fields_ = [
                ("dwLength", ctypes.c_ulong),
                ("dwMemoryLoad", ctypes.c_ulong),
                ("ullTotalPhys", ctypes.c_ulonglong),
                ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong),
                ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong),
                ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
            ]

        status = MemoryStatus()
        status.dwLength = ctypes.sizeof(MemoryStatus)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
            return round(status.ullTotalPhys / (1024 ** 3), 1)
        return 0.0
    try:
        with open("/proc/meminfo", encoding="utf-8") as handle:
            for line in handle:
                if line.startswith("MemTotal:"):
                    return round(int(line.split()[1]) / (1024 ** 2), 1)
    except OSError:
        pass
    return 0.0


def pick_model(ram_gb: float) -> dict:
    """The model follows the machine: a 4 GB laptop must not be handed a 4.7 GB model."""
    if ram_gb and ram_gb < SMALL_RAM_GB:
        return {
            "model": SMALL_MODEL,
            "ramGb": ram_gb,
            "reason": f"الجهاز فيه {ram_gb} جيجا رام، فاخترت الموديل الأصغر عشان يشتغل بسلاسة.",
        }
    return {
        "model": LARGE_MODEL,
        "ramGb": ram_gb,
        "reason": f"الجهاز فيه {ram_gb or '?'} جيجا رام، فاخترت الموديل الأكبر عشان يجاوب أدق.",
    }


def ollama_path() -> str | None:
    found = shutil.which("ollama")
    if found:
        return found
    candidates = [
        Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Ollama" / "ollama.exe",
        Path(os.environ.get("PROGRAMFILES", "")) / "Ollama" / "ollama.exe",
        Path("/usr/local/bin/ollama"),
        Path("/usr/bin/ollama"),
    ]
    for candidate in candidates:
        if candidate.exists():
            return str(candidate)
    return None


def api_answers(timeout: float = 1.5) -> bool:
    try:
        with urllib.request.urlopen(f"{OLLAMA_API}/api/tags", timeout=timeout) as response:
            return response.status == 200
    except (urllib.error.URLError, OSError, ValueError):
        return False


class Provisioner:
    """The whole first-run AI setup as one observable job.

    The window polls `state()`; every change is also logged, so a machine that fails
    half way leaves a record instead of a spinner.
    """

    def __init__(self, data_dir: Path, store=None, *, opener: Callable[[str], object] | None = None,
                 runner: Callable[..., object] | None = None, download_root: Path | None = None):
        self.data_dir = Path(data_dir)
        self.downloads = Path(download_root or (self.data_dir / "downloads"))
        self.downloads.mkdir(parents=True, exist_ok=True)
        self.store = store
        self._open = opener or urllib.request.urlopen
        self._run = runner or subprocess.run
        self._lock = threading.Lock()
        self._cancel = threading.Event()
        self._thread: threading.Thread | None = None
        ram = total_ram_gb()
        choice = pick_model(ram)
        self._state: dict = {
            "phase": "idle",          # idle | checking | downloading | installing | starting | pulling | ready | offline | failed
            "model": choice["model"],
            "ramGb": choice["ramGb"],
            "reason": choice["reason"],
            "percent": 0,
            "bytes": 0,
            "totalBytes": 0,
            "message": "",
            "error": None,
            "startedAt": None,
            "finishedAt": None,
        }

    # ------------------------------------------------------------------ state
    def state(self) -> dict:
        with self._lock:
            state = dict(self._state)
        state["ollamaPresent"] = bool(ollama_path())
        state["ollamaRunning"] = api_answers()
        state["cancellable"] = state["phase"] in ("checking", "downloading", "installing", "starting", "pulling")
        return state

    def _set(self, **changes) -> None:
        with self._lock:
            self._state.update(changes)
            snapshot = dict(self._state)
        if self.store is not None:
            try:
                self.store.log("ai.provision", f"{snapshot['phase']}: {snapshot.get('message', '')}",
                               data={key: snapshot[key] for key in ("phase", "percent", "model", "error")})
            except Exception:  # noqa: BLE001 - logging must never break the setup
                pass

    # ------------------------------------------------------------------- run
    def snapshot(self) -> dict:
        """The internal state only: no probing of the machine, so a request that starts
        the job returns immediately instead of waiting on localhost."""
        with self._lock:
            return dict(self._state)

    def start(self, *, background: bool = True) -> dict:
        with self._lock:
            already_running = bool(self._thread and self._thread.is_alive())
            if not already_running:
                self._cancel.clear()
            self._state.update({
                "phase": "checking", "percent": 0, "bytes": 0, "totalBytes": 0,
                "error": None, "startedAt": time.time(), "finishedAt": None,
                    "message": "بنتأكد من الـ AI على الجهاز",
                })
        if already_running:
            return self.snapshot()
        self._thread = threading.Thread(target=self._job, name="sentra-provision", daemon=True)
        if background:
            self._thread.start()
            return self.snapshot()
        self._job()
        return self.state()

    def cancel(self) -> dict:
        self._cancel.set()
        self._set(phase="idle", message="اتلغى")
        return self.state()

    def _job(self) -> None:
        try:
            binary = ollama_path()
            if not binary:
                if not self._download_installer():
                    return
                if not self._install():
                    return
                binary = ollama_path()
                if not binary:
                    self._fail("اتنزّل المثبّت بس مش لاقي ollama بعد التثبيت")
                    return
            if not self._ensure_running(binary):
                return
            if not self._pull(binary):
                return
            self._set(phase="ready", percent=100, message="الـ AI جاهز", finishedAt=time.time())
        except Exception as error:  # noqa: BLE001 - any failure has to be visible on screen
            self._fail(f"{type(error).__name__}: {error}"[:300])

    def _fail(self, message: str) -> None:
        self._set(phase="failed", error=message, message=message, finishedAt=time.time())

    # ------------------------------------------------------------- downloads
    def _installer_path(self) -> Path:
        return self.downloads / "OllamaSetup.exe"

    def _download_installer(self) -> bool:
        target = self._installer_path()
        self._set(phase="downloading", message="بننزّل مشغل الـ AI", percent=0)
        attempt = 0
        while attempt < 3:
            attempt += 1
            try:
                self._download(OLLAMA_WINDOWS_INSTALLER, target)
                if target.exists() and target.stat().st_size > 1_000_000:
                    self._set(phase="downloading", percent=100, message="المشغل اتنزّل")
                    return True
                raise OSError("the installer is smaller than expected")
            except (urllib.error.URLError, OSError, ValueError) as error:
                if self._cancel.is_set():
                    return False
                if isinstance(error, urllib.error.URLError) or "timed out" in str(error):
                    self._set(phase="offline", message="مفيش إنترنت، فمش هنقدر ننزّل الـ AI دلوقتي",
                              error=str(error)[:200], finishedAt=time.time())
                    return False
                self._set(percent=0, message=f"إعادة محاولة التنزيل ({attempt}/3)")
                time.sleep(2)
        self._fail("التنزيل فشل ٣ مرات")
        return False

    def _download(self, url: str, target: Path) -> None:
        """Resumes from what is already on disk, so a dropped connection does not start over."""
        existing = target.stat().st_size if target.exists() else 0
        request = urllib.request.Request(url, headers={"User-Agent": "Sentra"})
        if existing:
            request.add_header("Range", f"bytes={existing}-")
        with self._open(request) as response:
            length = int(response.headers.get("Content-Length") or 0)
            total = existing + length if length else 0
            mode = "ab" if existing and response.status == 206 else "wb"
            if mode == "wb":
                existing = 0
            self._set(totalBytes=total, bytes=existing)
            with open(target, mode) as handle:
                while True:
                    if self._cancel.is_set():
                        raise OSError("cancelled")
                    chunk = response.read(1024 * 256)
                    if not chunk:
                        break
                    handle.write(chunk)
                    existing += len(chunk)
                    percent = int(100 * existing / total) if total else 0
                    self._set(bytes=existing, percent=percent)

    # ------------------------------------------------------------- install
    def _install(self) -> bool:
        installer = self._installer_path()
        self._set(phase="installing", message="بنسطّب الـ AI (دقيقة تقريباً)")
        if sys.platform != "win32":
            # The Linux/macOS path is the official script; the Windows installer is the
            # one that has to be silent, and that is the machine this ships to.
            self._fail("تثبيت تلقائي مدعوم على ويندوز بس")
            return False
        try:
            completed = self._run(
                [str(installer), "/VERYSILENT", "/NORESTART", "/SUPPRESSMSGBOXES", "/SP-"],
                capture_output=True, timeout=900, check=False,
            )
        except (OSError, subprocess.SubprocessError) as error:
            self._fail(f"المثبّت فشل: {error}")
            return False
        code = getattr(completed, "returncode", 1)
        if code not in (0, 3010):
            self._fail(f"المثبّت رجع بكود {code}")
            return False
        return True

    def _ensure_running(self, binary: str) -> bool:
        if api_answers():
            return True
        self._set(phase="starting", message="بنشغّل الـ AI")
        try:
            kwargs = {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
            if sys.platform == "win32":
                kwargs["creationflags"] = 0x00000008  # DETACHED_PROCESS
            subprocess.Popen([binary, "serve"], **kwargs)  # noqa: S603 - the binary we installed
        except OSError as error:
            self._fail(f"مش قادر أشغّل ollama: {error}")
            return False
        for _ in range(60):
            if self._cancel.is_set():
                return False
            if api_answers(timeout=1.0):
                return True
            time.sleep(1)
        self._fail("الـ AI مش بيدأ")
        return False

    # ---------------------------------------------------------------- model
    def _pull(self, binary: str) -> bool:
        model = self._state["model"]
        self._set(phase="pulling", percent=0, message=f"بننزّل الموديل {model}")
        if self._model_present(model):
            self._set(percent=100, message=f"الموديل {model} موجود بالفعل")
            return True
        process = subprocess.Popen(  # noqa: S603 - the binary we installed
            [binary, "pull", model],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1,
        )
        assert process.stdout is not None
        for line in process.stdout:
            if self._cancel.is_set():
                process.terminate()
                return False
            percent = _percent_from(line)
            if percent is not None:
                self._set(percent=percent, message=f"بننزّل الموديل {model} ({percent}%)")
        code = process.wait()
        if code != 0:
            self._fail(f"تنزيل الموديل رجع بكود {code}")
            return False
        if not self._model_present(model):
            self._fail("الموديل مش موجود بعد التنزيل")
            return False
        return True

    def _model_present(self, model: str) -> bool:
        try:
            with urllib.request.urlopen(f"{OLLAMA_API}/api/tags", timeout=2) as response:
                payload = json.loads(response.read().decode() or "{}")
        except (urllib.error.URLError, OSError, ValueError):
            return False
        names = {entry.get("name", "") for entry in payload.get("models", [])}
        return any(name == model or name.startswith(f"{model.split(':')[0]}:") and name.endswith(model.split(":")[-1])
                   for name in names)


def _percent_from(line: str) -> int | None:
    """`ollama pull` prints progress as "pulling abc: 42% ▕..."."""
    import re

    match = re.search(r"(\d{1,3})%", line)
    if not match:
        return None
    return max(0, min(100, int(match.group(1))))
