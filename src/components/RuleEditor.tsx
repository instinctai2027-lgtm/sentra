"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export type RuleRow = {
  id: string;
  category: string;
  value: string;
  kind: string;
  note?: string | null;
  name?: string;
};

export function RuleEditor({
  mode,
  rules,
  categories,
  labels,
}: {
  mode: "domain" | "app";
  rules: RuleRow[];
  categories: { value: string; label: string }[];
  labels: {
    addDomain: string;
    addApp: string;
    pattern: string;
    appMatch: string;
    appName: string;
    category: string;
    remove: string;
    invalidDomain: string;
    invalidApp: string;
    save: string;
    empty: string;
  };
}) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [name, setName] = useState("");
  const [category, setCategory] = useState(categories[0]?.value ?? "custom");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function add(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const body =
      mode === "domain" ? { pattern: value, category } : { match: value, name: name || value, category };
    const response = await fetch(mode === "domain" ? "/api/allowlist" : "/api/apps", {
      method: "POST",
      headers: { "content-type": "application/json", "x-requested-with": "study-lockdown" },
      body: JSON.stringify(body),
    });
    setBusy(false);
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      setError(mode === "domain" ? labels.invalidDomain : labels.invalidApp);
      if (data.error) console.warn(data.error);
      return;
    }
    setValue("");
    setName("");
    router.refresh();
  }

  async function remove(id: string) {
    setBusy(true);
    await fetch(`${mode === "domain" ? "/api/allowlist" : "/api/apps"}?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { "x-requested-with": "study-lockdown" },
    });
    setBusy(false);
    router.refresh();
  }

  const byCategory = new Map<string, RuleRow[]>();
  for (const rule of rules) {
    const list = byCategory.get(rule.category) ?? [];
    list.push(rule);
    byCategory.set(rule.category, list);
  }
  const order = categories.map((item) => item.value);
  const groups = [...byCategory.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));

  return (
    <div className="space-y-4">
      <form onSubmit={add} className="card flex flex-wrap items-end gap-2 p-4">
        <div className="min-w-48 flex-1">
          <label className="label" htmlFor="rule-value">
            {mode === "domain" ? labels.pattern : labels.appMatch}
          </label>
          <input
            id="rule-value"
            className="input mt-1"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={mode === "domain" ? "example.com or *.example.com" : "code.exe"}
            dir="ltr"
            required
          />
        </div>
        {mode === "app" ? (
          <div className="w-40">
            <label className="label" htmlFor="rule-name">
              {labels.appName}
            </label>
            <input
              id="rule-name"
              className="input mt-1"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="VS Code"
            />
          </div>
        ) : null}
        <div className="w-40">
          <label className="label" htmlFor="rule-category">
            {labels.category}
          </label>
          <select
            id="rule-category"
            className="input mt-1"
            value={category}
            onChange={(event) => setCategory(event.target.value)}
          >
            {categories.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy || !value}>
          {mode === "domain" ? labels.addDomain : labels.addApp}
        </button>
        {error ? <p className="w-full text-xs text-bad">{error}</p> : null}
      </form>

      {groups.length === 0 ? <p className="text-sm text-mist-400">{labels.empty}</p> : null}

      {groups.map(([group, rows]) => (
        <div key={group} className="card p-4">
          <p className="label mb-2">{categories.find((item) => item.value === group)?.label ?? group}</p>
          <ul className="divide-y divide-white/5">
            {rows.map((rule) => (
              <li key={rule.id} className="flex items-center justify-between gap-3 py-1.5">
                <div className="min-w-0">
                  <p className="truncate font-mono text-sm text-mist-200" dir="ltr">
                    {rule.value}
                  </p>
                  <p className="text-[11px] text-mist-400">
                    {mode === "domain" ? rule.kind : rule.name}
                    {rule.note ? ` · ${rule.note}` : ""}
                  </p>
                </div>
                <button type="button" className="btn btn-danger px-2 py-1 text-xs" onClick={() => remove(rule.id)}>
                  {labels.remove}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
