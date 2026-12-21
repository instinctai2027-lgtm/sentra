"""Ad and tracker blocking: parsing, allowlist precedence, offline fallback, reversibility."""

from __future__ import annotations

import io
import urllib.error

import pytest

from study_lockdown.backends.hosts import BEGIN, END, HostsFile
from study_lockdown.blocklists import BlocklistStore, covered_by_allowlist, parse_hosts_list


SAMPLE = """# StevenBlack style header
127.0.0.1 localhost
::1 localhost ip6-localhost
0.0.0.0 doubleclick.net
0.0.0.0 ads.example.com # inline comment
127.0.0.1 tracker.example.org
plain.example.net
# 0.0.0.0 commented.example.com
0.0.0.0 not_a_domain
"""


def fake_urlopen(body: str):
    class Response(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    def opener(request, timeout=None):
        return Response(body.encode())

    return opener


def make_body(count: int) -> str:
    return "\n".join(f"0.0.0.0 ad{i}.example.com" for i in range(count))


# ------------------------------------------------------------------ parsing
def test_parse_hosts_list_reads_all_three_line_shapes():
    domains = parse_hosts_list(SAMPLE)
    assert "doubleclick.net" in domains
    assert "ads.example.com" in domains
    assert "tracker.example.org" in domains
    assert "plain.example.net" in domains


def test_parse_hosts_list_drops_localhost_comments_and_junk():
    domains = parse_hosts_list(SAMPLE)
    assert "localhost" not in domains
    assert "commented.example.com" not in domains
    assert "not_a_domain" not in domains


def test_allowlist_wins_over_an_ad_list_entry():
    allow = {"sherbeniacademy.com", "progclub.eissasabry.com"}
    assert covered_by_allowlist("sherbeniacademy.com", allow) is True
    assert covered_by_allowlist("cdn.sherbeniacademy.com", allow) is True
    assert covered_by_allowlist("progclub.eissasabry.com", allow) is True
    assert covered_by_allowlist("doubleclick.net", allow) is False


# ---------------------------------------------------------------- fetching
def test_refresh_stores_lists_and_counts(tmp_path):
    store = BlocklistStore(tmp_path / "lists", sources=(("one", "https://example.invalid/one"),))
    store.refresh  # attribute exists
    import study_lockdown.blocklists as module

    original = module.urllib.request.urlopen
    module.urllib.request.urlopen = fake_urlopen(make_body(150))
    try:
        stats = store.refresh(force=True)
    finally:
        module.urllib.request.urlopen = original
    assert stats["domains"] == 150
    assert stats["lists"][0]["domains"] == 150
    assert stats["lists"][0]["stale"] is False


def test_refresh_keeps_cached_copy_when_the_fetch_fails(tmp_path):
    import study_lockdown.blocklists as module

    store = BlocklistStore(tmp_path / "lists", sources=(("one", "https://example.invalid/one"),))
    original = module.urllib.request.urlopen
    module.urllib.request.urlopen = fake_urlopen(make_body(150))
    try:
        store.refresh(force=True)
    finally:
        module.urllib.request.urlopen = original

    def offline(request, timeout=None):
        raise urllib.error.URLError("offline")

    module.urllib.request.urlopen = offline
    try:
        stats = store.refresh(force=True)
    finally:
        module.urllib.request.urlopen = original
    assert stats["domains"] == 150, "the last good list must survive a failed fetch"
    assert stats["lists"][0]["stale"] is True


def test_refresh_refuses_a_suspiciously_small_list(tmp_path):
    import study_lockdown.blocklists as module

    store = BlocklistStore(tmp_path / "lists", sources=(("one", "https://example.invalid/one"),))
    original = module.urllib.request.urlopen
    module.urllib.request.urlopen = fake_urlopen(make_body(150))
    try:
        store.refresh(force=True)
    finally:
        module.urllib.request.urlopen = original

    module.urllib.request.urlopen = fake_urlopen(make_body(5))
    try:
        stats = store.refresh(force=True)
    finally:
        module.urllib.request.urlopen = original
    assert stats["domains"] == 150
    assert stats["lists"][0]["stale"] is True


def test_domains_honour_the_allowlist(tmp_path):
    import study_lockdown.blocklists as module

    body = "0.0.0.0 sherbeniacademy.com\n0.0.0.0 doubleclick.net\n" + make_body(150)
    store = BlocklistStore(tmp_path / "lists", sources=(("one", "https://example.invalid/one"),))
    original = module.urllib.request.urlopen
    module.urllib.request.urlopen = fake_urlopen(body)
    try:
        store.refresh(force=True)
    finally:
        module.urllib.request.urlopen = original
    blocked = store.domains({"sherbeniacademy.com"})
    assert "sherbeniacademy.com" not in blocked
    assert "doubleclick.net" in blocked


# ------------------------------------------------------------------- hosts
def test_hosts_apply_preserves_untouched_lines(tmp_path):
    hosts = tmp_path / "hosts"
    original = "127.0.0.1 localhost\n10.0.0.5 printer.local\n"
    hosts.write_text(original, encoding="utf-8")
    guard = HostsFile(hosts, store_dir=tmp_path)

    guard.apply({"doubleclick.net", "ads.example.com"})
    text = hosts.read_text(encoding="utf-8")
    assert "127.0.0.1 localhost" in text
    assert "10.0.0.5 printer.local" in text
    assert "0.0.0.0 doubleclick.net" in text
    assert BEGIN in text and END in text


def test_hosts_restore_returns_the_original_exactly(tmp_path):
    hosts = tmp_path / "hosts"
    original = "127.0.0.1 localhost\n10.0.0.5 printer.local\n"
    hosts.write_text(original, encoding="utf-8")
    guard = HostsFile(hosts, store_dir=tmp_path)

    guard.apply({"doubleclick.net"})
    result = guard.restore()
    assert result["matchesBaseline"] is True
    assert hosts.read_text(encoding="utf-8").strip() == original.strip()
    assert guard.current_block_domains() == set()


def test_hosts_apply_is_idempotent(tmp_path):
    hosts = tmp_path / "hosts"
    hosts.write_text("127.0.0.1 localhost\n", encoding="utf-8")
    guard = HostsFile(hosts, store_dir=tmp_path)
    guard.apply({"doubleclick.net"})
    first = hosts.read_text(encoding="utf-8")
    guard.apply({"doubleclick.net"})
    assert hosts.read_text(encoding="utf-8") == first
    assert first.count(BEGIN) == 1


def test_hosts_restore_keeps_a_user_edit_made_after_the_block(tmp_path):
    hosts = tmp_path / "hosts"
    hosts.write_text("127.0.0.1 localhost\n", encoding="utf-8")
    guard = HostsFile(hosts, store_dir=tmp_path)
    guard.apply({"doubleclick.net"})
    hosts.write_text(hosts.read_text(encoding="utf-8") + "10.0.0.9 nas.local\n", encoding="utf-8")
    result = guard.restore()
    text = hosts.read_text(encoding="utf-8")
    assert "10.0.0.9 nas.local" in text, "a line the user added is never thrown away"
    assert BEGIN not in text
    assert result["matchesBaseline"] is False


# ------------------------------------------------------------------- engine
def test_emergency_exit_restores_hosts_then_reapplies_blocking(tmp_path, monkeypatch):
    """After an emergency the original hosts file is restored, then blocking goes back on at once."""
    from tests.helpers import make_engine

    engine, store, _config, _runner, _dns, _code = make_engine()
    lists_dir = tmp_path / "lists"
    lists_dir.mkdir()
    (lists_dir / "one.hosts").write_text("doubleclick.net\nads.example.com\n", encoding="utf-8")
    (lists_dir / "lists.json").write_text(
        '{"sources": [{"name": "one", "url": "https://example.invalid/one", "count": 2, '
        '"fetched_at": 9999999999, "stale": false, "error": ""}]}',
        encoding="utf-8",
    )
    hosts_path = tmp_path / "hosts"
    hosts_path.write_text("127.0.0.1 localhost\n", encoding="utf-8")

    from study_lockdown.backends.hosts import HostsFile
    from study_lockdown.blocklists import BlocklistStore

    engine.blocklists = BlocklistStore(lists_dir, sources=(("one", "https://example.invalid/one"),))
    engine.hosts = HostsFile(hosts_path, store_dir=tmp_path)

    engine.set_adblock(True)
    assert "doubleclick.net" in hosts_path.read_text(encoding="utf-8")

    engine.start({"category": "programming", "plannedMinutes": 30,
                  "allowlist": [{"pattern": "example.com", "kind": "exact"}], "apps": [],
                  "options": {}})
    result = engine.emergency("medical", "test")
    assert result["restored"] is True
    text = hosts_path.read_text(encoding="utf-8")
    assert "0.0.0.0 doubleclick.net" in text, "blocking must be back on immediately after the restore"
    stats = store.get_json("adblock.stats") or {}
    assert stats.get("reappliedAfterRestore") is True
    # ads.example.com is a subdomain of the allowlisted example.com, so only one domain stays blocked.
    assert stats.get("domainsBlocked") == 1


def test_adblock_off_leaves_the_hosts_file_clean(tmp_path):
    from tests.helpers import make_engine
    from study_lockdown.backends.hosts import HostsFile

    engine, _store, *_ = make_engine()
    hosts_path = tmp_path / "hosts"
    original = "127.0.0.1 localhost\n10.0.0.5 printer.local\n"
    hosts_path.write_text(original, encoding="utf-8")
    lists_dir = tmp_path / "lists"
    lists_dir.mkdir()
    (lists_dir / "one.hosts").write_text("doubleclick.net\n", encoding="utf-8")
    (lists_dir / "lists.json").write_text(
        '{"sources": [{"name": "one", "url": "u", "count": 1, "fetched_at": 9999999999, "stale": false, "error": ""}]}',
        encoding="utf-8",
    )
    from study_lockdown.blocklists import BlocklistStore

    engine.blocklists = BlocklistStore(lists_dir, sources=(("one", "u"),))
    engine.hosts = HostsFile(hosts_path, store_dir=tmp_path)

    engine.set_adblock(True)
    engine.set_adblock(False)
    assert hosts_path.read_text(encoding="utf-8").strip() == original.strip()
