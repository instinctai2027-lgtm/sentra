"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function LoginForm({
  labels,
}: {
  labels: { email: string; password: string; submit: string; invalid: string };
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const form = new FormData(event.currentTarget);
    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-requested-with": "study-lockdown" },
      body: JSON.stringify({ email: form.get("email"), password: form.get("password") }),
    });
    setBusy(false);
    if (!response.ok) {
      setError(labels.invalid);
      return;
    }
    router.replace("/");
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="space-y-1.5">
        <label className="label" htmlFor="email">
          {labels.email}
        </label>
        <input id="email" name="email" type="email" autoComplete="username" required className="input" dir="ltr" />
      </div>
      <div className="space-y-1.5">
        <label className="label" htmlFor="password">
          {labels.password}
        </label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          className="input"
          dir="ltr"
        />
      </div>
      {error ? <p className="text-sm text-bad">{error}</p> : null}
      <button type="submit" disabled={busy} className="btn btn-primary w-full">
        {labels.submit}
      </button>
    </form>
  );
}
