# Linking Sentra to Onyx

Standing rule from the owner (21 Dec 2026): every system built from now on has to be
ready to link to Onyx from day one. This file records what that means for Sentra and
what is still to be done. **It is queued, not started**: the Windows installer and the
Senna screen come first, and the contract itself is being written by the Onyx agent.
When that standard lands, this file is rewritten against it rather than inventing a
second shape.

## What is queued

1. **Manifest / capability list.** One document served by the dashboard that names
   Sentra, its version, and what it can do: sessions, enforcement, curriculum,
   exams, tutor, report. A linker reads this instead of guessing from the UI.
2. **Health and status endpoints.** The dashboard already has `/api/status` and the
   local service has `/health` and `/session`; they need a stable, documented shape
   and a single entry point that answers "is this system up, and what is it doing"
   without a session.
3. **Enable/disable for the main toggles.** Enforcement on/off, ad blocking on/off,
   the tutor on/off, exam lockdown. Each one needs an explicit, idempotent action and
   a readable current state, because a linker drives them without a browser.
4. **The standard error shape.** One JSON body for every failure: a machine code, a
   human message in the requested language, and the field that failed. No HTML error
   pages, no bare strings.

## What must not change

- The enforcement decision stays on the laptop. A linked Onyx may ask for a session;
  it may not switch the firewall off, and it may not end a session without the same
  passphrase or recovery code a person needs.
- Exam lockdown outranks every linked request: while an exam runs, nothing external
  turns the tutor back on.
- No new credentials in the linking surface beyond the token the dashboard already
  issues to its agent.

## Status

Queued behind: Windows installer (CI run in flight), the Senna screen, and the
account/activation flow in docs/ACTIVATION.md (a device has to be linked before it can
appear here).

## Capability set: managed devices (owner control)

Requirement from the owner (21 Dec 2026): whoever uses Sentra, he must have control
over that machine. Built as an admin surface over the authenticated link that already
exists, not as a hidden channel. Queued behind the Windows installer.

**Inventory.** Every install is a device row in Onyx: device id (the agent id), owner,
machine name, Sentra version, last seen, current session state (idle, studying, exam),
and the managing account. The data already exists in the `agents` table and its
`status` payload; the linking surface exposes it in the standard shape rather than
adding a second store.

**Remote actions, and only these.** Start a session, end a session, change settings
and allowlists, pause enforcement for a bounded time, revoke the install's access,
force an update. Every one travels the existing agent channel: the agent token
authenticates the agent, and each command is signed, carries a nonce and a TTL, and is
refused when expired or replayed. There is no path for files, keystrokes, screens or
process lists, and the docs say so in those words.

**The machine keeps the last word.** Three rules that no remote request can bend:
- The device shows it is managed. A visible "managed by ..." line in the window, the
  tray tooltip, and the installer's own text. Hidden control is what makes an
  installer look like malware to Defender and to anyone who inspects it, and it would
  get the app blocked.
- Exam lockdown outranks every remote request. Nothing external turns the tutor back
  on or lifts the exam block while a paper is running.
- A pause is bounded and visible: it expires on its own, it is written into the local
  event log, and it is reported back to the console. Ending a session remotely is
  logged the same way a local stop is.

**Revocation.** Revoking an install stops it: the agent drops its token, refuses
further commands, and tells the user on screen that this device is no longer managed.
It does not keep enforcing for an owner who revoked it, and it does not silently
continue as if nothing happened.

**Consent at install.** The installer states, in Arabic and English, that this device
can be managed from the owner's console, names the account that will manage it, and
says what can be done remotely. The same text lives in docs/SECURITY.md so a reviewer
sees the capability list before running the binary.

**Status.** Queued. Depends on: the Onyx standard (contract shape), the Windows
installer (the thing being managed), and the linking surface above.

## Capability set: the device activity feed

The owner must be able to see what is happening on a managed device, not just that it
exists. Each device row carries an append-only activity feed: sign-in on the site and
from the program, failed sign-in attempts, linking, session start and end, emergency
exit, settings and allowlist changes, enforcement pauses, revokes, exam lockdown
start and end, and tutor refusals during an exam. Every entry names the account, the
device, the time, the source (web, program, remote console, or the machine's own log)
and the outcome.

The feed is the same event stream the machine writes locally and forwards on sync, so
the console and the device never disagree about what happened. It is read-only from
the linking surface: an Onyx client can read it and cannot rewrite history.
