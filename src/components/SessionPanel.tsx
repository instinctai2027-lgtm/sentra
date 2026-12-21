"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { formatClock } from "@/lib/format";

type SessionInfo = {
  id: string;
  category: string;
  status: string;
  startedAt: string;
  plannedMinutes: number;
} | null;

export type PanelLabels = {
  start: string;
  stop: string;
  category: string;
  duration: string;
  minutes: string;
  active: string;
  idle: string;
  timer: string;
  passphrase: string;
  passphraseHint: string;
  earlyStop: string;
  waiting: string;
  categories: { value: string; label: string }[];
};

export function SessionPanel({
  session,
  agentOnline,
  defaultMinutes,
  hasPassphrase,
  labels,
}: {
  session: SessionInfo;
  agentOnline: boolean;
  defaultMinutes: number;
  hasPassphrase: boolean;
  labels: PanelLabels;
}) {
  const router = useRouter();
  const [elapsed, setElapsed] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsPassphrase, setNeedsPassphrase] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [category, setCategory] = useState("programming");
  const [minutes, setMinutes] = useState(defaultMinutes);

  useEffect(() => {
    if (!session) return;
    const start = new Date(session.startedAt).getTime();
    const tick = () => setElapsed(Math.max(0, Math.round((Date.now() - start) / 1000)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [session]);

  useEffect(() => {
    if (!session) return;
    const id = window.setInterval(() => router.refresh(), 15_000);
    return () => window.clearInterval(id);
  }, [session, router]);

  const progress = useMemo(() => {
    if (!session) return 0;
    const planned = session.plannedMinutes * 60;
    return Math.min(100, Math.round((elapsed / planned) * 100));
  }, [elapsed, session]);

  async function start() {
    setBusy(true);
    setError(null);
    const response = await fetch("/api/sessions/start", {
      method: "POST",
      headers: { "content-type": "application/json", "x-requested-with": "study-lockdown" },
      body: JSON.stringify({ category, plannedMinutes: minutes }),
    });
    setBusy(false);
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? "error");
      return;
    }
    router.refresh();
  }

  async function stop() {
    setBusy(true);
    setError(null);
    const response = await fetch("/api/sessions/stop", {
      method: "POST",
      headers: { "content-type": "application/json", "x-requested-with": "study-lockdown" },
      body: JSON.stringify({ passphrase }),
    });
    setBusy(false);
    if (response.status === 409 || response.status === 403) {
      setNeedsPassphrase(true);
      setError(labels.earlyStop);
      return;
    }
    if (!response.ok) {
      setError("error");
      return;
    }
    setPassphrase("");
    setNeedsPassphrase(false);
    router.refresh();
  }

  if (!session) {
    return (
      <section className="card p-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="label">{labels.idle}</p>
            <h1 className="mt-1 text-xl font-semibold text-white">{labels.start}</h1>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-44">
              <label className="label" htmlFor="category">
                {labels.category}
              </label>
              <select
                id="category"
                className="input mt-1"
                value={category}
                onChange={(event) => setCategory(event.target.value)}
              >
                {labels.categories.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="w-32">
              <label className="label" htmlFor="minutes">
                {labels.duration}
              </label>
              <input
                id="minutes"
                type="number"
                min={5}
                max={480}
                step={5}
                className="input mt-1"
                value={minutes}
                onChange={(event) => setMinutes(Number(event.target.value))}
              />
            </div>
            <button type="button" className="btn btn-primary" onClick={start} disabled={busy || !agentOnline}>
              {labels.start}
            </button>
          </div>
        </div>
        {!agentOnline ? <p className="mt-3 text-xs text-warn">{labels.waiting}</p> : null}
        {error ? <p className="mt-3 text-xs text-bad">{error}</p> : null}
      </section>
    );
  }

  return (
    <section className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="label">{labels.active}</p>
          <p className="mt-1 font-mono text-4xl font-semibold text-white tabular-nums" dir="ltr">
            {formatClock(elapsed)}
          </p>
          <p className="mt-1 text-xs text-mist-400">
            {labels.timer}: {session.plannedMinutes} {labels.minutes} · {session.category}
          </p>
        </div>
        <div className="flex flex-col items-end gap-2">
          <span className="pill border-good/35 bg-good/10 text-good">
            <span className="dot-live inline-block h-1.5 w-1.5 rounded-full bg-good" />
            {session.status === "pending" ? labels.waiting : labels.active}
          </span>
          <button type="button" className="btn btn-danger" onClick={stop} disabled={busy}>
            {labels.stop}
          </button>
        </div>
      </div>

      <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
        <div
          className="h-full rounded-full bg-gradient-to-r from-accent to-good transition-all"
          style={{ width: `${progress}%` }}
        />
      </div>

      {needsPassphrase || hasPassphrase ? (
        <div className="mt-4 flex flex-wrap items-end gap-2">
          <div className="min-w-56 flex-1">
            <label className="label" htmlFor="passphrase">
              {labels.passphrase}
            </label>
            <input
              id="passphrase"
              type="password"
              className="input mt-1"
              value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
              dir="ltr"
            />
            <p className="mt-1 text-[11px] text-mist-400">{labels.passphraseHint}</p>
          </div>
          <button type="button" className="btn" onClick={stop} disabled={busy || !passphrase}>
            {labels.stop}
          </button>
        </div>
      ) : null}

      {error ? <p className="mt-3 text-xs text-bad">{error}</p> : null}
    </section>
  );
}
