"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function PairAgent({
  labels,
}: {
  labels: { generate: string; code: string; help: string; copy: string; copied: string };
}) {
  const router = useRouter();
  const [code, setCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const response = await fetch("/api/agents/pair-code", {
              method: "POST",
              headers: { "x-requested-with": "study-lockdown" },
            });
            setBusy(false);
            if (!response.ok) return;
            const data = (await response.json()) as { code: string };
            setCode(data.code);
            setCopied(false);
            router.refresh();
          }}
        >
          {labels.generate}
        </button>
        {code ? (
          <div className="flex items-center gap-2">
            <code className="rounded-lg border border-accent/40 bg-accent/10 px-3 py-1.5 font-mono text-lg tracking-widest text-white">
              {code}
            </code>
            <button
              type="button"
              className="btn px-2 py-1 text-xs"
              onClick={async () => {
                await navigator.clipboard.writeText(code);
                setCopied(true);
              }}
            >
              {copied ? labels.copied : labels.copy}
            </button>
          </div>
        ) : null}
      </div>
      <p className="text-xs text-mist-400">{labels.help}</p>
    </div>
  );
}

export function RevokeAgent({ agentId, label }: { agentId: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-danger px-2 py-1 text-xs"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await fetch("/api/agents/revoke", {
          method: "POST",
          headers: { "content-type": "application/json", "x-requested-with": "study-lockdown" },
          body: JSON.stringify({ agentId }),
        });
        setBusy(false);
        router.refresh();
      }}
    >
      {label}
    </button>
  );
}
