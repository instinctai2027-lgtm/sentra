# Study Lockdown — local enforcement agent

The dashboard decides *what* a session allows; this agent decides *whether the
laptop actually obeys*. It runs as a Windows service, keeps the authoritative
session record in SQLite under `%ProgramData%\StudyLockdown`, and restores the
machine exactly the way it found it when a session ends.

## Commands

```powershell
study-lockdown pair --server https://<dashboard> --code XXXX-XXXX --name "Laptop"
study-lockdown status
study-lockdown verify            # checks firewall + DNS + policies are really applied
study-lockdown emergency --reason medical --note "clinic visit"
study-lockdown stop --recovery-code XXXXX-XXXXX-XXXXX-XXXXX
study-lockdown recovery-code     # generate a new recovery code (printed once)
study-lockdown sync --interval 5
study-lockdown start --category programming --minutes 60 --simulate   # offline drill
```

## Enforcement layers

| Layer | Mechanism | Reversible |
| --- | --- | --- |
| Name resolution | Local filtering DNS on 127.0.0.1:53; blocked names answer NXDOMAIN | service stop |
| Network | Windows Firewall default-deny outbound + allow rules for resolved allowlisted IPs and loopback; DoH, QUIC and external DNS egress blocked | rules prefixed `SL-` deleted, outbound policy restored from the captured baseline |
| Browsers | Enterprise policies: DoH off, QUIC off, incognito off, URL block/allow lists (Chrome, Edge, Brave) + Firefox `policies.json` | registry values deleted |
| Applications | Process allowlist guard (stops anything not listed, never touches critical system processes) | allowlist cleared |
| Session state | SQLite + high-water clock; the deadline is an absolute UTC instant | n/a |

## What this agent deliberately cannot do

* It cannot stop a local administrator from removing the service. It raises the
  cost of an impulsive bypass, not of a determined admin. See `../docs/SECURITY.md`.
* It does not intercept TLS, so an allowlisted IP is reachable by IP.
* It never edits Windows Defender, Secure Boot or the recovery environment.

## Tests

```bash
cd agent && python3 -m unittest discover -s tests -t .
```
