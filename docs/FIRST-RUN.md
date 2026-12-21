# First run on the Windows laptop — checklist

Nothing in this project has ever run on Windows. The steps below are ordered so
that the first real run cannot leave the laptop in a broken state.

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
