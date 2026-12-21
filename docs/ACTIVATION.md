# Accounts and the activation code

Requirement from the owner (21 Dec 2026): nobody uses the Windows program without an
account, the account is created on the Sentra website, the site gives a long
activation code, and that code is typed into the program once to sign it in. Without
the code the program does not work.

This is the device-linking credential, not a password typed into the executable.
Queued behind the installer and the Senna screen.

## The flow

Two routes, one result. Both end with the same linked device row and the same agent
token, so the device list, revocation and the remote actions in
docs/ONYX-LINKING.md do not care which one was used.

**Route A - activation code.**
1. **Sign up on the site.** Account created in the browser, password hashed the same
   way the dashboard already does it. No account, no program: the installer's first
   screen asks for a code or a sign-in.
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

**Route B - sign in inside the app.**
1. The same first screen offers "الدخول بالحساب" next to the code field.
2. Email and password go once, over HTTPS, to a device-login endpoint. They are used
   in memory to verify and then dropped: **the password is never written to disk**.
   What persists is the session/agent token, which is what the program needs and all
   it keeps.
3. The same device row is created and the same agent token returned, so a device
   linked this way is identical in the device list and equally revocable.
4. Wrong credentials are rate limited server side, per IP and per account: a small
   number of attempts, then a cool-down that grows. The error is a clear Arabic
   sentence, not a code: "البريد أو كلمة المرور غير صحيحة", and once limited,
   "محاولات كثيرة، جرّب تاني بعد ... دقيقة".

Either way: no account on the site means no working program. Unlinked, the session
controls are disabled and the reason is on screen.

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

- Not a second password: on route B the password is verified once and dropped, never
  stored on disk, and changing the password on the site does not unlink devices.
- Not a hidden channel: the code only mints the same agent token the dashboard
  already issues, and every capability it enables is the one already documented in
  docs/ONYX-LINKING.md.
- Not transferable: a code cannot be reused, and a linked device cannot hand its
  token to another machine without a new code from the account.

## Status

Queued. Depends on: website signup (the dashboard has login only today), the device
row from the managed-device design, a device-login endpoint with its server-side rate
limit, and the installer's first-run screen.

## Owner visibility: the activity record

Requirement from the owner (21 Dec 2026): when someone signs in from the program, he
must see what is happening. A device row alone is not enough, so every meaningful
action is recorded and readable in the console.

- **What is recorded, always with account, device, time, source and outcome:**
  sign-in on the website, sign-in from the program (route A or B), a failed sign-in
  attempt, the device being linked, a session starting and ending, an emergency exit,
  a settings change, an allowlist or app change, enforcement being paused, a revoke,
  an exam lockdown starting and ending, and a tutor request refused during an exam.
- **Append-only.** One row per action, never edited or deleted from the UI. The
  console has no write path to this table at all; it only reads.
- **The same events the machine writes.** The agent already forwards its own event
  lines up with each sync (that is how a refused AI request reaches an exam result).
  The console shows the dashboard's events and the machine's lines in one feed per
  device, so the two views cannot drift: a session that starts on the laptop appears
  with the laptop's own timestamp beside the dashboard's record of the request.
- **Source is explicit.** Each entry says where it came from: web, the program
  itself, a remote action from the console, or the machine's local log. A remote
  action is never indistinguishable from a local one.
