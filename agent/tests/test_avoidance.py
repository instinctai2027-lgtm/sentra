"""Avoidance is judged from records, explained in one line, and never contradicts the ledger."""

from __future__ import annotations

import unittest

from study_lockdown.avoidance import AVOIDING, ON_TRACK, Signals, assess


class AvoidanceTests(unittest.TestCase):
    def test_finished_tasks_are_never_called_avoidance(self):
        decision = assess(Signals(tasks_total=3, tasks_done=3, session_minutes=60,
                                  lesson_progress=False, off_topic_streak=9, off_topic_turns=12))
        self.assertEqual(decision.status, ON_TRACK)
        self.assertTrue(decision.allow_off_topic)
        self.assertIn("ماشي", decision.reason_ar)

    def test_forty_minutes_with_no_progress_and_a_streak_is_avoidance(self):
        decision = assess(Signals(tasks_total=3, tasks_done=1, session_minutes=40,
                                  lesson_progress=False, off_topic_streak=4))
        self.assertEqual(decision.status, AVOIDING)
        self.assertFalse(decision.allow_off_topic)
        self.assertIn("هروب", decision.reason_ar)

    def test_progress_in_the_lesson_keeps_it_open(self):
        decision = assess(Signals(tasks_total=3, tasks_done=1, session_minutes=50,
                                  lesson_progress=True, off_topic_streak=5))
        self.assertEqual(decision.status, ON_TRACK)
        self.assertTrue(decision.allow_off_topic)

    def test_a_burst_right_after_starting_is_avoidance(self):
        decision = assess(Signals(tasks_total=2, tasks_done=0, session_minutes=6,
                                  lesson_progress=False, off_topic_turns=3))
        self.assertEqual(decision.status, AVOIDING)
        self.assertIn("نبدأ", decision.reason_ar)

    def test_an_early_question_is_benefit_of_the_doubt(self):
        decision = assess(Signals(tasks_total=2, tasks_done=0, session_minutes=5, off_topic_turns=1))
        self.assertEqual(decision.status, ON_TRACK)
        self.assertTrue(decision.allow_off_topic)

    def test_the_decision_carries_its_evidence(self):
        decision = assess(Signals(tasks_total=3, tasks_done=1, session_minutes=45,
                                  lesson_progress=False, off_topic_streak=5, last_exam_score=62))
        self.assertEqual(decision.basis["tasksDone"], 1)
        self.assertEqual(decision.basis["sessionMinutes"], 45)
        self.assertEqual(decision.basis["lastExamScore"], 62)

    def test_arabic_numbers_appear_in_the_reason(self):
        decision = assess(Signals(tasks_total=3, tasks_done=2, session_minutes=10))
        self.assertIn("٢", decision.reason_ar)
        self.assertIn("٣", decision.reason_ar)
