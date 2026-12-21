"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

export type FileRow = {
  id: string;
  filename: string;
  byteSize: number;
  source: string;
  status: string;
  reasonAr: string | null;
};

type Labels = {
  title: string;
  hint: string;
  choose: string;
  drop: string;
  sending: string;
  sent: string;
  failed: string;
  copy: string;
  copied: string;
  open: string;
  empty: string;
  fromPhone: string;
  fromLaptop: string;
  pending: string;
  approved: string;
  rejected: string;
};

export function FilesPanel({ initial, labels }: { initial: FileRow[]; labels: Labels }) {
  const router = useRouter();
  const [rows, setRows] = useState<FileRow[]>(initial);
  const [state, setState] = useState<"idle" | "uploading" | "done" | "error">("idle");
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  function send(file: File) {
    setState("uploading");
    setProgress(0);
    setMessage("");
    const body = new FormData();
    body.append("file", file);
    body.append("source", "laptop");
    const request = new XMLHttpRequest();
    request.open("POST", "/api/files");
    request.setRequestHeader("x-requested-with", "study-lockdown");
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) setProgress(Math.round((event.loaded / event.total) * 100));
    };
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        const payload = JSON.parse(request.responseText || "{}");
        const row: FileRow | undefined = payload.file;
        if (row) setRows((current) => [row, ...current]);
        setState("done");
        setMessage(labels.sent);
        router.refresh();
        return;
      }
      let reason = labels.failed;
      try {
        const payload = JSON.parse(request.responseText || "{}");
        if (typeof payload.message === "string") reason = payload.message;
      } catch {
        /* keep the generic message */
      }
      setState("error");
      setMessage(reason);
    };
    request.onerror = () => {
      setState("error");
      setMessage(labels.failed);
    };
    request.send(body);
  }

  async function copyLink(id: string) {
    const url = `${window.location.origin}/api/files/download?id=${id}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(id);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      setMessage(url);
    }
  }

  const tone = (status: string) =>
    status === "approved"
      ? "text-emerald-300"
      : status === "rejected"
        ? "text-rose-300"
        : "text-amber-300";

  const statusLabel = (status: string) =>
    status === "approved" ? labels.approved : status === "rejected" ? labels.rejected : labels.pending;

  return (
    <div className="space-y-4">
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const file = event.dataTransfer.files?.[0];
          if (file) send(file);
        }}
        className={`card flex flex-col items-center justify-center gap-2 border-2 border-dashed p-6 text-center text-sm ${
          dragging ? "border-[#4f7cff] bg-white/5" : "border-white/10"
        }`}
      >
        <p className="text-mist-300">{labels.drop}</p>
        <input
          ref={inputRef}
          type="file"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) send(file);
          }}
        />
        <button type="button" className="btn" onClick={() => inputRef.current?.click()}>
          {labels.choose}
        </button>
        {state === "uploading" && (
          <div className="w-full max-w-sm">
            <div className="h-1.5 w-full overflow-hidden rounded bg-white/10">
              <div className="h-full bg-[#4f7cff]" style={{ width: `${progress}%` }} />
            </div>
            <p className="mt-1 text-xs text-mist-400">
              {labels.sending} {progress}%
            </p>
          </div>
        )}
        {message && (
          <p className={`text-xs ${state === "error" ? "text-rose-300" : "text-emerald-300"}`}>{message}</p>
        )}
        <p className="text-xs text-mist-500">{labels.hint}</p>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-mist-400">{labels.empty}</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row) => (
            <li key={row.id} className="card flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
              <div className="min-w-0">
                <p className="truncate text-white">{row.filename}</p>
                <p className="text-xs text-mist-500">
                  {(row.byteSize / 1024).toFixed(0)} KB ·{" "}
                  {row.source === "laptop" ? labels.fromLaptop : labels.fromPhone}
                </p>
                {row.reasonAr && <p className="mt-1 text-xs text-mist-400">{row.reasonAr}</p>}
              </div>
              <div className="flex items-center gap-2">
                <span className={`text-xs ${tone(row.status)}`}>{statusLabel(row.status)}</span>
                {row.status === "approved" && (
                  <>
                    <a className="btn" href={`/api/files/download?id=${row.id}`} target="_blank" rel="noreferrer">
                      {labels.open}
                    </a>
                    <button type="button" className="btn" onClick={() => copyLink(row.id)}>
                      {copied === row.id ? labels.copied : labels.copy}
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
