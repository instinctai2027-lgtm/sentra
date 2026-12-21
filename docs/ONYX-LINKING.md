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

Queued behind: Windows installer (CI run in flight) and the Senna screen.
