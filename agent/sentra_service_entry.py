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
from study_lockdown.localapi import DEFAULT_PORT, LocalService
from study_lockdown.state import StateStore


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="sentra-service", description="Sentra local session service")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--token-file", required=True, help="file holding the local service token")
    parser.add_argument("--data-dir", default=None, help="where the SQLite state lives")
    parser.add_argument("--simulate", action="store_true", help="never touch the real machine (tests and demos)")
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
    service = LocalService(engine, store, token, config)

    store.log("service.started", f"local service on 127.0.0.1:{args.port}")
    print(f"Sentra local service listening on http://127.0.0.1:{args.port}", flush=True)
    try:
        service.serve_forever(port=args.port)
    except KeyboardInterrupt:
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
