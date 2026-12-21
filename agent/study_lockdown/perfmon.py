"""Read-only performance sampling for the in-app Performance screen.

The screen must never become the resource hog it is measuring, so sampling is
deliberately slow (default every 5 seconds), the history is a small ring buffer,
and nothing here can end a process: there is no kill path in this module at all.
"""

from __future__ import annotations

import os
import time
from dataclasses import dataclass, field
from pathlib import Path

DEFAULT_INTERVAL = 5.0
HISTORY_POINTS = 60

# The app's own pieces, matched by process name.
OWN_PROCESSES = {
    "tray": ("studylockdown", "study-lockdown-tray", "study lockdown"),
    "service": ("studylockdownagent", "study-lockdown-agent"),
    "local_service": ("study-lockdown-local", "node", "next-server"),
    "model": ("ollama", "ollama_llama_server"),
}


@dataclass
class ProcessSample:
    name: str
    cpu_percent: float
    memory_mb: float


@dataclass
class Sample:
    at: float
    cpu_percent: float
    memory_percent: float
    memory_used_mb: float
    disk_percent: float
    processes: list[ProcessSample] = field(default_factory=list)
    own: dict[str, dict] = field(default_factory=dict)
    model_loaded: bool = False


def _psutil_reader(psutil, top: int) -> Sample:
    memory = psutil.virtual_memory()
    disk = psutil.disk_usage(os.path.abspath(os.sep))
    processes: list[ProcessSample] = []
    for proc in psutil.process_iter(["name", "cpu_percent", "memory_info"]):
        try:
            info = proc.info
            rss = getattr(info.get("memory_info"), "rss", 0) or 0
            processes.append(ProcessSample(
                name=str(info.get("name") or "?"),
                cpu_percent=float(info.get("cpu_percent") or 0.0),
                memory_mb=round(rss / (1024 * 1024), 1),
            ))
        except Exception:  # noqa: BLE001 - a dying process must not break the sample
            continue
    processes.sort(key=lambda item: (item.cpu_percent, item.memory_mb), reverse=True)
    return Sample(
        at=time.time(),
        cpu_percent=float(psutil.cpu_percent(interval=None)),
        memory_percent=float(memory.percent),
        memory_used_mb=round(memory.used / (1024 * 1024), 1),
        disk_percent=float(disk.percent),
        processes=processes[:top],
        own=_own_totals(processes),
        model_loaded=any(
            process.name.lower().startswith("ollama") for process in processes
        ),
    )


def _proc_reader(top: int) -> Sample:
    """Fallback with no third-party dependency.

    /proc exists on Linux only. On Windows without psutil there is nothing honest to
    read here, so this returns an empty sample and the snapshot names the backend as
    unavailable instead of crashing the Performance screen. Windows CI caught this.
    """
    if not Path("/proc/meminfo").exists():
        return Sample(
            at=time.time(),
            cpu_percent=0.0,
            memory_percent=0.0,
            memory_used_mb=0.0,
            disk_percent=0.0,
            processes=[],
            own=_own_totals([]),
            model_loaded=False,
        )
    mem_total = 0
    mem_available = 0
    with open("/proc/meminfo", encoding="utf-8") as handle:
        for line in handle:
            if line.startswith("MemTotal:"):
                mem_total = int(line.split()[1]) * 1024
            elif line.startswith("MemAvailable:"):
                mem_available = int(line.split()[1]) * 1024
    used = max(0, mem_total - mem_available)
    load = os.getloadavg()[0] if hasattr(os, "getloadavg") else 0.0
    cores = os.cpu_count() or 1
    processes: list[ProcessSample] = []
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit():
            continue
        try:
            status = (entry / "status").read_text(encoding="utf-8", errors="replace")
            name = next((line.split("\t")[1].strip() for line in status.splitlines()
                         if line.startswith("Name:")), "?")
            rss_kb = next((int(line.split()[1]) for line in status.splitlines()
                           if line.startswith("VmRSS:")), 0)
        except (OSError, StopIteration, IndexError):
            continue
        processes.append(ProcessSample(name=name, cpu_percent=0.0, memory_mb=round(rss_kb / 1024, 1)))
    processes.sort(key=lambda item: item.memory_mb, reverse=True)
    return Sample(
        at=time.time(),
        cpu_percent=round(min(100.0, (load / cores) * 100), 1),
        memory_percent=round((used / mem_total) * 100, 1) if mem_total else 0.0,
        memory_used_mb=round(used / (1024 * 1024), 1),
        disk_percent=0.0,
        processes=processes[:top],
        own=_own_totals(processes),
        model_loaded=any(process.name.lower().startswith("ollama") for process in processes),
    )


def _own_totals(processes: list[ProcessSample]) -> dict[str, dict]:
    totals: dict[str, dict] = {}
    for piece, names in OWN_PROCESSES.items():
        # Windows reports "StudyLockdownAgent.exe"; the match is on the bare name.
        matched = [
            p for p in processes
            if p.name.lower().removesuffix(".exe") in names or p.name.lower() in names
        ]
        totals[piece] = {
            "processes": len(matched),
            "cpuPercent": round(sum(p.cpu_percent for p in matched), 1),
            "memoryMb": round(sum(p.memory_mb for p in matched), 1),
        }
    return totals


class PerformanceMonitor:
    """Keeps the last hour-ish of samples at the configured rate."""

    def __init__(self, interval: float = DEFAULT_INTERVAL, top: int = 15, history: int = HISTORY_POINTS):
        self.interval = max(2.0, interval)
        self.top = max(1, min(50, top))
        self.history: list[Sample] = []
        self.max_points = max(3, history)
        self._last: float = 0.0
        self._psutil = None
        try:  # optional dependency; the Linux fallback needs nothing
            import psutil  # type: ignore

            self._psutil = psutil
        except ImportError:
            self._psutil = None
        if self._psutil is not None:
            # The first cpu_percent() call has no previous reading and reports a
            # meaningless value (often 100%). Prime it once at construction.
            try:
                self._psutil.cpu_percent(interval=None)
                for proc in self._psutil.process_iter(["cpu_percent"]):
                    pass
            except Exception:  # noqa: BLE001 - priming must never block the monitor
                pass

    def due(self, now: float | None = None) -> bool:
        now = now if now is not None else time.time()
        return (now - self._last) >= self.interval

    def sample(self, force: bool = False) -> Sample | None:
        """Returns a fresh sample, or None when it is not time yet."""
        if not force and not self.due():
            return None
        data = _psutil_reader(self._psutil, self.top) if self._psutil else _proc_reader(self.top)
        self._last = data.at
        self.history.append(data)
        if len(self.history) > self.max_points:
            self.history = self.history[-self.max_points :]
        return data

    def snapshot(self) -> dict:
        latest = self.history[-1] if self.history else None
        return {
            "intervalSeconds": self.interval,
            "points": len(self.history),
            "latest": None if latest is None else {
                "at": latest.at,
                "cpuPercent": latest.cpu_percent,
                "memoryPercent": latest.memory_percent,
                "memoryUsedMb": latest.memory_used_mb,
                "diskPercent": latest.disk_percent,
                "processes": [vars(process) for process in latest.processes],
                "own": latest.own,
                "modelLoaded": latest.model_loaded,
            },
            "history": [
                {"at": point.at, "cpuPercent": point.cpu_percent, "memoryPercent": point.memory_percent}
                for point in self.history
            ],
            "readOnly": True,
            "backend": "psutil" if self._psutil else ("proc" if Path("/proc/meminfo").exists() else "unavailable"),
        }
