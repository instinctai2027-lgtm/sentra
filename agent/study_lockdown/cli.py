"""Command line entry point: study-lockdown <command>."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone

from . import __version__
from .config import AgentConfig, data_dir
from .factory import build_engine
from .recovery import generate as generate_recovery_code, hash_code
from .state import StateStore
from .sync import SyncClient

EMERGENCY_REASONS = ["medical", "family", "work_or_university", "laptop_troubleshooting", "other"]


def _stack(simulate: bool = False):
    store = StateStore()
    config = AgentConfig.load()
    engine = build_engine(store, config, simulate=simulate)
    return store, config, engine


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="study-lockdown", description="Study Lockdown local agent")
    parser.add_argument("--version", action="version", version=__version__)
    sub = parser.add_subparsers(dest="command", required=True)

    pair = sub.add_parser("pair", help="pair this device with a pairing code")
    pair.add_argument("--code", required=True)
    pair.add_argument("--server", required=True)
    pair.add_argument("--name", default=None)

    sub.add_parser("status", help="show enforcement status")

    start = sub.add_parser("start", help="start a local session (used by tests and offline drills)")
    start.add_argument("--category", default="programming")
    start.add_argument("--minutes", type=int, default=60)
    start.add_argument("--allow", action="append", default=[])
    start.add_argument("--simulate", action="store_true")

    stop = sub.add_parser("stop", help="stop the active session with a recovery code")
    stop.add_argument("--recovery-code", required=True)

    emergency = sub.add_parser("emergency", help="emergency exit: always available, never needs the network")
    emergency.add_argument("--reason", required=True, choices=EMERGENCY_REASONS)
    emergency.add_argument("--note", default="")

    verify = sub.add_parser("verify", help="verify that enforcement is actually active")
    verify.add_argument("--simulate", action="store_true")

    sync = sub.add_parser("sync", help="run the sync loop (normally started by the Windows service)")
    sync.add_argument("--interval", type=int, default=5)
    sync.add_argument("--simulate", action="store_true")

    sub.add_parser("recovery-code", help="generate a new recovery code (printed once)")

    args = parser.parse_args(argv)

    if args.command == "pair":
        store, config, engine = _stack()
        client = SyncClient(config, store, engine, server_url=args.server)
        name = args.name or (config.device_name or "Windows laptop")
        data = client.enroll(args.code, name)
        print(json.dumps({"paired": True, "agentId": data.get("agentId")}, indent=2))
        return 0

    if args.command == "recovery-code":
        code = generate_recovery_code()
        store, config, _ = _stack()
        salt, digest = hash_code(code)
        config.recovery_salt, config.recovery_hash = salt, digest
        config.save()
        store.log("recovery.code_created", "New recovery code generated")
        print("Recovery code (save it offline, it is shown once):")
        print(f"  {code}")
        return 0

    if args.command == "emergency":
        store, config, engine = _stack()
        result = engine.emergency(args.reason, args.note)
        print(json.dumps(result, indent=2))
        return 0

    if args.command == "start":
        store, config, engine = _stack(getattr(args, "simulate", False))
        payload = {
            "category": args.category,
            "plannedMinutes": args.minutes,
            "allowlist": [{"pattern": pattern, "kind": "suffix" if pattern.startswith("*.") else "exact"}
                          for pattern in args.allow] or [{"pattern": "example.com", "kind": "exact"}],
            "apps": [{"match": "chrome.exe", "name": "Chrome"}],
            "options": {"enforceApps": True, "blockQuic": True, "blockDoh": True, "allowSystemApps": True},
        }
        print(json.dumps(engine.start(payload), indent=2))
        return 0

    if args.command == "stop":
        store, config, engine = _stack()
        print(json.dumps(engine.stop_authorized({"recoveryCode": args.recovery_code}), indent=2))
        return 0

    if args.command == "status":
        store, config, engine = _stack()
        print(json.dumps({"paired": config.paired, "status": engine.status()}, indent=2))
        return 0

    if args.command == "verify":
        store, config, engine = _stack(getattr(args, "simulate", False))
        result = engine.verify()
        print(json.dumps(result, indent=2))
        return 0 if result.get("ok") else 1

    if args.command == "sync":
        store, config, engine = _stack(getattr(args, "simulate", False))
        if not config.paired:
            print("agent is not paired; run `study-lockdown pair --code ... --server ...` first", file=sys.stderr)
            return 2
        engine.resume()
        if engine.adblock_enabled():
            try:
                engine.apply_adblock()
            except Exception as error:  # noqa: BLE001 - ad blocking must never stop the agent
                store.log("adblock.failed", str(error))
        SyncClient(config, store, engine).run(interval=args.interval)
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
