# Security model and anti-bypass design

Status: design + partial implementation. **No attack has been executed yet**, so
this document makes no claim that any bypass "fails". Every row marked
*implemented* describes code that exists; *untested* means it has never run on
Windows.

## The honest headline

The user asked for maximum practical resistance to an impulsive, technically
informed bypass, with reliable emergency recovery. Those two goals conflict, and
this design resolves the conflict in favour of recovery:

* Against a standard daily-use account: strong. DNS, firewall, browser policy and
  process layers all run as `LocalSystem`; a standard user cannot stop the
  service or edit the policies.
* Against a local administrator: **defeated by design**. Anyone who can log in as
  an administrator can stop the service, delete `SL-*` firewall rules or uninstall.
  The agent raises the effort and records what happened; it does not pretend to
  win that fight. Any product claiming otherwise on a single-user Windows laptop
  is either lying or has made the machine unrecoverable.

## Threat model

| # | Threat | Risk | Mitigation | Status |
| --- | --- | --- | --- | --- |
| 1 | Closing the dashboard tab | Low | Session state lives in the agent, not the browser | implemented |
| 2 | Killing the agent process | Medium | Windows service + failure actions + 1-min watchdog task | implemented, untested |
| 3 | Stopping the Windows service | Medium | Service recovery + watchdog restarts it; requires admin to stop | implemented, untested |
| 4 | Restarting Windows | Medium | Session row and absolute deadline in SQLite; `resume()` re-applies on service start | implemented (unit-tested) |
| 5 | Force shutdown | Medium | Same as 4; the deadline is wall-clock based so downtime counts | implemented |
| 6 | Safe Mode boot | High | Not addressed: no minifilter/driver means Safe Mode has no enforcement | **not mitigated** |
| 7 | Another browser | Medium | Enforcement is at DNS + IP + process layer, browser-agnostic | implemented, untested |
| 8 | Private / new browser profile | Low | Incognito disabled by policy; network layer unaffected | implemented, untested |
| 9 | Portable browser from USB | Medium | Unknown executable -> process guard; its DNS and IP access still blocked | implemented, untested |
| 10 | Direct IP address | Medium | Default-deny outbound; only IPs resolved through the filtering DNS are allowed | implemented, untested |
| 11 | Changing DNS servers | Medium | System DNS points at 127.0.0.1; all other port-53 egress blocked | implemented, untested |
| 12 | DNS-over-HTTPS | Medium | `DnsOverHttpsMode=off` policy, known DoH resolver IPs blocked, `BuiltInDnsClientEnabled=0` | implemented, untested |
| 13 | Another VPN app | High | Only NekoRay's executable is allowlisted; a different VPN client is an unlisted process and its endpoints are not allowlisted | partial |
| 14 | NekoRay used to bypass | High | TUN mode keeps the destination IP visible to the firewall, so the IP allowlist still applies. System-proxy mode gives the proxy process broad egress — documented, not prevented | partial (documented) |
| 15 | Proxy settings | Medium | Proxy settings can be pinned by policy; not yet written | **not implemented** |
| 16 | Disabling Windows Firewall | High | Requires admin; watchdog can detect `BlockOutbound` disappearing | detection designed, not implemented |
| 17 | Hosts file edits | Low | Irrelevant: enforcement is not hosts-based | n/a |
| 18 | Changing system date/time | Medium | Persisted high-water clock; a backwards jump cannot add time (unit-tested) | implemented |
| 19 | Disconnecting the internet | Low | Enforcement is local; offline sessions keep enforcing | implemented |
| 20 | Editing local config/DB | Medium | `%ProgramData%\StudyLockdown` ACL: SYSTEM + Administrators only | implemented, untested |
| 21 | Registry edits | Medium | Same ACL reasoning for policy keys; an admin can revert | partial |
| 22 | Uninstalling the agent | Medium | Requires admin; `uninstall.ps1` restores state rather than leaving a broken machine | accepted risk |
| 23 | Task Manager / PowerShell / CMD | Low | Process guard stops unlisted shells; PowerShell/CMD can be removed from the allowlist | implemented, untested |
| 24 | Windows Recovery Environment | High | Not addressed; needs disk encryption/BIOS password, out of scope for a free local agent | **not mitigated** |
| 25 | Creating another Windows user | High | Not addressed by a single-machine agent; a new admin account can undo everything | **not mitigated** |
| 26 | Modifying the local database | Medium | ACL + integrity of session rows; no API path writes the DB | partial |
| 27 | Replaying an old unlock token | High | Nonce consumed atomically, short expiry, signature bound to session id (unit-tested) | implemented |
| 28 | Forging exam completion | High | Server grades and records the attempt; the agent only accepts a signed authorization (endpoint exists, exam engine not built) | partial |
| 29 | Manipulating frontend state | Low | No client value is trusted; the agent is the source of truth | implemented |
| 30 | Calling backend APIs directly | Medium | Session auth + CSRF marker + per-route validation; the agent API accepts only the fixed command vocabulary | implemented |
| Ad blocker bypass: a tracker served from an allowlisted parent domain | The allowlist wins, by design; blocking an allowlisted domain would break the study site | Accepted: a tracker on an education domain stays reachable |
| Ad blocker bypass: the user edits the hosts file to remove the block | Only the marked region is ours; the file is writable by an administrator | Accepted: a local administrator can always defeat the agent, as stated above |
| Ad blocker fails open when a list cannot be fetched | The last good copy stays on disk and is reused; a suspiciously small download is refused | Handled: blocking degrades to the last list, never to nothing |
| Ad blocker left off after an emergency exit | The restore re-applies blocking in the same run, from the cached lists, with no network | Handled and tested |
| A file uploads something that is not study material | It is quarantined, the laptop classifies the extracted text, and a rejection keeps it unreadable | Handled: download answers 404 unless the verdict is approved |
| The client lies about a file's type or its verdict | The type gate and the verdict both run server-side; the browser cannot approve anything | Handled |
| A scanned file hides non-study content behind an image | OCR runs on the laptop first; empty or unreadable OCR is held for a human, never passed | Handled, with the honest limit that OCR can misread a poor scan |
| The local model is down and a file slips through | A missing model returns "held", and the dashboard shows the Arabic reason | Handled and tested |
| A quarantined file is read by the wrong agent | The agent endpoint serves only that user's pending files, to an authenticated agent | Handled |

## What a session changes, and how it is reverted

1. `netsh advfirewall show allprofiles` is captured as the baseline before the
   first mutation.
2. Outbound becomes default-deny; allow rules are added with the `SL-` prefix.
3. The filtering DNS server starts; the system resolver is pointed at it.
4. Browser policies are written.
5. On exit (scheduled, achievement or emergency): `SL-*` rules deleted, outbound
   policy restored from the baseline, policies deleted, process allowlist
   cleared, DNS server stopped. The agent verifies each step and records failures
   as `restore.failed` events instead of silently continuing.

## Emergency recovery

* `study-lockdown emergency --reason <medical|family|work_or_university|laptop_troubleshooting|other>`
  works offline, needs no server and no quiz.
* `study-lockdown stop --recovery-code <code>` verifies a PBKDF2 hash of the code
  generated at install (shown once).
* The dashboard's stop button needs a passphrase before the minimum session
  length, and the server issues a signed, short-lived authorisation.
* Nothing in the exit path deletes user files, uninstalls NekoRay or resets
  Windows security settings.
