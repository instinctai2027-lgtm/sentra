import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))

import curriculum_ingest as ingest  # noqa: E402

FIXTURE = Path(__file__).parent / "fixtures" / "sample_curriculum.txt"


class IngestTests(unittest.TestCase):
    def setUp(self):
        self.document = ingest.build_document(FIXTURE, "Programming and AI", "2026-2027", None)

    def test_detects_chapters_and_lessons(self):
        kinds = [unit["kind"] for unit in self.document["units"]]
        self.assertEqual(kinds, ["chapter", "lesson", "lesson", "chapter", "lesson", "lesson"])
        titles = [unit["title"] for unit in self.document["units"]]
        self.assertIn("Cybersecurity", titles)
        self.assertIn("Data privacy", titles)

    def test_objectives_only_from_explicit_blocks(self):
        chapter = self.document["units"][0]
        self.assertEqual(chapter["objectives"][:2], [
            "Describe the role of information technology in society",
            "Identify risks of digital identity theft",
        ])
        lesson = self.document["units"][1]
        self.assertEqual(lesson["objectives"], [])

    def test_everything_needs_review_and_keeps_source_hash(self):
        self.assertTrue(all(unit["needs_review"] for unit in self.document["units"]))
        self.assertEqual(len(self.document["sourceSha256"]), 64)
        self.assertEqual(self.document["status"], "draft")
        self.assertTrue(self.document["warnings"])

    def test_body_is_a_verbatim_slice(self):
        lesson = self.document["units"][1]
        self.assertIn("Text about digital citizenship", lesson["body"])


if __name__ == "__main__":
    unittest.main()
