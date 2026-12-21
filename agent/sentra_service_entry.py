"""Entry point for the desktop shell's sidecar.

The Tauri window starts this binary; it serves the local session API on 127.0.0.1:8766
and exits when the shell exits. Packaged with PyInstaller as sentra-service.exe.

The token comes from the shell (`--token-file`), so the window and the service share
one secret and nothing else on the machine can drive the session.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from study_lockdown.config import AgentConfig
from study_lockdown.factory import build_engine
from study_lockdown.library import CurriculumLibrary
from study_lockdown.localapi import DEFAULT_PORT, LocalService
from study_lockdown.perfmon import PerformanceMonitor
from study_lockdown.profile import LocalProfile
from study_lockdown.questions import QuestionBank, import_bundled
from study_lockdown.state import StateStore


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="sentra-service", description="Sentra local session service")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--token-file", required=True, help="file holding the local service token")
    parser.add_argument("--data-dir", default=None, help="where the SQLite state lives")
    parser.add_argument("--simulate", action="store_true", help="never touch the real machine (tests and demos)")
    parser.add_argument("--curriculum", default=None, help="folder of curriculum outlines bundled with the app")
    args = parser.parse_args(argv)

    token = Path(args.token_file).read_text(encoding="utf-8").strip()
    if len(token) < 32:
        print("refusing to start: the local token is missing or too short", file=sys.stderr)
        return 2

    data_dir = Path(args.data_dir) if args.data_dir else None
    # One directory for both the state and the pairing config: a split would put the
    # recovery code somewhere the installer never backs up.
    store = StateStore(data_dir)
    config = AgentConfig.load(data_dir)
    engine = build_engine(store, config, simulate=args.simulate)

    # The app carries its own curriculum: the outlines ship beside the binary and are
    # imported into local SQLite on first run, so no website is needed to study.
    library = CurriculumLibrary(data_dir or Path("."))
    bundled = Path(args.curriculum) if args.curriculum else Path(__file__).parent / "curriculum"
    if bundled.exists():
        imported = library.import_directory(bundled)
        counts = library.count()
        print(f"curriculum: {counts['documents']} documents, {counts['units']} units "
              f"({sum(1 for item in imported if item.get('unitsCreated'))} new)", flush=True)

    # Exams are set from the laptop's own question bank. The bank starts empty on a
    # fresh install and fills as he adds questions with his answers, so nothing is
    # ever served that no source printed.
    bank = QuestionBank(data_dir or Path("."))
    # Official items ship with the installer, so a fresh install opens with a bank.
    bundled_questions = Path(__file__).parent / "study_lockdown" / "assessments"
    if bundled_questions.exists():
        print(f"question bank import: {import_bundled(bank, bundled_questions)}", flush=True)

    service = LocalService(engine, store, token, config, library=library,
                           monitor=PerformanceMonitor(), bank=bank,
                           profile=LocalProfile(data_dir or Path(".")))

    store.log("service.started", f"local service on 127.0.0.1:{args.port}")
    bank_counts = bank.summary()
    print(f"question bank: {bank_counts['total']} items", flush=True)
    print(f"Sentra local service listening on http://127.0.0.1:{args.port}", flush=True)
    try:
        service.serve_forever(port=args.port)
    except KeyboardInterrupt:
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
