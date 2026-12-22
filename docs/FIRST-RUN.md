# First run on the Windows laptop — checklist

Nothing in this project has ever run on Windows. The steps below are ordered so
that the first real run cannot leave the laptop in a broken state.

## The desktop app: where things live

The app the student installs (`Sentra_0.2.0_x64-setup.exe`) is a Tauri window with a
frozen Python service beside it. It has no Windows service and no dashboard
dependency: everything runs from the laptop.

| What | Where |
| --- | --- |
| Shell log (startup decisions, port ownership) | `%LOCALAPPDATA%\Sentra\logs\shell.log` |
| Service log (the sidecar's own output and crashes) | `%LOCALAPPDATA%\Sentra\logs\service.log` |
| Data: SQLite state, token, curriculum, exams | `%APPDATA%\com.sentra.study` |
| The service itself | `C:\Program Files\Sentra\sentra-service.exe` |

The installer stops `Sentra.exe` and `sentra-service.exe` before it writes any file
(`nsis/hooks.nsh`), so installing over a running copy upgrades it in place instead of
creating a second folder such as `C:\Program Files\Sentra1`. If a second install
already exists, the shell log says so at startup and the old one should be uninstalled
from Apps & features.
| Local API | `http://127.0.0.1:8766` |

### Port 8766 is shared, so the window identifies its owner

When the window starts it asks whoever holds 8766 who they are, using the install's
local token:

* **ours** — the sidecar this window just started.
* **adopted** — a service from this same build was already running (a second window,
  or the app reopened while the old process was still alive). The window uses it,
  shows the pid from its `/health`, and the watchdog restarts it if it dies.
* **stale** — a Sentra service from an older build. It is recognised two ways: an old
  build answers `/health` without the `service` marker, and if that fails the window
  asks Windows which executable owns the port and matches `sentra-service.exe`. The
  window kills that pid and starts its own. If the automatic replace fails, the card
  offers one button, «اقفل النسخة القديمة الشغالة», which does the same kill explicitly.
* **foreign** — a program the window could not identify as its own. It will not kill
  what it cannot identify; the card says so, names the port, the pid and the path.

`healthy` means our own service answered. A port held by anything else is never shown
as healthy.

The diagnostic card shows `port_owner`, `service_pid` and `service_version` so a
copied card explains this without the logs.

## 0. Before touching the laptop

* Windows edition: `winver`. Pro/Home have no AppLocker; Enterprise/Education do.
  The installer prints this and never assumes a feature exists.
* Create a **separate administrator account** and keep using a standard account
  day to day. Without that split, every protection below is advisory: an admin
  can stop the service.
* Keep a way to reach the dashboard that does not depend on the laptop.

## 1. Dry run (changes nothing)

```powershell
cd agent
.\install.ps1 -ServerUrl https://<dashboard> -DryRun
```

Read the `[dry-run]` lines. They list every file, ACL, service, task and registry
change the real run would make. Nothing is written.

## 2. Install

```powershell
.\install.ps1 -ServerUrl https://<dashboard>
```

It prints a recovery code **once**. Put it on your phone, not on the laptop.

## 3. Pair

Dashboard -> Local agent -> Generate code, then:

```powershell
& "$env:ProgramData\StudyLockdown\app\study-lockdown.py" pair --server https://<dashboard> --code XXXX-XXXX --name "Laptop"
```

## 4. Prove enforcement with a short session

1. Dashboard -> start a 5-minute session in a category whose allowlist you know.
2. Open a blocked site: it must fail. Open an allowlisted one: it must work.
3. `study-lockdown verify` must print `ok: true` and a firewall rule count > 0.
4. Restart Windows mid-session: enforcement must come back on its own.

## 5. Prove the exit paths

* Emergency: `study-lockdown emergency --reason laptop_troubleshooting --note "check"`
  Must restore browsing immediately with no network.
* Scheduled: let a 5-minute session run out. It must end and restore by itself.
* Recovery code: start a session, then `study-lockdown stop --recovery-code ...`.

## 6. If something looks wrong

* `study-lockdown status` — session, firewall, DNS, apps, policies.
* `%ProgramData%\StudyLockdown\state.db` holds sessions and events (SQLite).
* Last resort: `agent\uninstall.ps1` deletes the `SL-*` firewall rules, restores the
  outbound policy, removes the browser policy keys and the service. It never
  touches files outside `%ProgramData%\StudyLockdown`.
