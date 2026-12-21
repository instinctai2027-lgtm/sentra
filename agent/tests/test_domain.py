import unittest

from study_lockdown.domain import Allowlist, DomainError, normalize


class NormalizeTests(unittest.TestCase):
    def test_bare_domain_is_exact(self):
        self.assertEqual(normalize("Example.com"), ("example.com", "exact"))

    def test_url_and_path_are_stripped(self):
        self.assertEqual(normalize("https://Docs.Python.org/3/library?q=1"), ("docs.python.org", "exact"))

    def test_wildcard_becomes_suffix(self):
        self.assertEqual(normalize("*.github.com"), ("github.com", "suffix"))

    def test_ip_literal(self):
        self.assertEqual(normalize("1.2.3.4"), ("1.2.3.4", "ip"))

    def test_rejects_public_suffix_and_garbage(self):
        for bad in ["*.com", "com", "not a domain", "exa mple.com", "*.*.com", "example..com"]:
            with self.assertRaises(DomainError, msg=bad):
                normalize(bad)


class AllowlistTests(unittest.TestCase):
    def setUp(self):
        self.list = Allowlist([
            {"pattern": "github.com", "kind": "suffix"},
            {"pattern": "docs.python.org", "kind": "exact"},
            {"pattern": "1.2.3.4", "kind": "ip"},
        ])

    def test_suffix_covers_subdomains_and_bare(self):
        self.assertTrue(self.list.allows("github.com"))
        self.assertTrue(self.list.allows("api.github.com"))
        self.assertTrue(self.list.allows("a.b.github.com"))

    def test_exact_does_not_cover_subdomains(self):
        self.assertTrue(self.list.allows("docs.python.org"))
        self.assertFalse(self.list.allows("evil.docs.python.org"))

    def test_default_deny(self):
        for host in ["youtube.com", "github.com.evil.tld", "notgithub.com", "1.2.3.5", ""]:
            self.assertFalse(self.list.allows(host), host)

    def test_ip_allowlist(self):
        self.assertTrue(self.list.allows("1.2.3.4"))
        self.assertFalse(self.list.allows("1.2.3.5"))
