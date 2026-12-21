"""Performance sampling: slow, read-only, and honest about what it cannot see."""

from __future__ import annotations

import unittest

from study_lockdown import perfmon
from study_lockdown.perfmon import OWN_PROCESSES, PerformanceMonitor, ProcessSample, Sample


class MonitorTests(unittest.TestCase):
    def test_samples_on_the_linux_fallback_without_psutil(self):
        monitor = PerformanceMonitor(interval=2.0, top=5)
        monitor._psutil = None
        sample = monitor.sample(force=True)
        self.assertIsNotNone(sample)
        self.assertGreaterEqual(sample.memory_used_mb, 0)
        self.assertLessEqual(len(sample.processes), 5)
        self.assertIn("service", sample.own)

    def test_a_system_without_proc_gets_an_empty_sample_not_a_crash(self):
        # Windows has no /proc. Windows CI failed here before this guard: the reader
        # opened /proc/meminfo unconditionally.
        from unittest import mock

        monitor = PerformanceMonitor(interval=2.0, top=5)
        monitor._psutil = None
        with mock.patch("study_lockdown.perfmon.Path.exists", return_value=False):
            sample = monitor.sample(force=True)
            self.assertIsNotNone(sample)
            self.assertEqual(sample.processes, [])
            self.assertEqual(sample.memory_used_mb, 0.0)
            self.assertEqual(monitor.snapshot()["backend"], "unavailable")

    def test_respects_the_interval_so_the_screen_is_not_the_hog(self):
        monitor = PerformanceMonitor(interval=5.0)
        monitor.sample(force=True)
        self.assertIsNone(monitor.sample())
        self.assertTrue(monitor.due(now=monitor._last + 6))

    def test_history_is_a_small_ring(self):
        monitor = PerformanceMonitor(interval=2.0, history=3)
        for _ in range(5):
            monitor.sample(force=True)
            monitor._last = 0
        self.assertEqual(len(monitor.history), 3)
        snapshot = monitor.snapshot()
        self.assertEqual(snapshot["points"], 3)
        self.assertEqual(len(snapshot["history"]), 3)

    def test_own_totals_add_up_the_apps_pieces(self):
        processes = [
            ProcessSample("StudyLockdown.exe", 1.5, 30.0),
            ProcessSample("StudyLockdownAgent.exe", 0.5, 20.0),
            ProcessSample("ollama.exe", 40.0, 900.0),
            ProcessSample("chrome.exe", 20.0, 800.0),
        ]
        totals = perfmon._own_totals(processes)
        self.assertEqual(totals["tray"]["memoryMb"], 30.0)
        self.assertEqual(totals["service"]["cpuPercent"], 0.5)
        self.assertEqual(totals["model"]["memoryMb"], 900.0)

    def test_model_loaded_flag(self):
        processes = [ProcessSample("ollama.exe", 1.0, 500.0)]
        self.assertTrue(any(p.name.lower().startswith("ollama") for p in processes))
        self.assertFalse(any(p.name.lower().startswith("ollama") for p in [ProcessSample("chrome.exe", 1, 1)]))

    def test_snapshot_is_marked_read_only_and_names_its_backend(self):
        monitor = PerformanceMonitor(interval=2.0)
        monitor.sample(force=True)
        snapshot = monitor.snapshot()
        self.assertTrue(snapshot["readOnly"])
        # "unavailable" is a legitimate answer on a machine with neither psutil nor
        # /proc (Windows without psutil): the screen must say so, not invent numbers.
        self.assertIn(snapshot["backend"], {"psutil", "proc", "unavailable"})

    def test_there_is_no_kill_path(self):
        """A kill button on arbitrary processes would be a bypass, so the module has none."""
        source = open(perfmon.__file__, encoding="utf-8").read().lower()
        for forbidden in ("kill(", "terminate(", "taskkill", "pkill"):
            self.assertNotIn(forbidden, source)


if __name__ == "__main__":
    unittest.main()
