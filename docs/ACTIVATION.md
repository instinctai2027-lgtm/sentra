# Accounts and the activation code

Requirement from the owner (21 Dec 2026): nobody uses the Windows program without an
account, the account is created on the Sentra website, the site gives a long
activation code, and that code is typed into the program once to sign it in. Without
the code the program does not work.

This is the device-linking credential, not a password typed into the executable.
Queued behind the installer and the Senna screen.

## The flow

1. **Sign up on the site.** Account created in the browser, password hashed the same
   way the dashboard already does it. No account, no program: the installer's first
   screen is the code prompt.
2. **The site shows the activation code once**, with a copy button, immediately after
   signup and any time from the account page ("link another device"). It is shown in
   the account's own session and never emailed in full.
3. **The program takes the code once.** It sends the code with its own device
   description (machine name, platform, install id) over HTTPS. The server validates
   it, creates the device row, and returns the agent id and token the sync loop
   already uses.
4. **From then on the program is linked.** It stores the token, and the account's
   device list shows it. Re-pairing a new laptop is a fresh code from the same
   account; the old device stays listed until revoked.

## The code itself

- 40 characters, Crockford base32, shown as eight groups of five. That is about 200
  bits of entropy from the OS random source: not guessable, and long enough that it
  cannot be shoulder-surfed into someone else's account.
- **Single use.** Marked used in the same transaction that creates the device; a
  second attempt with the same code is refused with the standard error shape.
- **Time limited.** 24 hours by default, configurable per account, and the expiry is
  printed under the code on the site.
- **Stored hashed.** Only a SHA-256 of the code is kept, exactly like the agent token
  hash, so a database dump does not hand out machines.
- **Bound on first use.** The first device to redeem it claims it; the install id is
  recorded so the same code cannot be replayed from another machine even inside its
  window.
- **Revocable.** Revoking the device in the dashboard kills the agent token, and the
  program tells the user on screen that it is no longer linked. Revoking does not
  keep enforcing for an owner who revoked it.

## In the app

The window shows what it is doing at each step: `بيتحقق من الكود` while validating,
then `متربط بـ <account>` once linked, and a clear refusal with the reason when the
code is used, expired or revoked. Until it is linked, the session controls are
disabled and the reason is on screen: the program is not usable unlinked.

## What this is not

- Not a second password: the program never stores the account password, and changing
  the password on the site does not unlink devices.
- Not a hidden channel: the code only mints the same agent token the dashboard
  already issues, and every capability it enables is the one already documented in
  docs/ONYX-LINKING.md.
- Not transferable: a code cannot be reused, and a linked device cannot hand its
  token to another machine without a new code from the account.

## Status

Queued. Depends on: website signup (the dashboard has login only today), the device
row from the managed-device design, and the installer's first-run screen.
