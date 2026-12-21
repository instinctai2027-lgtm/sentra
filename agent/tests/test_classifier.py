"""Content check: nothing is accepted on the strength of its name."""

from __future__ import annotations

import json
import unittest
from pathlib import Path
import tempfile

from study_lockdown.classifier import ContentClassifier, ExtractionError, extract_text, parse_verdict


class FakeOllama:
    def __init__(self, reply: str | None = None, online: bool = True):
        self.reply = reply or json.dumps({"study": True, "kind": "textbook", "reason_ar": "كتاب"})
        self.online = online
        self.calls = []

    def available(self) -> bool:
        return self.online

    def chat(self, messages):
        self.calls.append(messages)
        yield self.reply


STUDY_TEXT = (
    "الوحدة الأولى: مصر بين الماضي والحاضر. الدرس الأول: بناء الدولة المصرية. "
    "يتناول الدرس مفهوم الدولة وأركانها، ثم يعرض أسئلة تقويم في نهاية الدرس. " * 3
)
FUN_TEXT = (
    "Welcome to the game! Level 3 unlocked. Collect coins, defeat the boss and share "
    "your high score with friends. Download the new season pass for more skins. " * 3
)


def write(tmp: Path, name: str, body: str) -> Path:
    path = tmp / name
    path.write_text(body, encoding="utf-8")
    return path


class ClassifierTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="sl-classify-"))

    def test_accepts_text_the_model_calls_study_material(self):
        model = FakeOllama()
        verdict = ContentClassifier(model).classify_file(write(self.tmp, "lesson.txt", STUDY_TEXT))
        self.assertTrue(verdict["study"])
        self.assertEqual(verdict["kind"], "textbook")
        self.assertTrue(verdict["reasonAr"])

    def test_rejects_entertainment_the_model_flags(self):
        model = FakeOllama(json.dumps({"study": False, "kind": "entertainment",
                                       "reason_ar": "ده محتوى لعبة مش مادة دراسية"}))
        verdict = ContentClassifier(model).classify_file(write(self.tmp, "notes.txt", FUN_TEXT))
        self.assertFalse(verdict["study"])
        self.assertEqual(verdict["kind"], "entertainment")

    def test_filename_never_decides(self):
        """A file called homework.pdf full of game text is still judged on its content."""
        model = FakeOllama(json.dumps({"study": False, "kind": "entertainment", "reason_ar": "لعبة"}))
        verdict = ContentClassifier(model).classify_file(write(self.tmp, "homework.txt", FUN_TEXT))
        self.assertFalse(verdict["study"])
        self.assertEqual(len(model.calls), 1)

    def test_model_offline_holds_the_file_instead_of_accepting_it(self):
        model = FakeOllama(online=False)
        verdict = ContentClassifier(model).classify_file(write(self.tmp, "lesson.txt", STUDY_TEXT))
        self.assertTrue(verdict.get("modelOffline"))
        self.assertFalse(verdict["study"])
        self.assertIn("موديل", verdict["reasonAr"])
        self.assertEqual(model.calls, [])

    def test_unclear_model_reply_is_a_hold_not_an_accept(self):
        model = FakeOllama("I think it is probably fine?")
        verdict = ContentClassifier(model).classify_file(write(self.tmp, "lesson.txt", STUDY_TEXT))
        self.assertTrue(verdict.get("modelOffline"))
        self.assertFalse(verdict["study"])

    def test_empty_or_tiny_file_is_rejected(self):
        verdict = ContentClassifier(FakeOllama()).classify_file(write(self.tmp, "empty.txt", "hi"))
        self.assertFalse(verdict["study"])
        self.assertFalse(verdict.get("modelOffline"))

    def test_unknown_type_cannot_be_read_and_is_rejected(self):
        path = self.tmp / "installer.exe"
        path.write_bytes(b"MZ\x00\x00")
        with self.assertRaises(ExtractionError):
            extract_text(path)
        verdict = ContentClassifier(FakeOllama()).classify_file(path)
        self.assertFalse(verdict["study"])

    def test_image_without_readable_text_is_held_not_accepted(self):
        path = self.tmp / "worksheet.png"
        path.write_bytes(b"\x89PNG\r\n\x1a\n")
        verdict = ContentClassifier(FakeOllama()).classify_file(path)
        self.assertTrue(verdict.get("modelOffline"))
        self.assertFalse(verdict["study"])
        self.assertTrue("OCR" in verdict["reasonAr"] or "مراجعة يدوية" in verdict["reasonAr"])

    def test_image_text_goes_through_the_normal_check(self):
        """With OCR available, a readable scan is judged on its words like any other file."""
        from unittest import mock

        path = self.tmp / "worksheet.png"
        path.write_bytes(b"\x89PNG\r\n\x1a\n")
        with mock.patch("study_lockdown.classifier.ocr.available", return_value=True), \
             mock.patch("study_lockdown.classifier.ocr.ocr_image", return_value=STUDY_TEXT):
            verdict = ContentClassifier(FakeOllama()).classify_file(path)
        self.assertTrue(verdict["study"])

    def test_parse_verdict_tolerates_prose_around_the_json(self):
        parsed = parse_verdict('Sure:\n{"study": true, "kind": "notes", "reason_ar": "ملاحظات"}\nthanks')
        self.assertTrue(parsed["study"])
        self.assertEqual(parsed["kind"], "notes")


class SyncClassifyTests(unittest.TestCase):
    def test_classify_command_returns_the_verdict(self):
        from study_lockdown.config import AgentConfig
        from study_lockdown.state import StateStore
        from study_lockdown.sync import SyncClient

        class FakeSync(SyncClient):
            def _fetch_file(self, file_id):
                return STUDY_TEXT.encode(), "lesson.txt"

        tmp = Path(tempfile.mkdtemp())
        store = StateStore(tmp)
        config = AgentConfig(agent_id="a", token="t", server_url="http://example.invalid")
        client = FakeSync(config, store, engine=None, ollama=FakeOllama())
        result = client._classify_file({"fileId": "00000000-0000-0000-0000-000000000000"})
        self.assertTrue(result["study"])
        self.assertEqual(result["fileId"], "00000000-0000-0000-0000-000000000000")

    def test_fetch_failure_holds_the_file(self):
        from study_lockdown.config import AgentConfig
        from study_lockdown.state import StateStore
        from study_lockdown.sync import SyncClient

        class BrokenSync(SyncClient):
            def _fetch_file(self, file_id):
                raise OSError("offline")

        tmp = Path(tempfile.mkdtemp())
        store = StateStore(tmp)
        config = AgentConfig(agent_id="a", token="t", server_url="http://example.invalid")
        result = BrokenSync(config, store, engine=None)._classify_file({"fileId": "x"})
        self.assertTrue(result.get("modelOffline"))
        self.assertFalse(result["study"])
