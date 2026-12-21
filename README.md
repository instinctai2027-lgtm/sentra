# Study Lockdown

A study-only environment for one Windows laptop: a Next.js dashboard on Vercel
free tier plus a local Python agent that actually enforces the restrictions.

Zero cost by construction: Vercel Hobby, Neon free Postgres (or a local PGlite
database for development), no paid APIs, no paid dependencies.

## Layout

```
src/                 Next.js dashboard (App Router, TypeScript, Tailwind v4)
  app/(app)/         dashboard, allowlists, applications, statistics, agent, settings
  app/api/           auth, sessions, allowlist, apps, agents, agent sync, settings
  db/                Drizzle schema + idempotent DDL (authoritative)
  lib/               crypto, auth, store, validation, i18n (ar/en with RTL)
agent/               Windows enforcement agent (Python 3.10+, stdlib only)
  study_lockdown/    engine, state, clock, domain, authz, dns, firewall, policies, apps
  install.ps1        service + watchdog + ACL installer
docs/                TESTING.md (what passed), SECURITY.md (threat model)
tests/               Vitest + PGlite tests for the data layer
```

## Run locally

```bash
npm install
npm run dev            # http://localhost:3000, uses a local PGlite database
```

The first login creates the account when `BOOTSTRAP_EMAIL` and
`BOOTSTRAP_PASSWORD` are set and the database has no users.

```bash
npm run test           # Vitest + PGlite
npm run typecheck
cd agent && python3 -m unittest discover -s tests -t .
```

## Deploy

Vercel + Neon, free tier. Set `DATABASE_URL`, `SESSION_SECRET`,
`BOOTSTRAP_EMAIL`, `BOOTSTRAP_PASSWORD` in the project, then deploy. The schema
applies itself on first request (idempotent DDL).

## Status

Enforcement agent, exit paths (scheduled, achievement, emergency), dashboard,
allowlists, applications, statistics, pairing and audit events are built and
tested as far as a Linux build box allows. Curriculum ingestion, the adaptive
planner, the exam engine and the red-team suite are next; see `docs/TESTING.md`
for the exact boundary between tested and unverified.

## Ad and tracker blocking

Free hosts-format lists (StevenBlack, AdAway, YoYo) are fetched to the data drive,
refreshed daily, and applied to the Windows hosts file inside a marked region. One
dashboard toggle, always on when enabled, allowlist wins over any ad list, and the
emergency exit restores the original hosts file and re-applies blocking at once.

## Study files

Upload from the phone or add a file from the laptop. Adding from the laptop uses the
normal Windows file dialog, which already reaches every folder on the machine; there
is deliberately no remote folder browser, because a dashboard that can list
directories on his laptop would be a wider capability with no gain. Every file is quarantined and
checked by the laptop before it becomes readable: the text is extracted (OCR for
scans, tesseract with English and Arabic data), the local model judges whether it is
study material, and a rejection keeps the file unreadable with an Arabic reason. An
accepted file gets a plain HTTPS link that opens on the phone.
