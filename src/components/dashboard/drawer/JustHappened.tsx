"use client";

/**
 * What the last button did, inside a drawer. The dashboard gives a drawer no more than the id of its
 * shift or its queue, so these lines read the address themselves. It holds ids only; the drawer says
 * which names may stand behind them.
 */
import Link from "next/link";
import { useSearchParams } from "next/navigation";

/** After "Chef valt uit": who has heard it already, so the planner does not call them again. */
export function ToldLine({ people }: { people: { id: string; name: string }[] }) {
  const told = useSearchParams()?.get("told")?.split(" ") ?? [];
  const names = people.filter((p) => told.includes(p.id)).map((p) => p.name);
  if (names.length === 0) return null;
  return (
    <p role="status" className="rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
      Bericht gestuurd aan {names.join(", ")}. Zoek hieronder een vervanger.
    </p>
  );
}

/** An approval that broke off while it was being stored. */
export function NotApprovedLine({ rows }: { rows: { id: string; whose: string }[] }) {
  const failed = useSearchParams()?.get("failed");
  const row = rows.find((r) => r.id === failed);
  if (!row) return null;
  return (
    <p role="alert" className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">
      De uren van {row.whose} zijn niet goedgekeurd: er ging iets mis bij het opslaan. Probeer het nog een keer, of{" "}
      <Link href={`/admin/business/hours/${row.id}`} className="font-medium underline underline-offset-2">
        open het uurbriefje
      </Link>{" "}
      om te zien wat er staat.
    </p>
  );
}
