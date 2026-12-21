"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function CurriculumImport({ labels }: { labels: { title: string; hint: string; submit: string; error: string } }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "ok" | "error">("idle");
  const [message, setMessage] = useState("");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setState("busy");
    setMessage("");
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      setState("error");
      setMessage(labels.error);
      return;
    }
    const response = await fetch("/api/curriculum/import", {
      method: "POST",
      headers: { "content-type": "application/json", "x-requested-with": "study-lockdown" },
      body: JSON.stringify(payload),
    });
    const data = (await response.json().catch(() => ({}))) as { unitsCreated?: number; duplicate?: boolean; error?: string };
    if (!response.ok) {
      setState("error");
      setMessage(data.error ?? labels.error);
      return;
    }
    setState("ok");
    setMessage(data.duplicate ? "duplicate import: nothing added" : `${data.unitsCreated ?? 0} units imported`);
    setText("");
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="card space-y-3 p-4">
      <div>
        <p className="label">{labels.title}</p>
        <p className="mt-1 text-xs text-mist-400">{labels.hint}</p>
      </div>
      <textarea
        className="input h-32 font-mono text-xs"
        dir="ltr"
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder='{"subject":"...","academicYear":"2026-2027","sourceFilename":"book.pdf","sourceSha256":"...","units":[...]}'
      />
      <div className="flex items-center gap-3">
        <button type="submit" className="btn btn-primary" disabled={state === "busy" || !text.trim()}>
          {labels.submit}
        </button>
        {message ? <span className={`text-xs ${state === "error" ? "text-bad" : "text-good"}`}>{message}</span> : null}
      </div>
    </form>
  );
}
