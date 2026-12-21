# Sentra desktop shell

The Windows program. A thin Tauri window over the local service the Python agent
already runs, so a session is decided in one place and the web dashboard and the
desktop app can never disagree about it.

## What the first build does

- Opens with Windows (autostart), sits in the tray, and the window comes back from
  the tray with the remaining time and the exit options always reachable. Closing the
  window hides it to the tray instead of quitting.
- Starts `sentra-service.exe` (the Python agent, frozen with PyInstaller) as a
  sidecar: SQLite state, the enforcement engine, sessions end to end.
- Study sessions: start with a category and a length, live remaining time, stop with
  the recovery code, and the emergency exit that never needs the network.

## What the first build does not do

The dashboard screens (curriculum, exams, report, Senna's screen) stay in the web app
on the phone until they migrate. The shell does not fork any of that logic.

## Build

Windows only: the installer needs the Windows toolchain.

```
cd desktop
npm --version >/dev/null   # not needed; the UI is plain files
cargo install tauri-cli --version "^2"
pyinstaller --onefile --name sentra-service ..\agent\sentra_service_entry.py
copy ..\agent\dist\sentra-service.exe src-tauri\bin\sentra-service-x86_64-pc-windows-msvc.exe
cargo tauri build
```

The GitHub Actions workflow at `.github/workflows/desktop.yml` does exactly this on a
`windows-latest` runner and uploads the installer as an artifact.

## Artifacts

- NSIS installer: `Sentra_0.1.0_x64-setup.exe`
- MSI: `Sentra_0.1.0_x64_en-US.msi`

Both are per-machine installs, because the enforcement service runs as LocalSystem.

## Not verified

None of the Windows behaviour has run: tray, autostart, hosts and firewall writes,
the sidecar, the installer. The Linux side of the logic is tested (the local service
has its own test file); the Windows surface is verified on his laptop.
