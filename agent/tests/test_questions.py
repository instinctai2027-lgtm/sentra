"""The question bank and the exam paper: composition rules, marking, and the record.

Two rules decide what a paper may contain, and both are tested here: official items
come first, and an item is never given an answer its source did not print.
"""

import tempfile
import unittest
from pathlib import Path

from study_lockdown.questions import OFFICIAL_SHARE, QuestionBank


def bank():
    return QuestionBank(Path(tempfile.mkdtemp(prefix="sl-bank-")))


def add_official(bank, count, subject="history", page=1):
    ids = []
    for index in range(count):
        result = bank.add_item(subject, f"سؤال رسمي رقم {index} عن الدرس؟", kind="mcq",
                               choices=["أ", "ب", "ج", "د"], source="official", page=page + index)
        ids.append(result["id"])
    return ids


def add_manual(bank, count, subject="history", with_answer=True):
    ids = []
    for index in range(count):
        result = bank.add_item(subject, f"سؤال من عندي رقم {index}", kind="mcq",
                               choices=["أ", "ب", "ج", "د"], answer="1" if with_answer else None)
        ids.append(result["id"])
    return ids


class CompositionTests(unittest.TestCase):
    def test_official_items_take_the_larger_share_of_a_paper(self):
        bank_ = bank()
        add_official(bank_, 20)
        add_manual(bank_, 20)
        paper = bank_.compose("history", 10)
        self.assertEqual(len(paper), 10)
        official = [item for item in paper if item["source"] == "official"]
        self.assertGreaterEqual(len(official), int(round(10 * OFFICIAL_SHARE)))

    def test_a_paper_uses_manual_items_when_official_ones_run_out(self):
        bank_ = bank()
        add_official(bank_, 2)
        add_manual(bank_, 5)
        paper = bank_.compose("history", 5)
        self.assertEqual(len(paper), 5)
        self.assertEqual(sum(1 for item in paper if item["source"] == "official"), 2)

    def test_a_paper_never_repeats_an_item_until_the_pool_is_used(self):
        bank_ = bank()
        add_official(bank_, 5)
        first = [item["id"] for item in bank_.compose("history", 5)]
        second = [item["id"] for item in bank_.compose("history", 5)]
        self.assertEqual(sorted(first), sorted(second), "the pool is five items, so the second paper reuses it")
        bank_.add_item("history", "سؤال سادس", kind="mcq", choices=["أ", "ب"], answer="0")
        third = bank_.compose("history", 3)
        self.assertEqual(len({item["id"] for item in third}), 3)

    def test_an_empty_subject_composes_nothing(self):
        self.assertEqual(bank().compose("arabic", 5), [])

    def test_duplicate_questions_are_not_stored_twice(self):
        bank_ = bank()
        first = bank_.add_item("history", "ما عاصمة مصر؟", kind="mcq", choices=["أ", "ب"], answer="0")
        second = bank_.add_item("history", "ما عاصمة مصر؟", kind="mcq", choices=["أ", "ب"], answer="0")
        self.assertFalse(first["duplicate"])
        self.assertTrue(second["duplicate"])
        self.assertEqual(bank_.summary()["total"], 1)


