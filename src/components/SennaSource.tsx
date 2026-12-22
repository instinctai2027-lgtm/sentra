"use client";

import { useState } from "react";

export type AiPublicView = {
  mode: "local" | "hosted";
  baseUrl: string;
  model: string;
  hasKey: boolean;
  keyHint: string;
  ready: boolean;
  reason: string;
};

const TEXT = {
  ar: {
    title: "مصدر إجابات سينا",
    intro:
      "المحلي بيشتغل على لابتوبك من غير مفتاح. المزوّد الخارجي بيستخدم مفتاحك انت، بيتحفظ مشفّر على السيرفر، ومش بيرجع للصفحة تاني.",
    local: "المحلي (على اللابتوب)",
    hosted: "مزوّد خارجي بمفتاحي",
    key: "المفتاح",
    keySaved: "محفوظ",
    model: "اسم الموديل",
    base: "عنوان المزوّد",
    save: "احفظ",
    test: "جرّب المفتاح",
    saved: "اتحفظ.",
    testing: "بيجرّب…",
    ok: "شغال:",
    needsKey: "محتاج مفتاح",
    needsModel: "محتاج اسم الموديل",
    server: "التشفير مش مظبوط على السيرفر",
    localActive: "المصدر الحالي: المحلي.",
  },
  en: {
    title: "Where Senna's answers come from",
    intro:
      "Local runs on your laptop with no key. Hosted uses your own key, stored encrypted on the server and never sent back to this page.",
    local: "Local (this laptop)",
    hosted: "Hosted provider with my key",
    key: "Key",
    keySaved: "saved",
    model: "Model name",
    base: "Provider URL",
    save: "Save",
    test: "Test key",
    saved: "Saved.",
    testing: "Testing…",
    ok: "Working:",
    needsKey: "a key is needed",
    needsModel: "a model name is needed",
    server: "encryption is not configured on the server",
    localActive: "Current source: local.",
  },
};

export function SennaSource({ initial, lang }: { initial: AiPublicView; lang: "ar" | "en" }) {
  const t = TEXT[lang];
  const [state, setState] = useState<AiPublicView>(initial);
  const [mode, setMode] = useState<AiPublicView["mode"]>(initial.mode);
  const [key, setKey] = useState("");
  const [model, setModel] = useState(initial.model);
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function post(path: string, body: unknown) {
    const response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-requested-with": "study-lockdown" },
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error ?? "failed");
    return payload;
  }

  async function save() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const payload = await post("/api/settings/ai", { mode, model, baseUrl, ...(key ? { apiKey: key } : {}) });
      setState(payload.ai as AiPublicView);
      setKey("");
      setMessage(t.saved);
    } catch (caught) {
      setError(String((caught as Error).message));
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    setError(null);
    setMessage(t.testing);
    try {
      const payload = await post("/api/settings/ai/test", {});
      if (payload.ok) {
        setMessage(`${t.ok} ${payload.model ?? ""}`);
      } else {
        setMessage(null);
        setError(String(payload.message ?? payload.reason ?? "failed"));
      }
    } catch (caught) {
      setMessage(null);
      setError(String((caught as Error).message));
    } finally {
      setBusy(false);
    }
  }

  const tone = state.mode === "hosted" ? (state.ready ? "text-good" : "text-warn") : "text-mist-400";

  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-white">{t.title}</h2>
        <span className={`text-xs ${tone}`}>
          {state.mode === "hosted"
            ? state.ready
              ? `${state.model}`
              : t[state.reason as "needsKey"] ?? state.reason
            : t.localActive}
        </span>
      </div>
      <p className="mt-1 text-xs text-mist-400">{t.intro}</p>

      <div className="mt-3 flex flex-wrap gap-4 text-sm text-white">
        <label className="flex items-center gap-2">
          <input type="radio" name="ai-mode" checked={mode === "local"} onChange={() => setMode("local")} />
          {t.local}
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="ai-mode" checked={mode === "hosted"} onChange={() => setMode("hosted")} />
          {t.hosted}
        </label>
      </div>

      {mode === "hosted" ? (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="text-xs text-mist-400">
            {t.key}
            <input
              type="password"
              autoComplete="off"
              className="mt-1 w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white"
              placeholder={state.hasKey ? `${t.keySaved} ${state.keyHint}` : "sk-…"}
              value={key}
              onChange={(event) => setKey(event.target.value)}
            />
          </label>
          <label className="text-xs text-mist-400">
            {t.model}
            <input
              className="mt-1 w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white"
              placeholder="gpt-4o-mini"
              value={model}
              onChange={(event) => setModel(event.target.value)}
            />
          </label>
          <label className="text-xs text-mist-400 sm:col-span-2">
            {t.base}
            <input
              dir="ltr"
              className="mt-1 w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white"
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </label>
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy}>
          {t.save}
        </button>
        <button type="button" className="btn" onClick={() => void test()} disabled={busy || mode !== "hosted"}>
          {t.test}
        </button>
      </div>
      {message ? <p className="mt-2 text-xs text-mist-400">{message}</p> : null}
      {error ? <p className="mt-2 text-xs text-bad">{error}</p> : null}
    </div>
  );
}
