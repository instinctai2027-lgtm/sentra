"use client";

import { useState } from "react";

type FollowUpChoice = { id: string; ar: string; en: string };
type GradeChoice = {
  id: string;
  ar: string;
  en: string;
  followUp?: { key: "track"; ar: string; en: string; options: FollowUpChoice[] };
};

type Labels = {
  email: string;
  grade: string;
  gradePlaceholder: string;
  gradeRequired: string;
  trackRequired: string;
  password: string;
  submit: string;
  codeTitle: string;
  codeHelp: string;
  copy: string;
  copied: string;
  continue: string;
  failed: string;
  emailTaken: string;
  passwordShort: string;
};

export function SignupForm({ labels, grades, lang }: { labels: Labels; grades: GradeChoice[]; lang: "ar" | "en" }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [grade, setGrade] = useState("");
  const [track, setTrack] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [expires, setExpires] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function submit() {
    const chosen = grades.find((choice) => choice.id === grade);
    if (!chosen) {
      setError(labels.gradeRequired);
      return;
    }
    if (chosen.followUp && !track) {
      setError(labels.trackRequired);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json", "x-requested-with": "study-lockdown" },
        body: JSON.stringify({ email, password, grade, track }),
      });
      const payload = await response.json();
      if (!response.ok) {
        setError(
          payload.error === "invalid_grade"
            ? labels.gradeRequired
            : payload.error === "invalid_track"
              ? labels.trackRequired
            : payload.error === "email_taken"
            ? labels.emailTaken
            : payload.error === "password_too_short"
              ? labels.passwordShort
              : labels.failed,
        );
        return;
      }
      setCode(payload.activationCode as string);
      setExpires(payload.expiresAt as string);
    } catch {
      setError(labels.failed);
    } finally {
      setBusy(false);
    }
  }

  if (code) {
    return (
      <div className="space-y-3">
        <h2 className="text-sm font-semibold text-white">{labels.codeTitle}</h2>
        <p className="text-xs text-mist-400">{labels.codeHelp}</p>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <code className="block w-full break-all rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-center text-sm tracking-widest text-white" dir="ltr">
            {code}
          </code>
          <button
            type="button"
            className="btn"
            onClick={async () => {
              await navigator.clipboard.writeText(code);
              setCopied(true);
            }}
          >
            {copied ? labels.copied : labels.copy}
          </button>
        </div>
        {expires ? <p className="text-[11px] text-mist-400">{new Date(expires).toLocaleString()}</p> : null}
        <a className="btn btn-primary inline-flex" href="/">
          {labels.continue}
        </a>
      </div>
    );
  }

  const followUp = grades.find((choice) => choice.id === grade)?.followUp;

  return (
    <div className="space-y-3">
      <label className="block text-xs text-mist-400">
        {labels.email}
        <input
          className="mt-1 w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white"
          value={email}
          inputMode="email"
          autoComplete="email"
          onChange={(event) => setEmail(event.target.value)}
        />
      </label>
      <label className="block text-xs text-mist-400">
        {labels.grade}
        <select
          className="mt-1 w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white"
          value={grade}
          onChange={(event) => {
            setGrade(event.target.value);
            setTrack("");
          }}
        >
          <option value="">{labels.gradePlaceholder}</option>
          {grades.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {lang === "ar" ? choice.ar : choice.en}
            </option>
          ))}
        </select>
      </label>
      {followUp ? (
        <label className="block text-xs text-mist-400">
          {lang === "ar" ? followUp.ar : followUp.en}
          <select
            className="mt-1 w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white"
            value={track}
            onChange={(event) => setTrack(event.target.value)}
          >
            <option value="">—</option>
            {followUp.options.map((option) => (
              <option key={option.id} value={option.id}>
                {lang === "ar" ? option.ar : option.en}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="block text-xs text-mist-400">
        {labels.password}
        <input
          className="mt-1 w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </label>
      <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={busy}>
        {labels.submit}
      </button>
      {error ? <p className="text-xs text-bad">{error}</p> : null}
    </div>
  );
}
