# Local AI: model choice, disk layout, and what it can't do

Constraint from the user: local only. No OpenRouter, no external AI API, no
optional online adapter anywhere in the code. The tutor talks to Ollama on
`127.0.0.1` and nothing else.

## Hardware this is designed for

16 GB DDR5 RAM, RTX 4050 with 6 GB VRAM, **15 GB free on C:**. The model store
must live on another drive, so the installer takes the drive as a parameter and
refuses politely when the free space is not there.

## Recommended models (sizes are approximate download sizes)

| Role | Model | Size on disk | Why |
| --- | --- | --- | --- |
| Chat / tutor | `qwen2.5:7b-instruct-q4_K_M` | ~4.7 GB | Fits 6 GB VRAM at ~4k context, decent Arabic and code, strong instruction following |
| Chat / faster | `qwen2.5:3b-instruct-q4_K_M` | ~1.9 GB | Use if the 7B feels slow; noticeably weaker reasoning |
| Embeddings | `nomic-embed-text` | ~0.3 GB | Fast, good enough for lesson retrieval |
| Embeddings (better Arabic) | `bge-m3` | ~1.2 GB | Better multilingual recall, more disk |

Plan on **~9 GB free** on the data drive: ~5 GB models, ~1 GB index and caches,
room for one extra model, logs. The installer preflights this and exits without
changing anything when the drive is too small.

## Where files go

```
<Drive>:\StudyLockdownAI\
  ollama\      Ollama binary (installed with /DIR)
  models\      OLLAMA_MODELS: chat + embedding weights
  index\       SQLite curriculum index (FTS5 + embeddings)
  logs\        tutor and sync logs
```

`install-local-ai.ps1 -DataDrive D` (or no parameter at all: it picks D: when it
exists, otherwise it lists the drives and asks) sets `OLLAMA_MODELS` machine-wide
before pulling anything, points TEMP/TMP at the data drive for the install, and
registers a scheduled task that runs `ollama serve` with HOME and USERPROFILE on
the data drive, so even Ollama's small metadata files avoid C:. It refuses to run
against C: outright, and its last step checks `%USERPROFILE%\.ollama\models` for
leftover weights and warns if a previous install left anything behind. `-DryRun`
prints the same plan and changes nothing.

## What the tutor can and cannot do

* Grounded answers: retrieval runs over the imported curriculum text; answers
  cite lesson title and page, and the system prompt tells the model to say when
  something is not in the approved material.
* Streaming is local (`/api/chat` with `stream: true`); the dashboard page calls
  the local service on `127.0.0.1:8765` with a short-lived token signed by the
  dashboard. Nothing is proxied through Vercel.
* When Ollama is not running the service returns `local_model_unavailable` and
  says so in plain words. It never falls back to an online model.
* Known limits: a 7B model is not a teacher. It will sometimes be wrong; that is
  why every question that gates an unlock comes from the verified bank, never
  from the model. Arabic quality is serviceable but weaker than English.
* Speed expectation on a 4050 (6 GB): roughly 25-40 tokens/s for the 7B at Q4,
  first token after 1-2 s once the model is loaded. The 3B is roughly twice as
  fast.

## Optional external provider (OpenRouter) — off by default

He first ruled this out, then asked for it as an option. It exists now, and every
rule he set is enforced in code, not in documentation:

* **Default is local.** The tutor answers from Ollama unless the request asks for
  `provider: "external"` *and* the adapter is switched on in config.
* **Free models only.** The adapter refuses any model id that does not end in
  `:free`; there is no paid default and no silent upgrade.
* **The key comes from the vault**, through the environment (`OPENROUTER_API_KEY`).
  No key is stored in the repository, and none is ever printed.
* **Disclosure.** Every external answer carries a notice ("came from a
  third-party provider over the internet") in the response, and the call is logged.
* **Nothing private leaves by default.** `send_context` is off: only the question
  the user typed is sent. Curriculum excerpts, learning history, mastery and
  previous answers stay on the laptop unless he turns that on explicitly.
* **Provider errors are surfaced, not retried.** One attempt; the provider's
  status and message go back to the UI as-is (rate limits are his to live with).
* **Off or keyless means local.** With the flag off or no key, an external request
  gets a 409 with the reason and the local path is untouched.
* **Honesty rule unchanged.** No invented curriculum content, and nothing that
  gates an unlock ever comes from any model.
