# Senna: the tutor's scope, limits and resource use

## What Senna answers
Only from the imported curriculum. Every answer carries citations (title, page,
unit id). If the index has no match, the answer says so instead of inventing.

## How off-topic is detected
Two signals, cheapest first:

1. **Retrieval.** If a curriculum chunk matches the question strongly (score at or
   above 0.55 in the hybrid search), the question is study material and is never
   counted against the allowance.
2. **A small local-model classification.** If retrieval is weak, the model is asked
   one narrow question: is this about a school subject, or is it chatter? It answers
   with JSON. A classifier that fails or is offline counts as *unknown*, not as
   off-topic, so a broken model never blocks study questions.

## Senna's allowance
- Default 5 off-topic turns per study session and 15 per day.
- The session count resets when a new session starts; the daily count resets at
  midnight.
- When it runs out the tutor says so kindly and points back to the lesson. It does
  not go silent and does not pretend to answer.
- Curriculum questions never spend the allowance and are never refused because the
  allowance is empty.
- The numbers are not hidden: the tutor's health payload reports
  `perSession / perDay / usedSession / usedDay / remaining`, and the dashboard shows
  them on the tutor screen.

## Resource use
- The model is not resident. It is started on demand for a tutor question, and the
  service stops it after an idle timeout (default 10 minutes, configurable).
- The model is never loaded during an exam or a plain study session.
- The enforcement agent is event-driven: its loop sleeps between checks instead of
  spinning, and process scans run on a timer rather than per second.
- Blocklist refresh, sync and OCR are low-priority background jobs and are paused
  while an exam is running.

## Measured so far
On Linux with the simulated backends, the agent plus engine with an active session
used **21.8 MB RSS** and **0.00 s of CPU over a 9-second window** (no busy-waiting).
Windows tray-app and Tauri window numbers cannot be measured here; they will be
reported from a real Windows machine, not estimated.
