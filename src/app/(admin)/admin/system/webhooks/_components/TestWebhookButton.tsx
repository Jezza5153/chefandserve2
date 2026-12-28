"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

/** Puts one made-up request of the old form in the inbox, to see that the whole way still works. */
export function TestWebhookButton({ label, send }: { label: string; send: () => Promise<{ ok: boolean }> }) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [ok, setOk] = useState<boolean | null>(null);

  function press() {
    setOk(null);
    startTransition(async () => {
      const answer = await send().catch(() => ({ ok: false }));
      setOk(answer.ok);
      if (answer.ok) router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={press}
        disabled={busy}
        className="rounded-full border border-burgundy/30 bg-white px-4 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-burgundy hover:bg-burgundy/5 disabled:opacity-50"
      >
        {busy ? "Versturen…" : label}
      </button>
      <p role="status" className={`text-xs ${ok ? "text-emerald-700" : "text-red-700"}`}>
        {busy || ok === null ? null : ok ? "Gelukt: de testaanvraag staat in de inbox." : "Niet gelukt. Er staat niets in de inbox."}
      </p>
    </div>
  );
}
