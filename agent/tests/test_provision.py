"""First-run AI setup: the model follows the machine, and a failure says why."""

import io
import tempfile
import unittest
import urllib.error
from pathlib import Path

from study_lockdown import provision
from study_lockdown.provision import (
    LARGE_MODEL, SMALL_MODEL, Provisioner, _percent_from, pick_model,
)


class FakeResponse(io.BytesIO):
    def __init__(self, payload: bytes, status: int = 200, headers: dict | None = None):
        super().__init__(payload)
        self.status = status
        self.headers = headers or {}

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def make(**kwargs):
    directory = Path(tempfile.mkdtemp(prefix="sl-provision-"))
    return Provisioner(directory, **kwargs)


class ModelChoiceTests(unittest.TestCase):
    def test_a_small_machine_gets_the_small_model(self):
        choice = pick_model(4.0)
        self.assertEqual(choice["model"], SMALL_MODEL)
        self.assertIn("4.0", choice["reason"])

    def test_a_larger_machine_gets_the_large_model(self):
        self.assertEqual(pick_model(16.0)["model"], LARGE_MODEL)
        self.assertEqual(pick_model(8.0)["model"], LARGE_MODEL)

    def test_unknown_memory_does_not_silently_downgrade(self):
        self.assertEqual(pick_model(0.0)["model"], LARGE_MODEL)


class DownloadTests(unittest.TestCase):
    def test_a_download_reports_progress_and_lands_on_disk(self):
        payload = b"x" * 2_000_000
        provisioner = make(opener=lambda request: FakeResponse(
            payload, headers={"Content-Length": str(len(payload))}))
        target = provisioner._installer_path()
        provisioner._download("https://example.test/OllamaSetup.exe", target)
        self.assertEqual(target.stat().st_size, len(payload))
        self.assertEqual(provisioner.state()["percent"], 100)

    def test_an_interrupted_download_resumes_instead_of_starting_over(self):
        target_dir = Path(tempfile.mkdtemp(prefix="sl-resume-"))
        target = target_dir / "OllamaSetup.exe"
        target.write_bytes(b"a" * 1_000_000)
        seen = {}

        def opener(request):
            seen["range"] = request.get_header("Range")
            return FakeResponse(b"b" * 1_000_000, status=206, headers={"Content-Length": "1000000"})

        provisioner = Provisioner(target_dir, opener=opener, download_root=target_dir)
        provisioner._download("https://example.test/OllamaSetup.exe", target)
        self.assertEqual(seen["range"], "bytes=1000000-")
        self.assertEqual(target.stat().st_size, 2_000_000)

    def test_no_internet_is_a_plain_message_not_a_spinner(self):
        def opener(request):
            raise urllib.error.URLError("no route to host")

        provisioner = make(opener=opener)
        state = provisioner.start(background=False)
        self.assertEqual(state["phase"], "offline")
        self.assertIn("إنترنت", state["message"])

    def test_a_cancelled_setup_stops(self):
        provisioner = make(opener=lambda request: FakeResponse(b"x", headers={"Content-Length": "1"}))
        provisioner.cancel()
        self.assertEqual(provisioner.state()["phase"], "idle")


class ProgressTests(unittest.TestCase):
    def test_pull_output_is_read_as_a_percentage(self):
        self.assertEqual(_percent_from("pulling 5f4a:  42% ▕████      ▏"), 42)
        self.assertIsNone(_percent_from("verifying sha256 digest"))


class StateTests(unittest.TestCase):
    def test_a_fresh_install_starts_idle_and_names_the_model(self):
        state = make().state()
        self.assertEqual(state["phase"], "idle")
        self.assertIn(state["model"], (SMALL_MODEL, LARGE_MODEL))
        self.assertFalse(state["cancellable"])

    def test_the_state_carries_the_reason_for_the_model(self):
        state = make().state()
        self.assertTrue(state["reason"])
        self.assertIn("رام", state["reason"])


if __name__ == "__main__":
    unittest.main()
