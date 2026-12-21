"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { UserSettings } from "@/lib/types";

type Labels = {
  save: string;
  saved: string;
  minSession: string;
  enforceApps: string;
  blockQuic: string;
  blockDoh: string;
  allowSystemApps: string;
  adBlock: string;
  adBlockEnabled: string;
  emergencyAutoEnd: string;
  stopPassphrase: string;
  stopPassphraseHelp: string;
  duration: string;
};

export function SettingsForm({
  initial,
  hasPassphrase,
  labels,
}: {
  initial: UserSettings;
  hasPassphrase: boolean;
  labels: Labels;
}) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [passphrase, setPassphrase] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setState("saving");
    const response = await fetch("/api/settings", {
      method: "POST",
      headers: { "content-type": "application/json", "x-requested-with": "study-lockdown" },
      body: JSON.stringify({
        defaultSessionMinutes: Number(form.defaultSessionMinutes),
        minSessionMinutes: Number(form.minSessionMinutes),
        emergencyAutoEndMinutes: Number(form.emergencyAutoEndMinutes),
        enforceApps: form.enforceApps,
        blockQuic: form.blockQuic,
        blockDoh: form.blockDoh,
        allowSystemApps: form.allowSystemApps,
        adBlockEnabled: form.adBlockEnabled,
        ...(passphrase ? { stopPassphrase: passphrase } : {}),
      }),
    });
    if (!response.ok) {
      setState("error");
      return;
    }
    setPassphrase("");
    setState("saved");
    router.refresh();
  }

  const toggle = (key: "enforceApps" | "blockQuic" | "blockDoh" | "allowSystemApps" | "adBlockEnabled") => (
    <label key={key} className="flex items-center justify-between gap-3 border-b border-white/5 py-2 text-sm">
      <span>{labels[key]}</span>
      <input
        type="checkbox"
        className="h-4 w-4 accent-[#4f7cff]"
        checked={form[key]}
        onChange={(event) => setForm({ ...form, [key]: event.target.checked })}
      />
    </label>
  );

  return (
    <form onSubmit={save} className="card space-y-4 p-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="label" htmlFor="default">
            {labels.duration}
          </label>
          <input
            id="default"
            type="number"
            min={5}
            max={480}
            className="input mt-1"
            value={form.defaultSessionMinutes}
            onChange={(event) => setForm({ ...form, defaultSessionMinutes: Number(event.target.value) })}
          />
        </div>
        <div>
          <label className="label" htmlFor="minimum">
            {labels.minSession}
          </label>
          <input
            id="minimum"
            type="number"
            min={0}
            max={240}
            className="input mt-1"
            value={form.minSessionMinutes}
            onChange={(event) => setForm({ ...form, minSessionMinutes: Number(event.target.value) })}
          />
        </div>
        <div>
          <label className="label" htmlFor="autoend">
            {labels.emergencyAutoEnd}
          </label>
          <input
            id="autoend"
            type="number"
            min={15}
            max={720}
            className="input mt-1"
            value={form.emergencyAutoEndMinutes}
            onChange={(event) => setForm({ ...form, emergencyAutoEndMinutes: Number(event.target.value) })}
          />
        </div>
      </div>

      <div>
        {toggle("enforceApps")}
        {toggle("blockQuic")}
        {toggle("blockDoh")}
        {toggle("allowSystemApps")}
        {toggle("adBlockEnabled")}
      </div>

      <div>
        <label className="label" htmlFor="passphrase">
          {labels.stopPassphrase} {hasPassphrase ? "•" : ""}
        </label>
        <input
          id="passphrase"
          type="password"
          className="input mt-1"
          value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)}
          dir="ltr"
        />
        <p className="mt-1 text-[11px] text-mist-400">{labels.stopPassphraseHelp}</p>
      </div>

      <div className="flex items-center gap-3">
        <button type="submit" className="btn btn-primary" disabled={state === "saving"}>
          {labels.save}
        </button>
        {state === "saved" ? <span className="text-xs text-good">{labels.saved}</span> : null}
        {state === "error" ? <span className="text-xs text-bad">error</span> : null}
      </div>
    </form>
  );
}
