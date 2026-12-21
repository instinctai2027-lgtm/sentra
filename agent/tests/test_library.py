"""The curriculum on the laptop, and the endpoints the app reads it through."""

import json
import tempfile
import unittest
from pathlib import Path

from study_lockdown.library import CurriculumLibrary
from study_lockdown.localapi import LOCAL_TOKEN_HEADER, LocalService
from tests.helpers import make_engine

TOKEN = "local-token-for-tests"
BUNDLED = Path(__file__).resolve().parents[1] / "study_lockdown" / "curriculum"


def outline(subject="History", units=3):
    return {
        "documentId": f"doc-{subject}",
        "subject": subject,
        "academicYear": "2026-2027",
        "sourceFilename": f"{subject}.pdf",
        "pageCount": 40,
        "units": [
            {"kind": "lesson", "title": f"{subject} lesson {index}", "ordinal": index, "pageStart": index * 10}
            for index in range(1, units + 1)
        ],
    }


class LibraryTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(tempfile.mkdtemp(prefix="sentra-lib-"))
        self.library = CurriculumLibrary(self.directory)

    def test_imports_units_and_counts_them(self):
        result = self.library.import_outline(outline())
        self.assertEqual(result["unitsCreated"], 3)
        self.assertEqual(self.library.count(), {"documents": 1, "units": 3})
        self.assertEqual(self.library.subjects()[0]["subject"], "History")

    def test_a_repeat_import_is_a_no_op(self):
        self.library.import_outline(outline())
        again = self.library.import_outline(outline())
        self.assertTrue(again["duplicate"])
        self.assertEqual(again["unitsCreated"], 0)

    def test_units_can_be_filtered_by_subject(self):
        self.library.import_outline(outline("History"))
        self.library.import_outline(outline("Arabic"))
        self.assertEqual(len(self.library.units(subject="Arabic")), 3)
        self.assertEqual(len(self.library.units()), 6)

    def test_every_unit_arrives_marked_for_review(self):
        self.library.import_outline(outline())
        self.assertTrue(all(unit["needs_review"] == 1 for unit in self.library.units()))

    def test_the_bundled_curriculum_imports_and_skips_the_handout(self):
        if not BUNDLED.exists():
            self.skipTest("bundled curriculum not present")
        results = self.library.import_directory(BUNDLED)
        counts = self.library.count()
        self.assertGreaterEqual(counts["documents"], 10)
        self.assertGreater(counts["units"], 100)
        self.assertFalse(any("teacher-handout" in str(item.get("source", "")) for item in results))


class CurriculumEndpointTests(unittest.TestCase):
    def setUp(self):
        engine, store, config, *_ = make_engine()
        self.library = CurriculumLibrary(Path(tempfile.mkdtemp(prefix="sentra-lib-")))
        self.library.import_outline(outline())
        self.service = LocalService(engine, store, TOKEN, config, library=self.library)
        self.port = self.service.start_background(port=0)

    def tearDown(self):
        self.service.stop_background()

    def get(self, path):
        import urllib.request

        request = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}")
        request.add_header(LOCAL_TOKEN_HEADER, TOKEN)
        with urllib.request.urlopen(request, timeout=5) as response:
            return json.loads(response.read().decode() or "{}")

    def test_the_window_can_read_the_curriculum_without_a_website(self):
        body = self.get("/curriculum")
        self.assertEqual(body["counts"], {"documents": 1, "units": 3})
        self.assertEqual(body["subjects"][0]["subject"], "History")

    def test_the_subject_filter_is_honoured(self):
        self.library.import_outline(outline("Arabic"))
        body = self.get("/curriculum?subject=Arabic")
        self.assertEqual(len(body["units"]), 3)
        self.assertTrue(all(unit["subject"] == "Arabic" for unit in body["units"]))

    def test_senna_reports_the_tutor_that_is_not_running(self):
        body = self.get("/senna")
        self.assertFalse(body["tutor"]["ok"])
        self.assertFalse(body["examActive"])
