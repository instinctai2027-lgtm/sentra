"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function LogoutButton({ label }: { label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await fetch("/api/auth/logout", {
          method: "POST",
          headers: { "x-requested-with": "study-lockdown" },
        });
        router.replace("/login");
        router.refresh();
      }}
    >
      {label}
    </button>
  );
}