class MarkingTests(unittest.TestCase):
    def test_a_written_answer_is_marked_automatically(self):
        bank_ = bank()
        add_manual(bank_, 2)
        attempt = bank_.start_attempt("history", 2)
        answers = [{"itemId": item["id"], "choice": "1"} for item in attempt["items"]]
        review = bank_.submit(attempt["attemptId"], answers)
        self.assertEqual(review["autoScore"], 2)
        self.assertEqual(review["pendingMarking"], 0)

    def test_an_official_item_without_a_printed_answer_is_marked_by_hand(self):
        bank_ = bank()
        add_official(bank_, 1)
        attempt = bank_.start_attempt("history", 1)
        item = attempt["items"][0]
        self.assertIsNone(item.get("answer"))
        review = bank_.submit(attempt["attemptId"], [{"itemId": item["id"], "choice": "0"}])
        self.assertEqual(review["autoScore"], 0)
        self.assertEqual(review["pendingMarking"], 1)
        marked = bank_.mark(attempt["attemptId"], item["id"], True)
        self.assertEqual(marked["selfScore"], 1)
        self.assertEqual(marked["selfMarked"], 1)

    def test_a_verified_answer_starts_marking_automatically(self):
        bank_ = bank()
        ids = add_official(bank_, 1)
        bank_.verify_answer(ids[0], "2")
        attempt = bank_.start_attempt("history", 1)
        review = bank_.submit(attempt["attemptId"], [{"itemId": ids[0], "choice": "2"}])
        self.assertEqual(review["autoScore"], 1)

    def test_an_answer_outside_the_choices_is_refused(self):
        bank_ = bank()
        ids = add_official(bank_, 1)
        with self.assertRaises(ValueError):
            bank_.verify_answer(ids[0], "999")

    def test_the_paper_shown_during_the_exam_carries_no_answers(self):
        bank_ = bank()
        add_manual(bank_, 2)
        attempt = bank_.start_attempt("history", 2)
        payload = repr(attempt)
        self.assertNotIn("'answer'", payload)
        self.assertNotIn("answer", attempt["items"][0])

    def test_a_submitted_paper_cannot_be_submitted_twice(self):
        bank_ = bank()
        add_manual(bank_, 1)
        attempt = bank_.start_attempt("history", 1)
        bank_.submit(attempt["attemptId"], [])
        with self.assertRaises(ValueError):
            bank_.submit(attempt["attemptId"], [])

    def test_the_report_counts_only_submitted_papers(self):
        bank_ = bank()
        add_manual(bank_, 3)
        first = bank_.start_attempt("history", 2)
        bank_.submit(first["attemptId"], [{"itemId": first["items"][0]["id"], "choice": "1"}])
        bank_.start_attempt("history", 1)
        report = bank_.report()
        self.assertEqual(len(report["subjects"]), 1)
        self.assertEqual(report["subjects"][0]["attempts"], 1)
        self.assertEqual(report["subjects"][0]["auto"], 1)

    def test_an_attempt_that_does_not_exist_is_refused(self):
        with self.assertRaises(ValueError):
            bank().submit("exam-nope", [])


class BundledItemsTests(unittest.TestCase):
    """The official items ship with the installer: a fresh install must open with a bank."""

    def test_the_bundled_assessments_import_once(self):
        from study_lockdown.questions import import_bundled

        bank_ = bank()
        first = import_bundled(bank_, Path(__file__).resolve().parents[1] / "study_lockdown" / "assessments")
        self.assertGreater(first["created"], 0)
        summary = bank_.summary()
        self.assertGreater(summary["total"], 0)
        again = import_bundled(bank_, Path(__file__).resolve().parents[1] / "study_lockdown" / "assessments")
        self.assertEqual(again["created"], 0)
        self.assertEqual(again["duplicates"], first["created"])

    def test_every_bundled_item_carries_its_page_and_no_answer(self):
        from study_lockdown.questions import import_bundled

        bank_ = bank()
        import_bundled(bank_, Path(__file__).resolve().parents[1] / "study_lockdown" / "assessments")
        items = bank_.items(limit=500)
        self.assertTrue(items)
        for item in items:
            self.assertTrue(item["page"], f"no page reference on {item['prompt'][:40]}")
            self.assertEqual(item["answer_source"], "none", "an answer appeared that no source printed")


class ImportTests(unittest.TestCase):
    def test_an_extracted_file_keeps_its_page_and_arrives_unanswered(self):
        bank_ = bank()
        result = bank_.import_items({
            "subject": "history",
            "sourceFilename": "assessments.pdf",
            "items": [
                {"prompt": "دلل على أهمية قناة السويس؟", "kind": "open", "page": 12},
                {"prompt": "اختر: أي العبارات صحيحة؟", "kind": "mcq", "choices": ["أ", "ب"], "page": 13},
            ],
        })
        self.assertEqual(result["created"], 2)
        items = bank_.items("history")
        self.assertEqual({item["page"] for item in items}, {12, 13})
        self.assertTrue(all(item["answer_source"] == "none" for item in items))

    def test_an_item_without_choices_is_refused_for_a_multiple_choice(self):
        with self.assertRaises(ValueError):
            bank().add_item("history", "سؤال بلا اختيارات", kind="mcq", choices=["أ"], answer="0")


if __name__ == "__main__":
    unittest.main()
