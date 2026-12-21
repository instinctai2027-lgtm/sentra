# Testing report — Study Lockdown (build in progress)

Last run: 21 December 2026, 16:00 EET. Environment: Linux sandbox, Node 22.24,
Python 3.10, PGlite (WASM Postgres) for database tests.

This report separates **tested**, **implemented but untested**, and **not built**.
Nothing here claims a Windows behaviour was verified: no Windows machine was
reachable from this build environment.

## Tested and passing

| Suite | Command | Result |
| --- | --- | --- |
| Agent unit + integration (Python) | `cd agent && python3 -m unittest discover -s tests -t .` | **31 passed** |
| Dashboard data layer + validation (Vitest + PGlite) | `npx vitest run` | **7 passed** |
| TypeScript typecheck | `npx tsc --noEmit` | clean |
| Next.js production build | `npm run build` | 21 routes compiled |

### What the Python suite actually exercises

* Domain allowlist: exact vs suffix vs IP matching, subdomain rules, default-deny,
  `github.com.evil.tld` style look-alikes, URL/path normalisation, rejection of
  public suffixes and malformed input (`tests/test_domain.py`).
* Clock tampering: a backwards system clock cannot increase remaining time; a
  large forward jump is recorded as an event (`tests/test_clock.py`).
* Exit authorisation: valid HMAC token accepted once, replay rejected, forged
  signature rejected, expired token rejected, tampered payload rejected,
  unknown kind rejected (`tests/test_authz.py`).
* Session engine: start applies firewall/DNS/policy layers; second start refused;
  emergency exit restores every layer and returns the device to `NORMAL_MODE`;
  recovery-code stop; wrong recovery code refused; stop without authorisation
  refused; signed achievement unlock accepted; deadline expiry ends the session;
  resume after reboot re-applies enforcement; exam mode drops the allowlist to
  empty and restores study mode on exit; the process guard stops an unlisted
  process and never touches `System` or an allowlisted process
  (`tests/test_engine.py`).
* Recovery code hashing and verification (`tests/test_recovery.py`).

### What the Vitest suite exercises

* The idempotent DDL creates every table the Drizzle schema declares, and can be
  applied twice.
* User/settings/session rows round-trip through Drizzle; the per-user unique
  allowlist rule is enforced by the database.
* Domain and application validators reject bypass-shaped input.
* Statistics: today / week totals and the streak, including the Cairo timezone
  boundary (a UTC-based day key shifted the day by two hours — found and fixed).

## Implemented but not yet verified on Windows

These call real Windows mechanisms but have never been executed on Windows:

* `netsh advfirewall` rule set and the outbound default-deny switch.
* Registry browser policies (Chrome/Edge/Brave) and the Firefox `policies.json`.
* `CreateToolhelp32Snapshot` / `QueryFullProcessImageNameW` process enumeration
  and `taskkill` termination.
* Service creation, failure actions and the one-minute watchdog task
  (`agent/install.ps1`).
* The filtering DNS server bound to `127.0.0.1:53` (its packet handling has not
  been unit-tested either).

## Not built yet

* Sections 15–25 (curriculum ingestion, adaptive planner, exam generator,
  exam-gated unlock, analytics) — only the unlock authorisation endpoint and the
  `exam_attempts` table exist so far.
* Section 26 red-team suite: no attack scenario has been executed, so no
  "lockdown held" claim is made anywhere.
* Deployment to Vercel: blocked today by the account-wide 100-deployments/day
  limit; the build itself succeeds locally.

## Known gaps

* The dashboard's rate limiter is per-instance and in-memory.
* No automated test covers the sync loop against the real dashboard route
  handlers yet (the agent's command handling is covered only indirectly).
* `install.ps1` is unexecuted; expect first-run fixes on the real laptop.

## Ad blocking

1. In the dashboard, turn on "Block ads and trackers". Within a minute the agent
   applies the lists; `study-lockdown status` reports `adblock.domainsBlocked`.
2. Open a page with a known ad domain (for example a news site) and confirm the
   ad requests fail while the article loads.
3. Open each study platform (progclub, sherbeniacademy, bassthalk, fullmark-en,
   barmagthalk) and confirm the login flows still work. If any of them breaks,
   the allowlist entry for that domain is the fix, not disabling blocking.
4. Start a session, then run `study-lockdown emergency --reason other`. The hosts
   file must come back to its original content and blocking must be re-applied in
   the same run; `status` shows `adblock.reappliedAfterRestore`.
5. Disconnect the network, wait for a refresh window, and confirm the previous
   list is still in force (the agent marks it stale but keeps blocking).

## Study files

0. On the laptop, "اختار ملف" opens the normal Windows file dialog; pick any file
   from any folder. There is no remote folder browser by design.
1. From the phone, open the dashboard, go to "ملفات المذاكرة", and upload a photo
   of a worksheet. It should appear as "قيد المراجعة" with a progress bar first.
2. Within a sync interval the laptop classifies it. A worksheet becomes "مقبول"
   and shows "افتح" and "ابعت للمومايل"; a game screenshot becomes "مرفوض" with
   the Arabic reason and no link.
3. Copy the link for an accepted file and open it on the phone in Safari: it must
   download or open, with no login prompt and no email involved.
4. Stop the local model (`ollama stop`) and upload a document: it must stay
   "قيد المراجعة" with the message that no local model is running, never "مقبول".
5. Upload an .exe or a 30 MB file and confirm the Arabic refusal appears at once.
