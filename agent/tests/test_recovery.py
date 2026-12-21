import unittest

from study_lockdown.recovery import generate, hash_code, normalize, verify_code


class RecoveryTests(unittest.TestCase):
    def test_roundtrip(self):
        code = generate()
        salt, digest = hash_code(code)
        self.assertTrue(verify_code(code, salt, digest))
        self.assertTrue(verify_code(code.lower().replace("-", ""), salt, digest))

    def test_wrong_code(self):
        salt, digest = hash_code(generate())
        self.assertFalse(verify_code("AAAAA-BBBBB-CCCCC-DDDDD", salt, digest))

    def test_normalize_strips_separators(self):
        self.assertEqual(normalize("abcde-fghij"), "ABCDEFGHIJ")
