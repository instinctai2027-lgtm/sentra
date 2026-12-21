"""The account on the laptop: the app has to work with no website at all."""

import tempfile
import unittest
from pathlib import Path

from study_lockdown.profile import LocalProfile


def profile():
    return LocalProfile(Path(tempfile.mkdtemp(prefix="sl-profile-")))


class ProfileTests(unittest.TestCase):
    def test_a_fresh_laptop_is_not_set_up(self):
        state = profile().status()
        self.assertFalse(state["setupComplete"])
        self.assertEqual(state["subjects"], ["arabic", "english", "history", "programming"])

    def test_saving_the_account_completes_setup(self):
        subject = profile()
        saved = subject.save({"name": "إياد", "subjects": ["history", "arabic"], "dailyGoalMinutes": 90})
        self.assertTrue(saved["setupComplete"])
        self.assertEqual(saved["name"], "إياد")
        self.assertEqual(saved["subjects"], ["history", "arabic"])
        self.assertEqual(subject.status()["dailyGoalMinutes"], 90)

    def test_a_nameless_account_is_refused(self):
        with self.assertRaises(ValueError):
            profile().save({"name": "  ", "subjects": ["history"]})

    def test_an_account_with_no_subject_is_refused(self):
        with self.assertRaises(ValueError):
            profile().save({"name": "إياد", "subjects": []})

    def test_the_daily_goal_has_bounds(self):
        with self.assertRaises(ValueError):
            profile().save({"name": "إياد", "subjects": ["history"], "dailyGoalMinutes": 5})

    def test_an_activation_code_is_optional_and_never_leaves_the_laptop(self):
        subject = profile()
        subject.save({"name": "إياد", "subjects": ["history"]})
        self.assertFalse(subject.status()["activation"]["activated"])
        activated = subject.activate("A1B2C-3D4E5-F6G7H")
        self.assertTrue(activated["activation"]["activated"])
        self.assertTrue(activated["activation"]["codeSet"])
        self.assertNotIn("code", activated["activation"], "the code itself must not be returned")

    def test_a_malformed_code_is_refused(self):
        with self.assertRaises(ValueError):
            profile().activate("hello")

    def test_the_code_can_be_removed_again(self):
        subject = profile()
        subject.activate("A1B2C-3D4E5-F6G7H")
        self.assertFalse(subject.deactivate()["activation"]["activated"])


if __name__ == "__main__":
    unittest.main()
