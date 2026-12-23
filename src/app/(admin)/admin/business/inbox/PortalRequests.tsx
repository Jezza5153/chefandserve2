import Link from "next/link";

import { requestRoleLabel } from "@/lib/domain/request-role";
import { amsterdamDayKey, formatDutchDay } from "@/lib/dutch-time";
import { formatSegment } from "@/lib/labels";

type Row = {
  id: string;
  companyName: string | null;
  clientName: string | null;
  roleRequested: string | null;
  segment: string | null;
  /** A day, or "2027-03-01 t/m 2027-03-04". */
  dateNeeded: string | null;
  headcount: number | null;
};

const SHOWN = 10;

const daysOf = (text: string | null) => text?.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
const inWords = (day: string) => formatDutchDay(day, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

/** What clients we have asked for in the portal: the first day first, days that are over at the end. */
export function PortalRequests({ rows }: { rows: Row[] }) {
  if (rows.length === 0) return null;
  const today = amsterdamDayKey(new Date());
  const isOver = (row: Row) => {
    const last = daysOf(row.dateNeeded).at(-1);
    return last !== undefined && last < today;
  };
  const sorted = [...rows.filter((row) => !isOver(row)), ...rows.filter(isOver)];
  const item = (row: Row) => (
    <li key={row.id}>
      <Link
        href={`/admin/business/inbox/client/${row.id}`}
        className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-lg border border-ink-200 bg-white p-4 transition-shadow hover:shadow-md"
      >
        <span className="font-serif text-base text-ink-900">{row.clientName ?? row.companyName ?? "(naam ontbreekt)"}</span>
        <span className="text-sm text-ink-700">
          {[
            daysOf(row.dateNeeded).map(inWords).join(" t/m ") || row.dateNeeded || "geen datum",
            requestRoleLabel(row.roleRequested),
            row.headcount && `${row.headcount} ${row.headcount === 1 ? "persoon" : "personen"}`,
            formatSegment(row.segment),
          ]
            .filter(Boolean)
            .join(" · ")}
          {isOver(row) ? <span className="ml-2 text-burgundy">datum is voorbij</span> : null}
        </span>
      </Link>
    </li>
  );
  return (
    <section className="mt-8 rounded-lg border border-ink-200 bg-white/60 p-5">
      <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Aanvragen van klanten ({rows.length})
      </h2>
      <p className="mt-1 text-sm text-ink-700">
        Deze klanten staan al in het systeem en vroegen personeel in het portaal. Open een aanvraag, maak de dienst en
        markeer de aanvraag als opgepakt.
      </p>
      <ul className="mt-4 space-y-2">{sorted.slice(0, SHOWN).map(item)}</ul>
      {sorted.length > SHOWN ? (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm text-burgundy hover:underline">
            Nog {sorted.length - SHOWN} aanvragen
          </summary>
          <ul className="mt-2 space-y-2">{sorted.slice(SHOWN).map(item)}</ul>
        </details>
      ) : null}
    </section>
  );
}
