"""The student chooses where answers come from: his laptop, or a key he pasted.

What matters for trust here: the key is his, it stays on his machine, the window is never
told what it is, and a hosted failure says exactly what failed and offers the local path
back in one step.
"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from study_lockdown.ai_settings import AiSettings
from study_lockdown.localapi import LocalService
from study_lockdown.tutor import Chunk, HostedProvider, TutorService
from tests.helpers import make_engine


class SettingsTests(unittest.TestCase):
    def test_local_is_the_default(self):
        with tempfile.TemporaryDirectory() as tmp:
            settings = AiSettings(tmp)
            self.assertEqual(settings.load()["mode"], "local")
            self.assertFalse(settings.public()["hasKey"])

    def test_the_key_is_saved_but_never_returned(self):
        with tempfile.TemporaryDirectory() as tmp:
            settings = AiSettings(tmp)
            settings.save(mode="hosted", api_key="sk-test-1234567890", model="gpt-4o-mini")
            public = settings.public()
            self.assertTrue(public["hasKey"])
            self.assertEqual(public["keyHint"], "…7890")
            self.assertNotIn("apiKey", public)
            # It is on disk in his own folder, and readable only by him.
            raw = json.loads((Path(tmp) / "ai.json").read_text(encoding="utf-8"))
            self.assertEqual(raw["apiKey"], "sk-test-1234567890")

    def test_switching_back_to_local_keeps_the_key_until_he_clears_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            settings = AiSettings(tmp)
            settings.save(mode="hosted", api_key="sk-1", model="m")
            settings.save(mode="local")
            self.assertEqual(settings.load()["mode"], "local")
            self.assertTrue(settings.public()["hasKey"])
            settings.save(clear_key=True)
            self.assertFalse(settings.public()["hasKey"])

    def test_hosted_without_a_key_is_not_ready(self):
        with tempfile.TemporaryDirectory() as tmp:
            settings = AiSettings(tmp)
            settings.save(mode="hosted", model="gpt-4o-mini")
            ready, reason = settings.ready()
            self.assertFalse(ready)
            self.assertEqual(reason, "no_key")


class HostedProviderTests(unittest.TestCase):
    def test_a_rejected_key_is_named_as_such(self):
        provider = HostedProvider("https://example.invalid/v1", "sk-bad", "gpt-4o-mini")

        def boom(*args, **kwargs):
            raise urllib.error.HTTPError(provider.endpoint(), 401, "unauthorized", {}, None)

        import study_lockdown.tutor as module

        original = module.urllib.request.urlopen
        module.urllib.request.urlopen = boom
        try:
            result = provider.ask("سؤال", [])
        finally:
            module.urllib.request.urlopen = original
        self.assertEqual(result["error"], "hosted_key_rejected")
        self.assertIn("المفتاح", result["message"])

    def test_an_unreachable_provider_says_so(self):
        provider = HostedProvider("http://127.0.0.1:9/v1", "sk-1", "m")

        def boom(*args, **kwargs):
            raise urllib.error.URLError("refused")

        import study_lockdown.tutor as module

        original = module.urllib.request.urlopen
        module.urllib.request.urlopen = boom
        try:
            result = provider.ask("سؤال", [])
        finally:
            module.urllib.request.urlopen = original
        self.assertEqual(result["error"], "hosted_unreachable")


class RoutingTests(unittest.TestCase):
    def _service(self, settings):
        index = type("Idx", (), {"search": lambda self, q: [Chunk("u1", "درس", 4, "نص")],
                                 "search_hybrid": lambda self, q, embed: [Chunk("u1", "درس", 4, "نص")],
                                 "count": lambda self: 1})()
        ollama = type("Oll", (), {"model": "local", "available": lambda self: True,
                                  "embed": lambda self, text: [0.1] * 4})()
        return TutorService(index=index, ollama=ollama, signing_key="k", ai_settings=settings,
                            store=None)

    def test_hosted_mode_answers_from_the_provider_not_the_laptop(self):
        with tempfile.TemporaryDirectory() as tmp:
            settings = AiSettings(tmp)
            settings.save(mode="hosted", api_key="sk-1", model="gpt-4o-mini")
            service = self._service(settings)
            seen = {}

            def fake_ask(self, question, chunks, timeout=60):
                seen["called"] = True
                return {"answer": "إجابة من المزوّد", "hosted": True, "model": self.model}

            import study_lockdown.tutor as module

            original = module.HostedProvider.ask
            module.HostedProvider.ask = fake_ask
            try:
                status, payload = service.handle_ask({"question": "اشرح الدرس", "token": self._token(service)})
            finally:
                module.HostedProvider.ask = original
            self.assertTrue(seen.get("called"))
            self.assertEqual(status, 200)
            self.assertEqual(payload["answer"], "إجابة من المزوّد")

    def test_hosted_mode_without_a_key_tells_him_what_is_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            settings = AiSettings(tmp)
            settings.save(mode="hosted", model="gpt-4o-mini")
            service = self._service(settings)
            status, payload = service.handle_ask({"question": "سؤال", "token": self._token(service)})
            self.assertEqual(status, 409)
            self.assertEqual(payload["reason"], "no_key")
            self.assertTrue(payload["canFallback"])

    @staticmethod
    def _token(service):
        from datetime import datetime, timedelta, timezone

        from study_lockdown.authz import sign

        payload = {
            "sessionId": "test",
            "kind": "tutor",
            "nonce": "n",
            "expiresAt": (datetime.now(timezone.utc) + timedelta(minutes=2)).isoformat(timespec="seconds"),
        }
        payload["signature"] = sign(service.signing_key, payload)
        return payload


class RouteTests(unittest.TestCase):
    def setUp(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.settings = AiSettings(tmp)
            engine, store, config, *_ = make_engine()
            self.service = LocalService(engine, store, "token", config, ai_settings=self.settings)

    def test_the_config_route_never_leaks_the_key(self):
        self.service.save_ai_config({"mode": "hosted", "apiKey": "sk-secret-123456", "model": "m"})
        state = self.service.ai_config_state()
        self.assertTrue(state["hasKey"])
        self.assertNotIn("sk-secret-123456", json.dumps(state))

    def test_ai_state_reports_hosted_so_the_screen_stops_asking_for_ollama(self):
        self.service.ai_settings.save(mode="hosted", api_key="sk-1", model="gpt-4o-mini")
        provisioner_state = {"phase": "idle", "model": None, "reason": None, "percent": 0,
                             "tutor": {"ok": False}}
        self.service._require_provisioner = lambda: type("P", (), {"state": lambda self: dict(provisioner_state)})()
        state = self.service.ai_state()
        self.assertEqual(state["phase"], "hosted")
        self.assertEqual(state["config"]["mode"], "hosted")


if __name__ == "__main__":
    unittest.main()
