"""Entry point for the desktop shell's sidecar.

The Tauri window starts this binary; it serves the local session API on 127.0.0.1:8766
and exits when the shell exits. Packaged with PyInstaller as sentra-service.exe.

The token comes from the shell (`--token-file`), so the window and the service share
one secret and nothing else on the machine can drive the session.
"""

from __future__ import annotations

import argparse
import logging
import secrets
import os
import sys
import traceback
from pathlib import Path

from study_lockdown.config import AgentConfig
from study_lockdown.factory import build_engine
from study_lockdown.instance_lock import InstanceLock
from study_lockdown.library import CurriculumLibrary
from study_lockdown.localapi import DEFAULT_PORT, LocalService
from study_lockdown.perfmon import PerformanceMonitor
from study_lockdown.profile import LocalProfile
from study_lockdown.provision import Provisioner
from study_lockdown.questions import QuestionBank, import_bundled
from study_lockdown.ai_settings import AiSettings
from study_lockdown.state import StateStore
from study_lockdown.tutor import CurriculumIndex, OllamaClient, TutorService


def _start_logging(log_dir: Path) -> logging.Logger:
    """A log file beside the data, so a service that dies on startup leaves evidence.

    On Windows the window cannot show a console, and a frozen Python program that fails
    on import or on a missing file otherwise disappears without a trace.
    """
    logs = log_dir
    logs.mkdir(parents=True, exist_ok=True)
    # The service is built without a console, so stdout and stderr can be None and every
    # print() would raise. Both go to the same file the logger writes.
    if sys.stdout is None or sys.stderr is None:
        stream_file = open(logs / "service.log", "a", encoding="utf-8", buffering=1)
        if sys.stdout is None:
            sys.stdout = stream_file
        if sys.stderr is None:
            sys.stderr = stream_file
    logger = logging.getLogger("sentra-service")
    logger.setLevel(logging.INFO)
    handler = logging.FileHandler(logs / "service.log", encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    logger.addHandler(handler)
    stream = logging.StreamHandler(sys.stdout)
    stream.setFormatter(logging.Formatter("%(message)s"))
    logger.addHandler(stream)
    return logger


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="sentra-service", description="Sentra local session service")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--token-file", required=True, help="file holding the local service token")
    parser.add_argument("--data-dir", default=None, help="where the SQLite state lives")
    parser.add_argument("--simulate", action="store_true", help="never touch the real machine (tests and demos)")
    parser.add_argument("--curriculum", default=None, help="folder of curriculum outlines bundled with the app")
    parser.add_argument("--log-dir", default=None,
                        help="folder for service.log; the shell passes the one place it also writes to")
    parser.add_argument("--app-version", default="unknown",
                        help="the shell build that started this service, echoed by /health")
    args = parser.parse_args(argv)

    data_dir = Path(args.data_dir) if args.data_dir else None
    # One log location for the window and the service, so a user's screenshot of the
    # diagnostic card names a file that actually holds both sides of the story.
    log_dir = Path(args.log_dir) if args.log_dir else (
        (data_dir / "logs") if data_dir else Path(os.environ.get("PROGRAMDATA", ".")) / "StudyLockdown" / "logs"
    )
    log = _start_logging(log_dir)
    log.info("sentra-service starting: port=%s data_dir=%s", args.port, data_dir)
    # The token is the install's own secret. If it is missing or looks weak, this process
    # writes a strong one from the OS random source instead of refusing to start; the
    # window re-reads the file before every request, so it follows the new value.
    try:
        token = Path(args.token_file).read_text(encoding="utf-8").strip()
    except OSError:
        token = ""
    if len(token) < 32:
        token = secrets.token_urlsafe(32)
        try:
            Path(args.token_file).parent.mkdir(parents=True, exist_ok=True)
            Path(args.token_file).write_text(token, encoding="utf-8")
            log.info("wrote a new local token")
        except OSError as error:
            log.error("cannot write the token file %s: %s", args.token_file, error)
            return 2

    # One data folder, one service. Two writers on the same SQLite files is what produced
    # "database is locked" on his laptop, and the port is no guard: a second copy opens
    # the databases before it ever tries to bind. The lock is taken before any of them is
    # opened, and the OS drops it when this process ends, so a crash leaves nothing stale.
    if data_dir is not None:
        lock = InstanceLock(data_dir / "service.lock")
        if not lock.acquire():
            log.warning("another Sentra service already owns %s; exiting instead of sharing the database", data_dir)
            print("another Sentra service is already running on this data folder", flush=True)
            return 0
    else:
        lock = None

    # One directory for both the state and the pairing config: a split would put the
    # recovery code somewhere the installer never backs up.
    store = StateStore(data_dir)
    config = AgentConfig.load(data_dir)
    engine = build_engine(store, config, simulate=args.simulate)

    # The app carries its own curriculum: the outlines ship beside the binary and are
    # imported into local SQLite on first run, so no website is needed to study. A lock
    # here must never kill the service: the window can work without an import, and the
    # next start tries again.
    library = CurriculumLibrary(data_dir or Path("."))
    bundled = Path(args.curriculum) if args.curriculum else Path(__file__).parent / "curriculum"
    if bundled.exists():
        try:
            imported = library.import_directory(bundled)
            counts = library.count()
            print(f"curriculum: {counts['documents']} documents, {counts['units']} units "
                  f"({sum(1 for item in imported if item.get('unitsCreated'))} new)", flush=True)
        except Exception:  # noqa: BLE001 - a locked or damaged file is not a reason to die
            log.error("curriculum import failed, the service keeps running:\n%s", traceback.format_exc())

    # Exams are set from the laptop's own question bank. The bank starts empty on a
    # fresh install and fills as he adds questions with his answers, so nothing is
    # ever served that no source printed.
    bank = QuestionBank(data_dir or Path("."))
    # Official items ship with the installer, so a fresh install opens with a bank.
    bundled_questions = Path(__file__).parent / "study_lockdown" / "assessments"
    if bundled_questions.exists():
        try:
            print(f"question bank import: {import_bundled(bank, bundled_questions)}", flush=True)
        except Exception:  # noqa: BLE001 - same rule as the curriculum: never fatal
            log.error("question bank import failed, the service keeps running:\n%s", traceback.format_exc())

    # Senna answers from this machine. The tutor used to live in a process nothing started,
    # so the Senna screen could only ever say "tutor unreachable"; it runs here now, in this
    # same process, and reads the student's choice of local or hosted from ai.json.
    ai_settings = AiSettings(data_dir or Path("."))
    tutor = None
    try:
        index = CurriculumIndex((data_dir or Path(".")) / "curriculum-index.db")
        chunks = library.chunks_for_index() if hasattr(library, "chunks_for_index") else []
        if chunks:
            index.add(chunks)
        tutor = TutorService(
            index=index,
            ollama=OllamaClient(),
            signing_key=config.signing_key,
            port=8765,
            store=store,
            ai_settings=ai_settings,
        )
        tutor.monitor = PerformanceMonitor()
        tutor.start()
        log.info("tutor listening on 127.0.0.1:8765")
    except Exception:  # noqa: BLE001 - the session service matters more than the tutor
        log.error("tutor did not start; the rest of the service keeps running:\n%s", traceback.format_exc())

    service = LocalService(engine, store, token, config, library=library,
                           monitor=PerformanceMonitor(), bank=bank,
                           profile=LocalProfile(data_dir or Path(".")),
                           provisioner=Provisioner(data_dir or Path("."), store=store),
                           app_version=args.app_version, ai_settings=ai_settings)

    store.log("service.started", f"local service on 127.0.0.1:{args.port}")
    bank_counts = bank.summary()
    print(f"question bank: {bank_counts['total']} items", flush=True)
    print(f"Sentra local service listening on http://127.0.0.1:{args.port}", flush=True)
    log.info("serving on http://127.0.0.1:%s", args.port)
    try:
        service.serve_forever(port=args.port)
    except KeyboardInterrupt:
        log.info("stopped by the shell")
        return 0
    except Exception:  # noqa: BLE001 - the traceback is the only diagnosis on his laptop
        log.error("service crashed:\n%s", traceback.format_exc())
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
