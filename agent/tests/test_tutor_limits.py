"""Off-topic allowance: study questions are never refused, chatter runs out."""

from __future__ import annotations

import json
import unittest

from study_lockdown.tutor_limits import (
    ALLOWANCE_MESSAGE_AR,
    Allowance,
    classify_with_model,
    looks_like_curriculum,
)


class Chunk:
    def __init__(self, score=None):
        self.title = "بناء الدولة المصرية"
        self.page = 9
        self.unit_id = "u1"
        self.score = score


class FakeModel:
    def __init__(self, reply='{"on_topic": false}', online=True):
        self.reply = reply
        self.online = online
        self.calls = 0

    def available(self):
        return self.online

    def chat(self, messages):
        self.calls += 1
        yield self.reply


class AllowanceTests(unittest.TestCase):
    def test_curriculum_question_never_spends_the_allowance(self):
        allowance = Allowance(per_session=1, per_day=1)
        self.assertTrue(looks_like_curriculum("اشرحلي بناء الدولة", [Chunk(score=0.9)]))
        self.assertEqual(allowance.used_session, 0)

    def test_off_topic_turns_are_counted_and_then_stop(self):
        allowance = Allowance(per_session=2, per_day=5)
        allowance.charge("s1")
        allowance.charge("s1")
        self.assertTrue(allowance.exhausted())
        state = allowance.state()
        self.assertEqual(state["remainingSession"], 0)
        self.assertEqual(state["remainingDay"], 3)

    def test_a_new_session_resets_the_session_count_not_the_day(self):
        allowance = Allowance(per_session=2, per_day=5)
        allowance.charge("s1")
        allowance.charge("s1")
        self.assertTrue(allowance.exhausted())
        allowance._roll("s2")
        self.assertFalse(allowance.exhausted())
        self.assertEqual(allowance.used_day, 2)

    def test_the_daily_cap_holds_across_sessions(self):
        allowance = Allowance(per_session=10, per_day=3)
        allowance.charge("s1")
        allowance.charge("s1")
        allowance.charge("s1")
        allowance._roll("s2")
        self.assertTrue(allowance.exhausted())

    def test_classifier_reads_the_model_json(self):
        self.assertFalse(classify_with_model(FakeModel('{"on_topic": false}'), "مين كسب الماتش؟"))
        self.assertTrue(classify_with_model(FakeModel('{"on_topic": true}'), "اشرح الدرس"))

    def test_classifier_failure_is_unknown_not_off_topic(self):
        self.assertIsNone(classify_with_model(FakeModel("not json"), "سؤال"))
        self.assertIsNone(classify_with_model(FakeModel(online=False), "سؤال"))

    def test_refusal_message_is_friendly_and_redirects(self):
        self.assertIn("نرجع", ALLOWANCE_MESSAGE_AR)
        self.assertIn("المنهج", ALLOWANCE_MESSAGE_AR)
        self.assertTrue(ALLOWANCE_MESSAGE_AR.startswith("خلصت"))
