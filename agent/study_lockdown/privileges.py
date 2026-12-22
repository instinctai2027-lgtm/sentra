"""Does this process have the rights a session needs?

Every real action of a session is an administrative one: Windows Firewall rules, the
machine's DNS servers, stopping processes that belong to other users. Without elevation
those commands fail with access denied, and the session either never starts or starts and
enforces nothing — the worst outcome, because the student is told they are being locked
in while the network is still open.

So the answer is checked up front and the session refuses to start with a message the
window can act on, instead of failing later in five different commands.
"""

from __future__ import annotations

import os
import sys


def is_elevated() -> bool:
    """True when this process can change machine-wide network and process state."""
    if sys.platform.startswith("win"):
        try:
            import ctypes

            return bool(ctypes.windll.shell32.IsUserAnAdmin())
        except Exception:  # noqa: BLE001 - no ctypes means no proof of rights
            return False
    try:
        return os.geteuid() == 0
    except AttributeError:  # pragma: no cover - non-POSIX, non-Windows
        return True


def elevation_hint() -> str:
    return (
        "الجلسة محتاجة البرنامج يشتغل كمسؤول (Run as administrator): من غير كده "
        "قواعد الفايروول وإعدادات الشبكة مش هتتطبق."
    )
