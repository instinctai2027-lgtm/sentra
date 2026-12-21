"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export type MapRow = { title: string; examScope: boolean };

type Labels = {
  hint: string;
  save: string;
  saved: string;
  failed: string;
  up: string;
  down: string;
  examScope: string;
  provisional: string;
  official: string;
  empty: string;
};

export function CourseMapEditor({
  subject,
  academicYear,
  source,
  initial,
  labels,
}: {
  subject: string;
  academicYear: string;
  source: "official" | "provisional";
  initial: MapRow[];
  labels: Labels;
}) {
  const router = useRouter();
  const [rows, setRows] = useState<MapRow[]>(initial);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");

  function move(index: number, delta: number) {
    const next = [...rows];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target]!, next[index]!];
    setRows(next);
  }

  async function save(asOfficial: boolean) {
    setState("saving");
    const response = await fetch("/api/coursemap", {
      method: "POST",
      headers: { "content-type": "application/json", "x-requested-with": "study-lockdown" },
      body: JSON.stringify({
        subject,
        academicYear,
        source: asOfficial ? "official" : "provisional",
        entries: rows.map((row) => ({ unitTitle: row.title, examScope: row.examScope })),
      }),
    });
    if (!response.ok) {
      setState("error");
      return;
    }
    setState("saved");
    router.refresh();
  }

  return (
    <div className="space-y-3">
      <p className={`text-xs ${source === "official" ? "text-emerald-300" : "text-amber-300"}`}>
        {source === "official" ? labels.official : labels.provisional}
      </p>
      <p className="text-xs text-mist-400">{labels.hint}</p>

      {rows.length === 0 ? (
        <p className="text-sm text-mist-400">{labels.empty}</p>
      ) : (
        <ul className="space-y-1">
          {rows.map((row, index) => (
            <li key={`${row.title}-${index}`} className="flex items-center gap-2 rounded border border-white/5 p-2 text-sm">
              <span className="w-6 text-mist-500">{index + 1}</span>
              <span className="flex-1 truncate">{row.title}</span>
              <label className="flex items-center gap-1 text-xs text-mist-400">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-[#4f7cff]"
                  checked={row.examScope}
                  onChange={(event) => {
                    const next = [...rows];
                    next[index] = { ...row, examScope: event.target.checked };
                    setRows(next);
                  }}
                />
                {labels.examScope}
              </label>
              <button type="button" className="btn px-2 py-1 text-xs" onClick={() => move(index, -1)}>
                {labels.up}
              </button>
              <button type="button" className="btn px-2 py-1 text-xs" onClick={() => move(index, 1)}>
                {labels.down}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center gap-2">
        <button type="button" className="btn" disabled={state === "saving"} onClick={() => save(true)}>
          {labels.save}
        </button>
        {state === "saved" && <span className="text-xs text-emerald-300">{labels.saved}</span>}
        {state === "error" && <span className="text-xs text-rose-300">{labels.failed}</span>}
      </div>
    </div>
  );
}
