"""Process allowlisting: kill anything not on the list, never touch system processes."""

from __future__ import annotations

import fnmatch
import os
import sys

CRITICAL = {
    "system", "system idle process", "registry", "smss.exe", "csrss.exe", "wininit.exe",
    "winlogon.exe", "services.exe", "lsass.exe", "svchost.exe", "explorer.exe", "dwm.exe",
    "fontdrvhost.exe", "spoolsv.exe", "taskhostw.exe", "ctfmon.exe", "sihost.exe",
    "runtimebroker.exe", "searchhost.exe", "startmenuexperiencehost.exe", "shellexperiencehost.exe",
    "textinputhost.exe", "conhost.exe", "dllhost.exe", "audiodg.exe", "wudfhost.exe",
    "securityhealthservice.exe", "msmpeng.exe", "nissrv.exe", "python.exe", "pythonw.exe",
    "study-lockdown.exe", "study_lockdown.exe", "powershell.exe", "cmd.exe",
}


def list_processes() -> list[tuple[int, str, str]]:
    """Returns [(pid, image name, full path)] for the current platform."""
    if sys.platform == "win32":
        return _list_windows()
    return _list_posix()


def _list_windows() -> list[tuple[int, str, str]]:
    import ctypes
    from ctypes import wintypes

    TH32CS_SNAPPROCESS = 0x00000002
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

    class PROCESSENTRY32(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD),
            ("cntUsage", wintypes.DWORD),
            ("th32ProcessID", wintypes.DWORD),
            ("th32DefaultHeapID", ctypes.POINTER(ctypes.c_ulong)),
            ("th32ModuleID", wintypes.DWORD),
            ("cntThreads", wintypes.DWORD),
            ("th32ParentProcessID", wintypes.DWORD),
            ("pcPriClassBase", ctypes.c_long),
            ("dwFlags", wintypes.DWORD),
            ("szExeFile", ctypes.c_char * 260),
        ]

    kernel32 = ctypes.windll.kernel32
    snapshot = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if snapshot == -1:
        return []
    entry = PROCESSENTRY32()
    entry.dwSize = ctypes.sizeof(PROCESSENTRY32)
    processes: list[tuple[int, str, str]] = []
    try:
        if kernel32.Process32First(snapshot, ctypes.byref(entry)):
            while True:
                pid = int(entry.th32ProcessID)
                name = entry.szExeFile.decode("mbcs", errors="ignore")
                path = ""
                handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
                if handle:
                    try:
                        buffer = ctypes.create_unicode_buffer(1024)
                        size = wintypes.DWORD(1024)
                        if kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
                            path = buffer.value
                    finally:
                        kernel32.CloseHandle(handle)
                processes.append((pid, name, path))
                if not kernel32.Process32Next(snapshot, ctypes.byref(entry)):
                    break
    finally:
        kernel32.CloseHandle(snapshot)
    return processes


def _list_posix() -> list[tuple[int, str, str]]:
    processes: list[tuple[int, str, str]] = []
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            exe = os.readlink(f"/proc/{entry}/exe")
        except OSError:
            continue
        processes.append((int(entry), os.path.basename(exe), exe))
    return processes


def matches(image_name: str, image_path: str, patterns: list[str]) -> bool:
    name = image_name.lower()
    path = image_path.lower().replace("/", "\\")
    for pattern in patterns:
        pattern = pattern.lower()
        if "\\" in pattern:
            if fnmatch.fnmatch(path, pattern):
                return True
        elif fnmatch.fnmatch(name, pattern):
            return True
    return False


class AppGuard:
    def __init__(self, runner, store=None, processes=None, dry_run: bool = False):
        self.runner = runner
        self.store = store
        self.processes = processes or list_processes
        self.dry_run = dry_run
        self.killed: list[str] = []
        self.allowed_patterns: list[str] = []

    def set_allowlist(self, patterns: list[str], allow_system: bool = True) -> None:
        self.allowed_patterns = [p.lower() for p in patterns]

    def tick(self) -> list[str]:
        killed: list[str] = []
        for pid, name, path in self.processes():
            lower = name.lower()
            if lower in CRITICAL:
                continue
            if pid in (os.getpid(), os.getppid()):
                continue
            # The window and the service are the tool doing the blocking: closing them
            # would turn a study session into an uninstall.
            if lower in ("sentra.exe", "sentra-service.exe"):
                continue
            if matches(name, path, self.allowed_patterns):
                continue
            if self.dry_run:
                killed.append(name)
                continue
            code, _ = self.runner.run(["taskkill", "/PID", str(pid), "/F"])
            if code == 0:
                killed.append(name)
        if killed:
            self.killed.extend(killed)
            if self.store:
                self.store.log("apps.blocked", f"Stopped {len(killed)} process(es)", data={"names": killed[:20]})
        return killed

    def status(self) -> dict:
        return {"active": bool(self.allowed_patterns), "watched": len(self.processes()), "blocked": self.killed[-10:]}
