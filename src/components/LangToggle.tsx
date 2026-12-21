"use client";

import { useRouter } from "next/navigation";

export function LangToggle({ current }: { current: "ar" | "en" }) {
  const router = useRouter();
  const next = current === "ar" ? "en" : "ar";
  return (
    <button
      type="button"
      className="btn"
      onClick={async () => {
        await fetch("/api/lang", {
          method: "POST",
          headers: { "content-type": "application/json", "x-requested-with": "study-lockdown" },
          body: JSON.stringify({ lang: next }),
        });
        router.refresh();
      }}
    >
      {next === "en" ? "EN" : "عربي"}
    </button>
  );
}
