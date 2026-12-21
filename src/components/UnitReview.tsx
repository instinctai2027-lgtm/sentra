"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function UnitReview({
  unitId,
  needsReview,
  approve,
  reopen,
}: {
  unitId: string;
  needsReview: boolean;
  approve: string;
  reopen: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn px-2 py-1 text-xs"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await fetch("/api/curriculum/units", {
          method: "PATCH",
          headers: { "content-type": "application/json", "x-requested-with": "study-lockdown" },
          body: JSON.stringify({ unitId, needsReview: !needsReview }),
        });
        setBusy(false);
        router.refresh();
      }}
    >
      {needsReview ? approve : reopen}
    </button>
  );
}
