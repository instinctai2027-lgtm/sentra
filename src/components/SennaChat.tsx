"use client";

import { useEffect, useRef, useState } from "react";

type Labels = {
  ask: string;
  sending: string;
  waiting: string;
  placeholder: string;
  failed: string;
  refusedExam: string;
  offline: string;
  empty: string;
};

type Answer = { question: string; answer: string; citations: { title: string; page: number }[] };

/**
 * The chat half of Senna's screen. It posts the question to the dashboard, which sends
 * it down the agent channel to the laptop's own model, then polls for the answer. It
 * never fabricates one: a refusal or a failure is shown as it arrives.
 */
export function SennaChat({ labels, disabled }: { labels: Labels; disabled: boolean }) {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Answer[]>([]);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearInterval(timer.current);
  }, []);

  async function send() {
    const text = question.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/senna/ask", {
        method: "POST",
        headers: { "content-type": "application/json", "x-requested-with": "study-lockdown" },
        body: JSON.stringify({ question: text }),
      });
      const payload = await response.json();
      if (!response.ok) {
        // A hosted failure carries the provider's own words; show them, do not invent.
        throw new Error(String(payload.details?.message ?? payload.error ?? "failed"));
      }
      setQuestion("");
      if (payload.answer) {
        // Hosted: the server answered in this request, so there is nothing to poll.
        setAnswers((current) => [
          { question: text, answer: String(payload.answer), citations: payload.citations ?? [] },
          ...current,
        ]);
        setBusy(false);
        return;
      }
      const commandId = payload.commandId as string;
      let tries = 0;
      timer.current = setInterval(async () => {
        tries += 1;
        const poll = await fetch(`/api/senna/ask?commandId=${encodeURIComponent(commandId)}`);
        const state = await poll.json();
        if (state.status === "done" || state.status === "failed" || state.status === "expired") {
          if (timer.current) clearInterval(timer.current);
          setBusy(false);
          const result = state.result ?? {};
          if (result.answer) {
            setAnswers((current) => [
              { question: text, answer: String(result.answer), citations: result.citations ?? [] },
              ...current,
            ]);
          } else if (result.error === "exam_in_progress") {
            setError(labels.refusedExam);
          } else {
            setError(String(result.message ?? result.error ?? labels.failed));
          }
        } else if (tries > 40) {
          if (timer.current) clearInterval(timer.current);
          setBusy(false);
          setError(labels.failed);
        }
      }, 2000);
    } catch (caught) {
      setBusy(false);
      setError(String((caught as Error).message));
    }
  }

  if (disabled) {
    return <p className="text-sm text-mist-400">{labels.offline}</p>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white"
          value={question}
          placeholder={labels.placeholder}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void send();
          }}
        />
        <button type="button" className="btn btn-primary" onClick={() => void send()} disabled={busy}>
          {busy ? labels.sending : labels.ask}
        </button>
      </div>
      {busy ? <p className="text-xs text-mist-400">{labels.waiting}</p> : null}
      {error ? <p className="text-xs text-bad">{error}</p> : null}
      {answers.length === 0 && !busy ? <p className="text-sm text-mist-400">{labels.empty}</p> : null}
      <ul className="space-y-4">
        {answers.map((item, index) => (
          <li key={index} className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
            <p className="text-xs text-mist-400">{item.question}</p>
            <p className="mt-2 whitespace-pre-wrap text-sm text-white">{item.answer}</p>
            {item.citations.length ? (
              <p className="mt-2 text-[11px] text-mist-400">
                {item.citations.map((citation) => `${citation.title} · ص ${citation.page}`).join(" · ")}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
