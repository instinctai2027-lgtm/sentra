"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

type Task = {
  id: string;
  title: string;
  kind: string;
  assignedDate: string;
  planDate: string;
  estimatedMinutes: number;
  overdue: boolean;
  reason: string | null;
};

export function PlanBoard({
  tasks,
  deferred,
  labels,
}: {
  tasks: Task[];
  deferred: Task[];
  labels: {
    done: string;
    addTask: string;
    minutes: string;
    empty: string;
    carried: string;
    dueToday: string;
    overdue: string;
  };
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [minutes, setMinutes] = useState(30);

  async function complete(taskId: string) {
    setBusy(true);
    await fetch("/api/planner/complete", {
      method: "POST",
      headers: { "content-type": "application/json", "x-requested-with": "study-lockdown" },
      body: JSON.stringify({ taskId }),
    });
    setBusy(false);
    router.refresh();
  }

  async function add() {
    setBusy(true);
    await fetch("/api/planner/tasks", {
      method: "POST",
      headers: { "content-type": "application/json", "x-requested-with": "study-lockdown" },
      body: JSON.stringify({ estimatedMinutes: minutes }),
    });
    setBusy(false);
    router.refresh();
  }

  const row = (task: Task) => (
    <li key={task.id} className="flex items-center justify-between gap-3 border-b border-white/5 py-2">
      <div className="min-w-0">
        <p className="truncate text-sm text-mist-200">{task.title}</p>
        <p className="text-[11px] text-mist-400">
          {task.overdue ? labels.overdue : labels.dueToday} · {task.assignedDate} · {task.estimatedMinutes} {labels.minutes}
        </p>
        {task.reason ? <p className="text-[11px] text-warn">{task.reason}</p> : null}
      </div>
      <button type="button" className="btn px-2 py-1 text-xs" disabled={busy} onClick={() => complete(task.id)}>
        {labels.done}
      </button>
    </li>
  );

  return (
    <div className="space-y-4">
      <div className="card p-4">
        <ul>{tasks.length === 0 ? <li className="py-2 text-sm text-mist-400">{labels.empty}</li> : tasks.map(row)}</ul>
        <div className="mt-3 flex items-end gap-2">
          <div className="w-28">
            <label className="label" htmlFor="minutes">
              {labels.minutes}
            </label>
            <input
              id="minutes"
              type="number"
              min={5}
              max={240}
              className="input mt-1"
              value={minutes}
              onChange={(event) => setMinutes(Number(event.target.value))}
            />
          </div>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={add}>
            {labels.addTask}
          </button>
        </div>
      </div>

      {deferred.length > 0 ? (
        <div className="card p-4">
          <p className="label mb-2">{labels.carried}</p>
          <ul>{deferred.map(row)}</ul>
        </div>
      ) : null}
    </div>
  );
}
